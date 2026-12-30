import { cycleAfter, nextRenewalDate } from "@/lib/bill-cycle";
import { openBill } from "@/lib/balance";
import { recordLineCut } from "@/lib/billing-history";
import { many, one, run } from "@/lib/db";
import { addDays, indiaTime, isDate, todayISO } from "@/lib/format";
import { cutDue, hasBox, pushCustomerLine, setLine } from "@/lib/line-sync";
import { getSubscriber, type Subscriber } from "@/lib/queries";

export const PROMISE_WINDOW_DAYS = 14;

/** Kept in the history. It was "Promise missed" while the line was marked off without waiting for the router (until 31 Dec 2026). */
const CUT_FOR_PROMISE = "Promise to pay missed";

export function promiseWindow(renewDate: string, today = todayISO()) {
  const due = isDate(renewDate) && renewDate > today ? renewDate : today;
  return { earliest: addDays(due, 1), latest: addDays(due, PROMISE_WINDOW_DAYS) };
}

export function promiseAllowed(person: { status: string }, due: number) {
  if (due <= 0) return false;
  return person.status === "active" || person.status === "disconnected";
}

export function renewalAfterPayment(renewDate: string, promiseOn: string, paidOn: string, cycle: string) {
  if (isDate(promiseOn) && paidOn <= promiseOn && isDate(renewDate)) return cycleAfter(renewDate, cycle);
  return nextRenewalDate(renewDate, paidOn, cycle);
}

/** Money the subscriber says they paid, or that a spreadsheet lists, which the desk has not decided on yet. */
function paymentWaiting(customerId: number) {
  return Boolean(
    one("SELECT id FROM upi_claims WHERE customer_id = ? AND status = 'pending'", customerId) ??
      one("SELECT id FROM import_held WHERE customer_id = ? AND status = 'waiting'", customerId),
  );
}

/** Lines are cut between 9 am and 8 pm in India, so the subscriber can reach the office. */
const CUT_FROM = 9;
const CUT_UNTIL = 20;

/**
 * Turns off the lines whose bill is unpaid the day after the renewal date, or the day after a promise to pay.
 * A line whose router does not answer stays active here and is tried again on the next hourly run.
 */
export async function cutUnpaidLines(at = Date.now()) {
  const { date: today, hour } = indiaTime(at);
  const result = { cut: 0, failed: 0 };
  if (hour < CUT_FROM || hour >= CUT_UNTIL) return result;
  const rows = many<{ id: number; provider_id: number }>(
    `SELECT c.id, u.provider_id
     FROM customers c
     JOIN users u ON u.id = c.user_id
     JOIN providers pr ON pr.id = u.provider_id
     WHERE c.status = 'active' AND c.renew_date < ? AND pr.closed_at = ''
       AND ((c.promise_on <> '' AND c.promise_on < ?) OR (c.promise_on = '' AND c.disconnect_unpaid = 1 AND c.cut_for <> c.renew_date))
     ORDER BY RANDOM()`,
    today,
    today,
  );
  const keepReason = (person: Subscriber, detail: string) =>
    run("UPDATE customers SET cut_error = ?, cut_error_for = renew_date WHERE id = ? AND renew_date = ?", detail, person.id, person.renew_date);
  const keepFailure = (person: Subscriber, detail: string) => {
    keepReason(person, detail);
    result.failed += 1;
  };
  // A router that is down answers nobody. After a few misses in a row the rest of that desk waits for the next run.
  // The order is random, so a few lines with a wrong username do not hold up the others every time.
  const misses = new Map<number, number>();
  for (const row of rows) {
    const person = getSubscriber(row.id, row.provider_id);
    if (!person || !cutDue(person, today) || paymentWaiting(person.id) || openBill(person).balance <= 0) continue;
    if (!person.line_name && hasBox(row.provider_id)) {
      // Nobody can be told to cut it, so it must not look cut. The desk sees why, and nothing is wrong with the box.
      keepReason(person, "No PPPoE username is saved for this subscriber, so the network cannot be told. Add it on Account, then Edit.");
      continue;
    }
    if ((misses.get(row.provider_id) ?? 0) >= 3) {
      keepFailure(person, "The network box did not accept the change for other lines, so this line was not tried.");
      continue;
    }
    const line = await pushCustomerLine(row.provider_id, person.line_name, false);
    if (line?.state === "error") {
      misses.set(row.provider_id, (misses.get(row.provider_id) ?? 0) + 1);
      keepFailure(person, line.detail);
      continue;
    }
    misses.delete(row.provider_id);
    const saved = run(
      `UPDATE customers SET status = 'disconnected', cut_for = renew_date, promise_on = '', promise_was_down = 0, cut_error = '', cut_error_for = '', line_error = ''
       WHERE id = ? AND status = 'active' AND renew_date = ? AND promise_on = ?`,
      person.id,
      person.renew_date,
      person.promise_on,
    );
    if (Number(saved.changes) === 0) {
      // A payment or a promise arrived while the router was answering.
      if (getSubscriber(row.id, row.provider_id)?.status === "active") await setLine(row.provider_id, person, true);
      continue;
    }
    recordLineCut(person, person.promise_on ? CUT_FOR_PROMISE : "Not paid");
    result.cut += 1;
  }
  return result;
}

export function settleExpiredDeskPromises(today = todayISO()) {
  run("UPDATE providers SET promise_on = '' WHERE promise_on <> '' AND promise_on < ?", today);
}

/** Clears promises whose day has passed. One that turns the line off is kept until cutUnpaidLines has done that. */
export function settleExpiredPromises(today = todayISO()) {
  const due = many<{ id: number; provider_id: number }>(
    `SELECT c.id, u.provider_id
     FROM customers c
     JOIN users u ON u.id = c.user_id
     WHERE c.promise_on <> '' AND c.promise_on < ?`,
    today,
  );
  for (const row of due) {
    const person = getSubscriber(row.id, row.provider_id);
    // With a payment waiting, the desk has not checked yet whether they paid.
    if (!person || paymentWaiting(person.id)) continue;
    if (cutDue(person, today) && openBill(person).balance > 0) continue;
    run("UPDATE customers SET promise_on = '', promise_was_down = 0 WHERE id = ?", person.id);
  }
}
