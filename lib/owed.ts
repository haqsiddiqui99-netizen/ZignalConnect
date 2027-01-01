import { billDay, renewalAfterBill } from "@/lib/bill-cycle";
import { openBill } from "@/lib/balance";
import { invoiceFor, lineDay } from "@/lib/charges";
import { addDays, isDate, todayISO } from "@/lib/format";
import { offDays, renewalAfterPayment } from "@/lib/off-days";
import type { CustomerCharge, CustomerDiscount, CustomerExtraPlan, Subscriber } from "@/lib/queries";

export type Account = { person: Subscriber; charges: CustomerCharge[]; discounts: CustomerDiscount[]; extraPlans: CustomerExtraPlan[] };

/** The account as it will be once its open bill is paid: one-time items are used up, and every renewal has moved on, as closeBill does it. */
export function afterPaying(account: Account, usedDiscounts: number[], today: string): Account {
  const { person } = account;
  const off = offDays(person, today);
  const move = <T extends { renews_on: string; bill_cycle: string; bill_day: number; bill_from: string }>(line: T): T => {
    if (!line.bill_cycle) return line;
    const renews = line.renews_on || person.renew_date;
    const day = lineDay(person, line) ?? 0;
    const to = renewalAfterBill(renews, line.bill_cycle, person.renew_date, off, day);
    if (to === line.renews_on) return line;
    return { ...line, renews_on: to, bill_day: off > 0 ? billDay(addDays(renews, off)) : Math.max(day, billDay(renews)), bill_from: "" };
  };
  return {
    person: {
      ...person,
      // Paying turns the line on, so no more days off are counted.
      status: "active",
      off_since: "",
      off_days: 0,
      plan_billed: 1,
      renew_date: renewalAfterPayment(person, today),
      bill_from: "",
      bill_day: off > 0 && isDate(person.renew_date) ? billDay(addDays(person.renew_date, off)) : person.bill_day,
    },
    charges: account.charges.map((charge) => (charge.frequency === "once" ? { ...charge, billed: 1 } : move(charge))),
    discounts: account.discounts.map((discount) => (usedDiscounts.includes(discount.id) ? { ...discount, billed: 1 } : discount)),
    extraPlans: account.extraPlans.map(move),
  };
}

export type Owed = {
  /** The open bill, then every later one that is due by now, oldest first. */
  bills: { dueOn: string; due: number }[];
  /** All of those bills together, before money that came in. */
  due: number;
  received: number;
  /** What is left to pay for all of them. Use it wherever someone is asked to pay. */
  balance: number;
  /** The due date once all of them are paid. */
  next: string;
};

/**
 * What a subscriber owes by today. A line that stays on while a bill is unpaid runs up more bills, and only the
 * oldest one is open. This adds up the others too. A final bill has nothing after it.
 */
export function owedOn(account: Account, received: number, today = todayISO()): Owed {
  const bills: Owed["bills"] = [];
  let now = account;
  let next = "";
  for (let count = 0; count < 600; count += 1) {
    const bill = invoiceFor(now.person, now.charges, now);
    bills.push({ dueOn: now.person.renew_date, due: bill.due });
    next = renewalAfterPayment(now.person, today);
    if (now.person.left_on || !isDate(now.person.renew_date) || next <= now.person.renew_date || next > today) break;
    now = afterPaying(now, bill.usedDiscounts, today);
  }
  const due = bills.reduce((sum, bill) => sum + bill.due, 0);
  return { bills, due, received, balance: Math.max(0, due - received), next };
}

/** The same for one subscriber, with the open bill itself. */
export function owedBy(person: Subscriber, today = todayISO()) {
  const open = openBill(person);
  return { open, ...owedOn({ person, charges: open.charges, discounts: open.discounts, extraPlans: open.extraPlans }, open.partPaid, today) };
}
