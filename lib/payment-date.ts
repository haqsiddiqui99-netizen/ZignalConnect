import { one } from "@/lib/db";
import { addDays, formatDate, isDate, nowStamp, todayISO } from "@/lib/format";

/** The day a payment was received. It is for receipts, reports and ratings. It never moves the bill day. */

/** Older than this is more often a typing mistake in the year than a real payment. */
const OLD_DAYS = 365;
/** A hand entry is given this many days, whatever its date says. */
const HAND_DAYS_LATER = 3;
/** One saved with the day it was typed in may be older money. Less than a month, so the next monthly payment does not count. */
const TYPED_IN_LATER = 27;

export const isOld = (day: string, today = todayISO()) => day < addDays(today, -OLD_DAYS);

export function receivedProblem(day: string, today = todayISO()) {
  if (!isDate(day) || addDays(day, 0) !== day) return "Enter the day the payment was received.";
  if (day > today) return `The day received, ${formatDate(day)}, is in the future.`;
  return "";
}

/** A day that is not today has no time. */
export const receivedStamp = (day: string, today = todayISO()) => (day === today ? nowStamp() : `${day} 00:00`);

/** Receipt numbers run for a year from 1 April. */
export const receiptYear = (day: string) => Number(day.slice(0, 4)) - (day.slice(5, 7) < "04" ? 1 : 0);

/** A payment of the same amount that may be the same money as one received on `day`. */
export function samePayment(customerId: number, amount: number, day: string) {
  return one<{ id: number; method: string; paid_at: string; note: string }>(
    `SELECT id, method, paid_at, note FROM payments
     WHERE customer_id = ? AND amount = ? AND (
       substr(paid_at, 1, 10) BETWEEN ? AND ?
       OR (reference GLOB 'ZIG[0-9]*' AND paid_at NOT LIKE '% 00:00' AND substr(paid_at, 1, 10) BETWEEN ? AND ?)
     ) ORDER BY id DESC LIMIT 1`,
    customerId,
    amount,
    addDays(day, -1),
    addDays(day, HAND_DAYS_LATER),
    day,
    addDays(day, TYPED_IN_LATER),
  );
}
