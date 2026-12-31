import { addDays, addMonths, isDate, todayISO } from "@/lib/format";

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

export function daySpan(start: string, end: string) {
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

const dayOf = (iso: string) => (isDate(iso) ? Number(iso.slice(8)) : 0);

/**
 * The real bill day behind a due date. On the last day of a month it can be a later day that the month does not have,
 * so the first of `starts` (dates the line was counted from) with such a day gives it. The database keeps it as `bill_day`.
 */
export function billDay(due: string, ...starts: string[]) {
  const day = dayOf(due);
  if (day === 0 || dayOf(addDays(due, 1)) !== 1) return day;
  return starts.map(dayOf).find((start) => start >= day) ?? day;
}

/** The date `count` periods after `start`, on `day` when the month has it. A negative count goes back. */
function cyclesFrom(start: string, cycle: string, count: number, day = 0) {
  const item = billCycleOf(cycle);
  return item.days > 0 ? addDays(start, item.days * count) : addMonths(start, item.months * count, day);
}

/** The bill a line is charged on: its due date, how often the main plan is billed, and the real bill day. `from` is where it starts, when that is not one cycle back. */
export type BillClock = { renews: string; cycle: string; day?: number; from?: string };

/** The bill before this one. */
export function renewalBefore(bill: BillClock) {
  if (bill.from && bill.from < bill.renews) return bill.from;
  return cyclesFrom(bill.renews, bill.cycle, -1, bill.day);
}

/** How many cycles there are between two dates, with a part of one at the end. `back` counts from `to`, which leaves the part at the start. */
export function cyclesBetween(from: string, to: string, cycle: string, day = 0, back = false) {
  if (!isDate(from) || !isDate(to) || from >= to) return 0;
  const start = back ? to : from;
  const goal = dayOf(addDays(start, 1)) === 1 ? day : 0;
  const at = (count: number) => (count === 0 ? start : cyclesFrom(start, cycle, back ? -count : count, goal));
  const inside = (date: string) => (back ? date >= from : date <= to);
  let whole = 0;
  while (inside(at(whole + 1)) && whole < 5000) whole += 1;
  const [a, b] = [at(whole), at(whole + 1)];
  return whole + (back ? daySpan(from, a) / daySpan(b, a) : daySpan(a, to) / daySpan(a, b));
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
export function periodsOnBill(renews: string, cycle: string, bill: BillClock, day = 0) {
  if (!isDate(renews) || !isDate(bill.renews)) return 1;
  const last = renewalBefore(bill);
  let periods = 0;
  for (let count = 0; count < 5000; count += 1) {
    const date = count === 0 ? renews : cyclesFrom(renews, cycle, count, day);
    if (date > bill.renews) break;
    if (date > last) periods += 1;
  }
  return renews <= bill.renews ? Math.max(1, periods) : 0;
}

/** Where a line's renewal goes once this bill is paid. Days the line was off move it on, as they do for the main plan. */
export function renewalAfterBill(renews: string, cycle: string, billDate: string, offDays = 0, day = 0) {
  if (!isDate(renews) || renews > billDate) return renews;
  let count = 1;
  while (cyclesFrom(renews, cycle, count, day) <= billDate && count < 5000) count += 1;
  return cyclesFrom(addDays(renews, offDays), cycle, count, offDays > 0 ? 0 : day);
}

/** The first day of the period that ends on the renewal date. */
export function periodStart(activated: string, renews: string, cycle: string, day = 0) {
  const start = cyclesFrom(renews, cycle, -1, day);
  return start > activated ? start : activated;
}

/** The days a line on a bill pays for: `periods` of them, the first ending on `renews`. A bill is for the time before its due date. */
export function billedPeriod(activated: string, renews: string, cycle: string, day = 0, periods = 1) {
  if (!isDate(renews)) return { from: "", to: "" };
  return {
    from: periodStart(isDate(activated) && activated < renews ? activated : "", renews, cycle, day),
    to: periods > 1 ? cyclesFrom(renews, cycle, periods - 1, day) : renews,
  };
}

/**
 * The due date to start with. For an old installation it is the latest one that has come, not the first ever:
 * the app does not know what was paid before, so one bill is open and not all of them.
 */
export function renewalAfterInstallation(installation: string, cycle: string, today = todayISO()) {
  let count = 1;
  while (cyclesFrom(installation, cycle, count + 1) <= today && count < 5000) count += 1;
  return cyclesFrom(installation, cycle, count);
}

/**
 * Editing a plan keeps its renewal date, which payments have moved on, unless the activation date or the cycle changes.
 * `bill` is given for an extra plan or a charge, which is billed along with the main plan.
 */
export function renewalAfterEdit(current: { activated: string; cycle: string; renews: string; day?: number }, activated: string, cycle: string, bill?: BillClock) {
  const same = isDate(current.renews) && current.activated === activated;
  if (same && current.cycle === cycle) return current.renews;
  if (bill) return firstRenewal(activated, cycle, bill);
  // A new cycle on the main plan starts after the time already billed on the old one.
  if (same) return firstRenewal(activated, cycle, { renews: current.renews, cycle: current.cycle, day: current.day });
  return renewalAfterInstallation(activated, cycle);
}

/** The due date after `renews`. A bill paid late keeps its `day`. Days the line was off are not billed, so they move it on. */
export function nextDue(renews: string, cycle: string, offDays = 0, day = 0) {
  return cyclesFrom(addDays(renews, offDays), cycle, 1, offDays > 0 ? 0 : day);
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
