import { addDays, addMonths, isDate } from "@/lib/format";

export const BILL_CYCLES = [
  { value: "weekly", label: "Weekly", months: 0, days: 7, advance: "one week" },
  { value: "biweekly", label: "Bi-weekly", months: 0, days: 14, advance: "two weeks" },
  { value: "monthly", label: "Monthly", months: 1, days: 0, advance: "one month" },
  { value: "quarterly", label: "Quarterly", months: 3, days: 0, advance: "three months" },
  { value: "biannual", label: "Bi-annual", months: 6, days: 0, advance: "six months" },
  { value: "annual", label: "Annual", months: 12, days: 0, advance: "one year" },
] as const;

export type BillCycle = (typeof BILL_CYCLES)[number]["value"];

const IMPORT_CYCLE: Record<string, BillCycle> = {
  weekly: "weekly",
  week: "weekly",
  "bi-weekly": "biweekly",
  biweekly: "biweekly",
  "bi weekly": "biweekly",
  fortnight: "biweekly",
  fortnightly: "biweekly",
  monthly: "monthly",
  month: "monthly",
  quarterly: "quarterly",
  quarter: "quarterly",
  "bi-annually": "biannual",
  "bi-annual": "biannual",
  biannually: "biannual",
  biannual: "biannual",
  "half-yearly": "biannual",
  "half yearly": "biannual",
  annually: "annual",
  annual: "annual",
  yearly: "annual",
  year: "annual",
};

export function isBillCycle(value: string): value is BillCycle {
  return BILL_CYCLES.some((item) => item.value === value);
}

export function billCycleOf(value: string): (typeof BILL_CYCLES)[number] {
  return BILL_CYCLES.find((item) => item.value === value) ?? BILL_CYCLES[2];
}

export function billCycleLabel(value: string) {
  return billCycleOf(value).label;
}

export function billCycleMonths(value: string) {
  return billCycleOf(value).months;
}

export function billCycleAdvance(value: string) {
  return billCycleOf(value).advance;
}

export function cycleAmount(monthlyPrice: number, value: string) {
  const cycle = billCycleOf(value);
  if (cycle.value === "weekly") return Math.round(monthlyPrice / 4);
  if (cycle.value === "biweekly") return Math.round(monthlyPrice / 2);
  return monthlyPrice * cycle.months;
}

function daySpan(start: string, end: string) {
  const [ys, ms, ds] = start.split("-").map(Number);
  const [ye, me, de] = end.split("-").map(Number);
  return Math.round((new Date(ye, me - 1, de).getTime() - new Date(ys, ms - 1, ds).getTime()) / 86_400_000);
}

export function incompleteCycleCharge(activated: string, renews: string, today: string, amount: number) {
  const cycleDays = daySpan(activated, renews);
  const valid = cycleDays > 0;
  const incomplete = valid && today >= activated && today < renews;
  const usedDays = !valid || today < activated ? 0 : Math.min(cycleDays, daySpan(activated, today) + 1);
  const full = Math.max(0, amount);
  const prorate = valid ? Math.round((full * usedDays) / cycleDays) : 0;
  return { incomplete, cycleDays: Math.max(0, cycleDays), usedDays, full, prorate };
}

/** The date `count` periods after `start`. Counting from one start keeps month ends from drifting. A negative count goes back. */
function cyclesFrom(start: string, cycle: string, count: number) {
  const item = billCycleOf(cycle);
  return item.days > 0 ? addDays(start, item.days * count) : addMonths(start, item.months * count);
}

/** The bill a line is charged on: its due date, and how often the main plan is billed. */
export type BillClock = { renews: string; cycle: string };

/** The bill before this one. */
export function renewalBefore(bill: BillClock) {
  return cyclesFrom(bill.renews, bill.cycle, -1);
}

/**
 * The first renewal of a line that is still to be billed. Renewals up to the last bill are behind us,
 * so a line with an old activation date is never charged for the years before it was added.
 */
export function firstRenewal(activated: string, cycle: string, bill: BillClock) {
  let count = 1;
  if (isDate(bill.renews)) {
    const last = renewalBefore(bill);
    while (cyclesFrom(activated, cycle, count) <= last && count < 5000) count += 1;
  }
  return cyclesFrom(activated, cycle, count);
}

/** How many periods of a line fall on this bill: none before its renewal date, and three for a monthly line on a quarterly bill. */
export function periodsOnBill(renews: string, cycle: string, bill: BillClock) {
  if (!isDate(renews) || !isDate(bill.renews)) return 1;
  const last = renewalBefore(bill);
  let periods = 0;
  for (let count = 0; count < 5000; count += 1) {
    const date = cyclesFrom(renews, cycle, count);
    if (date > bill.renews) break;
    if (date > last) periods += 1;
  }
  return renews <= bill.renews ? Math.max(1, periods) : 0;
}

/** Where a line's renewal goes once this bill is paid. A late payment restarts it from the payment day, as it does for the main plan. */
export function renewalAfterBill(renews: string, cycle: string, billDate: string, lateOn = "") {
  if (!isDate(renews) || renews > billDate) return renews;
  if (lateOn) return cyclesFrom(lateOn, cycle, 1);
  let count = 1;
  while (cyclesFrom(renews, cycle, count) <= billDate && count < 5000) count += 1;
  return cyclesFrom(renews, cycle, count);
}

/** The first day of the period that ends on the renewal date. */
export function periodStart(activated: string, renews: string, cycle: string) {
  const start = cyclesFrom(renews, cycle, -1);
  return start > activated ? start : activated;
}

export function renewalAfterInstallation(installation: string, cycle: string) {
  const item = billCycleOf(cycle);
  if (item.days > 0) return addDays(installation, item.days);
  return addMonths(installation, item.months || 1);
}

/**
 * Editing a plan keeps its renewal date, which payments have moved on, unless the activation date or the cycle changes.
 * `bill` is given for an extra plan or a charge, which is billed along with the main plan.
 */
export function renewalAfterEdit(current: { activated: string; cycle: string; renews: string }, activated: string, cycle: string, bill?: BillClock) {
  const same = isDate(current.renews) && current.activated === activated;
  if (same && current.cycle === cycle) return current.renews;
  if (bill) return firstRenewal(activated, cycle, bill);
  // A new cycle on the main plan starts after the time already billed on the old one.
  if (same) return firstRenewal(activated, cycle, { renews: current.renews, cycle: current.cycle });
  return renewalAfterInstallation(activated, cycle);
}

export function nextRenewalDate(currentRenew: string, today: string, cycle: string) {
  const item = billCycleOf(cycle);
  const base = currentRenew > today ? currentRenew : today;
  if (item.days > 0) return addDays(base, item.days);
  return addMonths(base, item.months);
}

export function cycleAfter(renewDate: string, cycle: string) {
  const item = billCycleOf(cycle);
  if (item.days > 0) return addDays(renewDate, item.days);
  return addMonths(renewDate, item.months || 1);
}

export function billCycleFromImport(value: string): BillCycle | "invalid" {
  const key = value.trim().toLowerCase();
  if (!key) return "monthly";
  return IMPORT_CYCLE[key] ?? "invalid";
}

export function remindersFromImport(value: string): boolean | "invalid" {
  const key = value.trim().toLowerCase();
  if (!key) return true;
  if (["yes", "y", "on", "send", "1"].includes(key)) return true;
  if (["no", "n", "off", "stop", "0"].includes(key)) return false;
  return "invalid";
}
