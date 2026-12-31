import { billCycleOf, renewalAfterBill } from "@/lib/bill-cycle";
import { billParts } from "@/lib/bill-parts";
import { invoiceFor, lineDay } from "@/lib/charges";
import { many } from "@/lib/db";
import { isDate, monthBounds, todayISO } from "@/lib/format";
import { offDays, renewalAfterPayment } from "@/lib/off-days";
import { subscriberSelect, type CustomerCharge, type CustomerDiscount, type CustomerExtraPlan, type Subscriber } from "@/lib/queries";

type Account = { person: Subscriber; charges: CustomerCharge[]; discounts: CustomerDiscount[]; extraPlans: CustomerExtraPlan[] };

const BILLS_A_YEAR = { weekly: 52, biweekly: 26, monthly: 12, quarterly: 4, biannual: 2, annual: 1 };

function dueOn(account: Account) {
  return invoiceFor(account.person, account.charges, account);
}

/** The account as it will be once its open bill is paid: one-time items are used up, and every renewal has moved on. */
function afterPaying(account: Account, usedDiscounts: number[], today: string): Account {
  const { person } = account;
  const off = offDays(person, today);
  const move = <T extends { renews_on: string; bill_cycle: string; bill_day: number; bill_from: string }>(line: T): T => {
    if (!line.bill_cycle) return line;
    const day = lineDay(person, line) ?? 0;
    return { ...line, renews_on: renewalAfterBill(line.renews_on || person.renew_date, line.bill_cycle, person.renew_date, off, day), bill_day: off > 0 ? 0 : day, bill_from: "" };
  };
  return {
    person: { ...person, plan_billed: 1, renew_date: renewalAfterPayment(person, today), off_days: 0, bill_from: "", bill_day: off > 0 ? 0 : person.bill_day },
    charges: account.charges.map((charge) => (charge.frequency === "once" ? { ...charge, billed: 1 } : move(charge))),
    discounts: account.discounts.map((discount) => (usedDiscounts.includes(discount.id) ? { ...discount, billed: 1 } : discount)),
    extraPlans: account.extraPlans.map(move),
  };
}

/** A year of regular bills, spread over twelve months. One-time items are left out. */
function monthlyAmount(account: Account, today: string) {
  const regular = {
    ...account,
    person: { ...account.person, plan_billed: 1, bill_from: "", plan_parts: "" },
    charges: account.charges.filter((charge) => charge.frequency !== "once").map((charge) => ({ ...charge, bill_from: "", plan_parts: "" })),
    extraPlans: account.extraPlans.map((plan) => ({ ...plan, bill_from: "", plan_parts: "" })),
    discounts: account.discounts.filter((discount) => discount.frequency !== "once"),
  };
  const cycle = billCycleOf(account.person.bill_cycle).value;
  const bills = BILLS_A_YEAR[cycle];
  // Every bill is the same unless a line has a period of its own.
  const mixed = [...regular.charges, ...regular.extraPlans].some((line) => (line.bill_cycle && line.bill_cycle !== cycle) || (line.renews_on && line.renews_on !== account.person.renew_date));
  if (!mixed) return (dueOn(regular).due * bills) / 12;
  // The open bill can hold fewer or more periods than usual, so the year starts at the one after it.
  let next = afterPaying(regular, [], today);
  let year = 0;
  for (let count = 0; count < bills; count += 1) {
    year += dueOn(next).due;
    next = afterPaying(next, [], today);
  }
  return year / 12;
}

/** What falls due between two dates, when every bill before that is paid. An overdue bill is taken as paid today. */
function dueBetween(account: Account, partPaid: number, from: string, to: string, today: string) {
  let total = 0;
  let received = partPaid;
  for (let next = account, count = 0; next.person.renew_date < to && count < 100; count += 1) {
    const bill = dueOn(next);
    if (next.person.renew_date >= from) total += Math.max(0, bill.due - received);
    received = Math.max(0, received - bill.due);
    next = afterPaying(next, bill.usedDiscounts, today);
  }
  return total;
}

/** Revenue to expect from the active lines, from what each subscriber is really billed. GST added on a bill is included, as it is in what was collected. */
export function expectedRevenue(providerId: number, today = todayISO()) {
  const where = "u.provider_id = ? AND c.status = 'active'";
  const people = many<Subscriber>(`${subscriberSelect} WHERE ${where}`, providerId);
  const parts = billParts(`IN (SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE ${where})`, [providerId]);
  const { next } = monthBounds(today);
  const after = monthBounds(next).next;
  let monthly = 0;
  let nextMonth = 0;
  for (const row of people) {
    const account = {
      person: isDate(row.renew_date) ? row : { ...row, renew_date: today },
      charges: parts.charges.get(row.id) ?? [],
      discounts: parts.discounts.get(row.id) ?? [],
      extraPlans: parts.extraPlans.get(row.id) ?? [],
    };
    monthly += monthlyAmount(account, today);
    nextMonth += dueBetween(account, parts.partPaid.get(row.id) ?? 0, next, after, today);
  }
  return { monthly: Math.round(monthly), nextMonth };
}
