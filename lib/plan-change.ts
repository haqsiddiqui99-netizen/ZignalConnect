import { billDay, billedPeriod, firstRenewal, nextDue, renewalAfterInstallation, type BillClock } from "@/lib/bill-cycle";
import { billClock, mainPlanAmount, openPeriod, readPlanParts, type BillPerson, type PlanPart } from "@/lib/charges";
import { isDate } from "@/lib/format";

/** The main plan as it is saved. `amount` is for one `cycle`. */
export type NextPlan = { planId: number; name: string; amount: number; cycle: string; taxIncluded: boolean; taxPercent: number; activated: string };

type Plan = Omit<PlanPart, "to">;

const same = (a: Plan, b: Plan) => a.planId === b.planId && a.amount === b.amount && a.cycle === b.cycle;

/**
 * What a new main plan or price does to the bills. The new plan starts today, or on a new activation date inside the open bill,
 * and the days before it stay on the old plan, also on bills that ended and are not paid yet.
 * With `fix` the price was wrong from the start of the plan in use, so nothing is split.
 * `account` is given for an extra plan or a recurring charge (see `lineAsPlan`): the bill of the main plan, which it is billed along with.
 * This runs in the browser too, for the preview. `after` is the subscriber as they will be saved.
 */
export function planChange<T extends BillPerson>(person: T, next: NextPlan, today: string, fix = false, account?: BillClock) {
  const due = person.renew_date ?? "";
  const installed = person.installation_date ?? "";
  const bill = billClock(person);
  const from = openPeriod(person).from;
  const now: Plan = {
    planId: person.plan_id ?? 0,
    name: person.plan_name,
    amount: mainPlanAmount(person),
    cycle: bill.cycle,
    taxIncluded: person.plan_tax_included !== 0,
    taxPercent: person.plan_tax_percent,
  };
  const wanted: Plan = { planId: next.planId, name: next.name, amount: next.amount, cycle: next.cycle, taxIncluded: next.taxIncluded, taxPercent: next.taxPercent };
  const repriced = !same(now, wanted);
  const split = repriced && !fix && person.plan_frequency !== "once" && isDate(due) && from !== "";
  const restarts = split && next.activated !== installed && next.activated > from;
  const starts = restarts ? next.activated : today;

  let renews = due;
  let billFrom = person.bill_from ?? "";
  if (next.activated !== installed || !isDate(due)) {
    renews = account ? firstRenewal(next.activated, next.cycle, account) : renewalAfterInstallation(next.activated, next.cycle, today);
    billFrom = restarts ? from : "";
  } else if (next.cycle !== bill.cycle) {
    if (split && due <= today) {
      // Every bill that has ended is due now, as one, on the old plan. The new cycle follows it.
      // An extra line stays on the bill it is on, and the days up to today keep the old price by themselves.
      if (!account) for (let later = nextDue(renews, bill.cycle, 0, bill.day); later <= today; later = nextDue(renews, bill.cycle, 0, bill.day)) renews = later;
    } else {
      // Nothing was due yet, so a shorter cycle does not make bills for the days behind us.
      renews = firstRenewal(next.activated, next.cycle, split ? { ...bill, from: from > today ? from : today } : (account ?? bill));
    }
    billFrom = split ? from : "";
  }

  let parts = readPlanParts(person.plan_parts);
  if (split) {
    const inUse = parts.find((part) => part.to >= starts) ?? now;
    parts = [...parts.filter((part) => part.to < starts), { ...inUse, to: starts }];
  }
  // Going back to the plan before this one joins the two again.
  while (parts.length > 0 && same(parts[parts.length - 1], wanted)) parts.pop();
  parts = parts.slice(-24);

  const day = renews === due && next.activated === installed ? person.bill_day : billDay(renews, next.activated);
  if (billFrom === billedPeriod(next.activated, renews, next.cycle, day).from) billFrom = "";
  const planParts = parts.length > 0 ? JSON.stringify(parts) : "";
  const after: T = {
    ...person,
    plan_id: next.planId,
    plan_name: next.name,
    plan_amount: next.amount,
    plan_cycle: next.cycle,
    bill_cycle: next.cycle,
    plan_tax_included: next.taxIncluded ? 1 : 0,
    plan_tax_percent: next.taxPercent,
    installation_date: next.activated,
    renew_date: renews,
    bill_day: day,
    bill_from: billFrom,
    plan_parts: planParts,
  };
  return { repriced, starts, renews, billFrom, planParts, after };
}
