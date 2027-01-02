import { closeBill, moneyFrom, openBill, payWith } from "@/lib/balance";
import { getDb, many, one, run } from "@/lib/db";
import { makeRef, nowStamp, todayISO } from "@/lib/format";
import { renewalAfterPayment } from "@/lib/off-days";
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
  const periodEnd = renewalAfterPayment(person, today);
  const { lineItems, advance } = payWith(open.lines, open.due, open.partPaid, 0);
  const db = getDb();
  db.exec("BEGIN");
  try {
    const saved = run(
      `INSERT INTO payments
        (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items, paid_from)
       VALUES (?, 0, ?, ?, ?, ?, ?, ?, 'full', ?, ?)`,
      person.id,
      ADVANCE_METHOD,
      makeRef(),
      nowStamp(),
      person.renew_date > today ? today : person.renew_date,
      periodEnd,
      `Paid from money received earlier. ${by}`,
      lineItems,
      moneyFrom(person.id),
    );
    closeBill(person, today, periodEnd, Number(saved.lastInsertRowid), advance);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { periodEnd, advance };
}

/**
 * Closes the bills of one subscriber that are due and already covered, oldest first. Call it after a payment is saved,
 * so money for several bills closes all of them at once. With a UPI payment waiting, the desk decides about that first.
 */
export function closeDue(customerId: number, providerId: number, by: string, today = todayISO()) {
  let closed = 0;
  for (; closed < 600; closed += 1) {
    const person = getSubscriber(customerId, providerId);
    if (!person || person.status !== "active" || person.left_on || !person.renew_date || person.renew_date > today) break;
    if (one("SELECT id FROM upi_claims WHERE customer_id = ? AND status = 'pending'", customerId) || !closeCovered(person, by, today)) break;
  }
  return closed;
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
  for (const row of rows) closed += closeDue(row.id, row.provider_id, "Closed automatically", today);
  return closed;
}
