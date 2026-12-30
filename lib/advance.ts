import { closeBill, openBill, payWith } from "@/lib/balance";
import { getDb, many, one, run } from "@/lib/db";
import { makeRef, nowStamp, todayISO } from "@/lib/format";
import { renewalAfterPayment } from "@/lib/promise-pay";
import { getSubscriber } from "@/lib/queries";
import { ADVANCE_METHOD } from "@/lib/tax";

type Person = NonNullable<ReturnType<typeof getSubscriber>>;

/**
 * Closes a bill that money received earlier already covers, and moves the renewal on. No new money comes in,
 * so the closing payment is for ₹0. What the bill does not need stays for the next one.
 */
export function closeCovered(person: Person, by: string, today = todayISO()) {
  const open = openBill(person);
  if (!open.covered) return null;
  // The money arrived on this day, so a bill it covered in time is not treated as paid late.
  const received = one<{ at: string }>("SELECT paid_at AS at FROM payments WHERE customer_id = ? AND method <> ? ORDER BY id DESC LIMIT 1", person.id, ADVANCE_METHOD)?.at.slice(0, 10) ?? today;
  // A line that was off starts again today. It is not billed for the days it was off.
  const paidOn = person.status === "active" || received > person.renew_date ? received : today;
  const periodEnd = renewalAfterPayment(person.renew_date, person.promise_on, paidOn, person.bill_cycle);
  const { lineItems, advance } = payWith(open.lines, open.due, open.partPaid, 0);
  const db = getDb();
  db.exec("BEGIN");
  try {
    const saved = run(
      `INSERT INTO payments
        (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items)
       VALUES (?, 0, ?, ?, ?, ?, ?, ?, 'full', ?)`,
      person.id,
      ADVANCE_METHOD,
      makeRef(),
      nowStamp(),
      person.renew_date > today ? today : person.renew_date,
      periodEnd,
      `Paid from money received earlier. ${by}`,
      lineItems,
    );
    closeBill(person, paidOn, periodEnd, Number(saved.lastInsertRowid), advance);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { periodEnd, advance };
}

/** Bills that are due and already covered close by themselves. Several can close at once when the server was off for a while. */
export function closeCoveredBills(today = todayISO()) {
  const rows = many<{ id: number; provider_id: number }>(
    `SELECT c.id, u.provider_id
     FROM customers c
     JOIN users u ON u.id = c.user_id
     JOIN providers pr ON pr.id = u.provider_id
     WHERE c.status = 'active' AND c.renew_date <> '' AND c.renew_date <= ? AND pr.closed_at = ''
       AND EXISTS (SELECT 1 FROM payments pay WHERE pay.customer_id = c.id AND (pay.kind = 'partial' OR pay.advance > 0))
       AND NOT EXISTS (SELECT 1 FROM upi_claims k WHERE k.customer_id = c.id AND k.status = 'pending')`,
    today,
  );
  let closed = 0;
  for (const row of rows) {
    for (let count = 0; count < 60; count += 1) {
      const person = getSubscriber(row.id, row.provider_id);
      if (!person || person.renew_date > today || !closeCovered(person, "Closed automatically", today)) break;
      closed += 1;
    }
  }
  return closed;
}
