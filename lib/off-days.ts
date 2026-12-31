import { nextDue } from "@/lib/bill-cycle";
import { one, run } from "@/lib/db";
import { daysUntil, isDate, todayISO } from "@/lib/format";

/**
 * The bill day stays the same while the internet is on, however late a bill is paid.
 * Days the line was off after the due date were not used, so they are not billed: the next due date moves on by them.
 * `off_since` is the day the line went off, and `off_days` holds the days from earlier times it was off on the same bill.
 */
type OffPerson = { status: string; renew_date: string; off_since: string; off_days: number; bill_day?: number; left_on?: string };

const daysBetween = (from: string, to: string) => Math.max(0, daysUntil(to) - daysUntil(from));

/** Days the line was off since the open bill was due. Days off before that belong to a bill that is already paid. */
export function offDays(person: OffPerson, today = todayISO()) {
  if (!isDate(person.renew_date) || person.renew_date >= today) return 0;
  let days = person.off_days;
  if (person.status !== "active") days += daysBetween(person.off_since > person.renew_date ? person.off_since : person.renew_date, today);
  return Math.min(days, daysBetween(person.renew_date, today));
}

/** The due date once the open bill is paid in full. `today` is the day the line is on again, not the day on a bank list. */
export function renewalAfterPayment(person: OffPerson & { bill_cycle: string }, today = todayISO()) {
  // Nothing follows a final bill.
  if (person.left_on) return person.renew_date;
  return nextDue(isDate(person.renew_date) ? person.renew_date : today, person.bill_cycle, offDays(person, today), person.bill_day);
}

/** Call this after the status of a line is saved. It starts the count when the line went off, and keeps the days when it is on again. */
export function noteLineStatus(customerId: number, today = todayISO()) {
  const person = one<OffPerson>("SELECT status, COALESCE(renew_date, '') AS renew_date, off_since, off_days FROM customers WHERE id = ?", customerId);
  if (!person) return;
  if (person.status !== "active") {
    if (!person.off_since) run("UPDATE customers SET off_since = ? WHERE id = ?", today, customerId);
  } else if (person.off_since) {
    run("UPDATE customers SET off_days = ?, off_since = '' WHERE id = ?", offDays({ ...person, status: "off" }, today), customerId);
  }
}

/** What to tell somebody who is about to record a full payment. */
export function nextDueText(person: OffPerson & { bill_cycle: string }, today = todayISO()) {
  const next = renewalAfterPayment(person, today);
  const off = offDays(person, today);
  const late = isDate(person.renew_date) && person.renew_date < today;
  return { next, off, late, another: late && next < today };
}

/** The first bill of a line that was already off when it was added: the days before count as off too. */
export function noteAddedOff(customerId: number) {
  run("UPDATE customers SET off_since = COALESCE(renew_date, '') WHERE id = ? AND status <> 'active'", customerId);
}
