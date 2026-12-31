import { closeCovered } from "@/lib/advance";
import { openBill } from "@/lib/balance";
import { billDay, nextDue } from "@/lib/bill-cycle";
import { recordLeaving } from "@/lib/billing-history";
import { openPeriod } from "@/lib/charges";
import { getDb, many, run } from "@/lib/db";
import { addDays, isDate, todayISO } from "@/lib/format";
import { noteLineStatus, offDays } from "@/lib/off-days";
import { getSubscriber, type Subscriber } from "@/lib/queries";

/**
 * Somebody who closed their connection. Nothing is deleted: `left_on` is the day they left, and the open bill becomes their
 * final bill, for the days up to `left_used`. The due date is not touched, so marking the wrong person can be taken back.
 */

/** The days a leaving date can be in: from the start of the open bill, because earlier bills are paid. */
export function leavingWindow(person: Subscriber, today = todayISO()) {
  const { from } = openPeriod(person);
  // A line that is off was last used the day it went off, as long as that is on this bill.
  const off = person.status !== "active" ? person.off_since : "";
  return { earliest: isDate(from) && from < today ? from : today, latest: today, usual: off > from && off < today ? off : today };
}

/** The subscriber as they will be once they have left on `leftOn`. Days the line was off after the due date are not billed. */
export function asLeft(person: Subscriber, leftOn: string): Subscriber {
  const late = isDate(person.renew_date) && leftOn > person.renew_date;
  return { ...person, left_on: leftOn, left_used: late ? addDays(leftOn, -offDays(person, leftOn)) : leftOn, left_paid: 0 };
}

/** Everything about a person changes together, or nothing does. */
function together(work: () => void) {
  const db = getDb();
  db.exec("BEGIN");
  try {
    work();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function markLeft(person: Subscriber, providerId: number, leftOn: string, by: string, today = todayISO()) {
  const after = asLeft(person, leftOn);
  together(() => {
    run(
      `UPDATE customers SET left_on = ?, left_used = ?, left_paid = 0, left_was = status, status = 'disconnected',
         promise_on = '', promise_was_down = 0, cut_error = '', cut_error_for = '' WHERE id = ?`,
      after.left_on,
      after.left_used,
      person.id,
    );
    noteLineStatus(person.id, today);
    recordLeaving(person, by, person.status, `Left on ${leftOn}`);
  });
  // Money received earlier can already cover the final bill.
  const saved = getSubscriber(person.id, providerId)!;
  closeCovered(saved, `Final bill closed by ${by}`, today);
  return openBill(getSubscriber(person.id, providerId)!);
}

/** They were marked by mistake. The bill is as it was before, and only days the line was off after the due date are left out. */
export function undoLeft(person: Subscriber, by: string, today = todayISO()) {
  if (!person.left_on || person.left_paid) return false;
  together(() => {
    run("UPDATE customers SET status = left_was, left_on = '', left_used = '', left_was = '' WHERE id = ?", person.id);
    noteLineStatus(person.id, today);
    // The desk chose to put the line back, so an old unpaid bill does not turn it off within the hour.
    run("UPDATE customers SET cut_for = renew_date WHERE id = ? AND status = 'active' AND renew_date < ?", person.id, today);
    recordLeaving(person, by, `Left on ${person.left_on}`, person.left_was);
  });
  return true;
}

/** The final bill will not be paid. It leaves Payments due, and a payment can still be recorded. */
export function giveUpFinalBill(person: Subscriber, by: string) {
  if (!person.left_on || person.status === "write_off" || openBill(person).balance <= 0) return false;
  together(() => {
    run("UPDATE customers SET status = 'write_off' WHERE id = ?", person.id);
    recordLeaving(person, by, `Left on ${person.left_on}`, "write_off");
  });
  return true;
}

/** They want the internet again, and the final bill is settled. A new bill starts today, on the plans they had. */
export function bringBack(person: Subscriber, by: string, today = todayISO()) {
  if (!person.left_on || openBill(person).balance > 0) return false;
  together(() => {
    const renews = nextDue(today, person.bill_cycle);
    run(
      `UPDATE customers SET status = 'active', left_on = '', left_used = '', left_paid = 0, left_was = '', renew_date = ?, plan_parts = '',
         off_since = '', off_days = 0 WHERE id = ?`,
      renews,
      person.id,
    );
    run("UPDATE customers SET bill_from = '', bill_day = ? WHERE id = ?", billDay(renews, today), person.id);
    for (const table of ["customer_extra_plans", "customer_charges"]) {
      const own = table === "customer_charges" ? " AND frequency <> 'once' AND bill_cycle <> ''" : "";
      for (const line of many<{ id: number; bill_cycle: string }>(`SELECT id, bill_cycle FROM ${table} WHERE customer_id = ?${own}`, person.id)) {
        const next = nextDue(today, line.bill_cycle);
        run(`UPDATE ${table} SET renews_on = ?, plan_parts = '' WHERE id = ?`, next, line.id);
        run(`UPDATE ${table} SET bill_from = '', bill_day = ? WHERE id = ?`, billDay(next, today), line.id);
      }
    }
    recordLeaving(person, by, `Left on ${person.left_on}`, "active");
  });
  return true;
}
