import { lastFullPayment, openBill, partLine, reopenBill, type Undo } from "@/lib/balance";
import { recordPaymentChange, trackBilling } from "@/lib/billing-history";
import { getDb, one, run } from "@/lib/db";
import { formatDate, formatInr, todayISO } from "@/lib/format";
import { receiptYear, receivedStamp } from "@/lib/payment-date";
import type { Subscriber } from "@/lib/queries";
import { ADVANCE_METHOD, BALANCE_MOVED, BALANCE_WAIVED, PAID_AHEAD, type BillLine } from "@/lib/tax";

/**
 * Correcting the amount of a recorded payment. When it turns out to be less than its bill needed, the rest is either
 * still due or waived, and the owner says which. Nothing is dropped without a word.
 */

type Row = {
  id: number;
  amount: number;
  method: string;
  note: string;
  reference: string;
  paid_at: string;
  period_start: string;
  period_end: string;
  billed_from: string;
  billed_to: string;
  kind: string;
  undo: string;
  advance: number;
  line_items: string;
};

export type Rest = "due" | "waived";

const read = (id: number, customerId: number) =>
  one<Row>(
    "SELECT id, amount, method, note, reference, paid_at, period_start, period_end, billed_from, billed_to, kind, undo, advance, COALESCE(line_items, '') AS line_items FROM payments WHERE id = ? AND customer_id = ?",
    id,
    customerId,
  );

const sum = (lines: BillLine[]) => lines.reduce((total, line) => total + line.amount, 0);
const corrected = (line: BillLine) => line.description === BALANCE_MOVED || line.description === BALANCE_WAIVED;

/** What a payment had to bring in for its bill, and what can be done when it brought in less. */
function standing(person: Subscriber, payment: Row) {
  const lines = JSON.parse(payment.line_items || "[]") as BillLine[];
  const last = lastFullPayment(person.id);
  if (payment.kind === "partial") {
    // Money on the open bill counts by its amount, so there is nothing to settle.
    const part = lines[0];
    return { lines, last, needed: payment.id > last ? null : payment.amount + (part?.short ?? 0), way: "charge" as const };
  }
  const undo = payment.undo ? (JSON.parse(payment.undo) as Undo) : null;
  // Payments from before `undo` was kept did not always list every line. They closed the bill, so the amount was the bill.
  const needed = undo ? sum(lines.filter((line) => !corrected(line) && line.description !== PAID_AHEAD)) : payment.amount - sum(lines.filter(corrected));
  const cameBack = undo?.leftPaid !== undefined && !person.left_on;
  const way = undo && payment.id === last && person.renew_date === payment.period_end && !cameBack ? ("reopen" as const) : ("charge" as const);
  return { lines, last, needed, way };
}

/** For the form: how much the bill needed, and what "still due" would do. `later` is money recorded after this payment. */
export function correctionFor(person: Subscriber, paymentId: number) {
  const payment = read(paymentId, person.id);
  if (!payment) return null;
  const { needed, way } = standing(person, payment);
  const later = one<{ n: number }>("SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE customer_id = ? AND kind = 'partial' AND id > ?", person.id, paymentId)?.n ?? 0;
  return { needed, way, later };
}

/** The charge that an earlier correction put on a later bill. */
const movedCharge = (lines: BillLine[]) => lines.find((line) => line.charge)?.charge ?? 0;

/** Puts the rest on the open bill. Its tax or a discount can change what a charge comes to, so the amount is set to add up. */
function addRest(person: Subscriber, rest: number, payment: Row) {
  const before = openBill(person).due;
  const upTo = payment.billed_to || payment.period_end;
  const id = Number(
    run(
      "INSERT INTO customer_charges (customer_id, kind, label, frequency, bill_cycle, amount, tax_included, tax_percent, activated_on) VALUES (?, 'other', ?, 'once', '', ?, 1, 0, ?)",
      person.id,
      `Unpaid on the bill to ${formatDate(upTo)}`,
      rest,
      todayISO(),
    ).lastInsertRowid,
  );
  let amount = rest;
  for (let count = 0; count < 3; count += 1) {
    const added = openBill(person).due - before;
    if (added === rest || added <= 0) break;
    amount = Math.max(1, Math.round((amount * rest) / added));
    run("UPDATE customer_charges SET amount = ? WHERE id = ?", amount, id);
  }
  return id;
}

export type Correction = { ok: true; notice: string; reopened: boolean } | { ok: false; error: string };

/** Saves a corrected payment. `rest` is what happens to money the bill still needed. Everything is saved together, or nothing. */
export function correctPayment(person: Subscriber, paymentId: number, next: { amount: number; method: string; note: string; receivedOn?: string }, rest: Rest | "", by: string): Correction {
  const payment = read(paymentId, person.id);
  if (!payment) return { ok: false, error: "That payment was not found on this account." };
  if (payment.method === ADVANCE_METHOD) return { ok: false, error: "This bill was paid with money received earlier. Edit or cancel the payment that money came from." };
  const wasOn = payment.paid_at.slice(0, 10);
  const receivedOn = next.receivedOn || wasOn;
  if (receiptYear(receivedOn) !== receiptYear(wasOn)) {
    return { ok: false, error: "That day is in another financial year, and the receipt number belongs to its year. Cancel this payment, then record it again with the right day." };
  }
  const fields = [
    { field: "Received on", from: formatDate(wasOn), to: formatDate(receivedOn) },
    { field: "Amount", from: formatInr(payment.amount), to: formatInr(next.amount) },
    { field: "Method", from: payment.method, to: next.method },
    { field: "Note", from: payment.note || "—", to: next.note || "—" },
  ].filter((change) => change.from !== change.to);
  if (fields.length === 0) return { ok: true, notice: "Nothing was changed on this payment.", reopened: false };

  const { lines, last, needed, way } = standing(person, payment);
  const repriced = next.amount !== payment.amount;
  const short = repriced && needed !== null ? Math.max(0, needed - next.amount) : 0;
  const over = repriced && needed !== null ? Math.max(0, next.amount - needed) : 0;
  if (repriced && payment.kind === "full" && payment.id !== last && payment.advance > 0) {
    return { ok: false, error: "The extra money from this payment is already used on a later bill. Cancel this payment, then record it again with the right amount." };
  }
  if (over > 0 && payment.id !== last) {
    return { ok: false, error: `A later payment has closed another bill since. Keep this one at ${formatInr(needed ?? 0)}, and record the extra ${formatInr(over)} as its own payment, so it counts.` };
  }
  if (short > 0 && rest !== "due" && rest !== "waived") return { ok: false, error: `The bill needed ${formatInr(needed ?? 0)}. Choose what happens to the other ${formatInr(short)}.` };
  const moved = repriced ? movedCharge(lines) : 0;
  if (moved && one("SELECT id FROM customer_charges WHERE id = ? AND billed = 1", moved)) {
    return { ok: false, error: "The rest of this bill is already paid on a later bill, so the amount can no longer be changed." };
  }

  const db = getDb();
  db.exec("BEGIN");
  try {
    let saved = { kind: payment.kind, advance: payment.advance, line_items: payment.line_items, undo: payment.undo, period_end: payment.period_end };
    let notice = "Payment updated. The renewal date is unchanged.";
    let reopened = false;
    if (moved) trackBilling(person.id, by, () => run("DELETE FROM customer_charges WHERE id = ? AND customer_id = ?", moved, person.id));
    let charge = 0;
    if (short > 0 && rest === "due" && way === "charge") {
      trackBilling(person.id, by, () => {
        charge = addRest(person, short, payment);
      });
      notice = `Payment updated. The other ${formatInr(short)} is on the open bill as a one-time charge.`;
    }
    if (short > 0 && rest === "waived") notice = `Payment updated. The other ${formatInr(short)} is waived.`;

    if (short > 0 && rest === "due" && way === "reopen") {
      const undo = JSON.parse(payment.undo) as Undo;
      // It counts for nothing while the bill is worked out again, and then as a part payment.
      run("UPDATE payments SET kind = 'partial', amount = 0, advance = 0, undo = '' WHERE id = ?", payment.id);
      reopenBill(person.id, undo, by);
      // The owner decides when to turn the line off. A bill that opens again does not do it within the hour.
      run("UPDATE customers SET cut_for = renew_date WHERE id = ? AND renew_date < ?", person.id, todayISO());
      const again = { ...person, ...one<Subscriber>("SELECT renew_date, bill_day, bill_from, left_paid, plan_billed, promise_on, off_days FROM customers WHERE id = ?", person.id)! };
      const open = openBill(again);
      saved = { kind: "partial", advance: 0, line_items: JSON.stringify([partLine(open, next.amount)]), undo: "", period_end: undo.renewDate };
      const left = Math.max(0, open.balance - next.amount);
      notice = `Payment updated. The bill due ${formatDate(undo.renewDate)} is open again, with ${formatInr(left)} left to pay. The line was not turned off.`;
      reopened = true;
    } else if (repriced && payment.kind === "partial") {
      const part = lines[0];
      const share = part?.amount ? next.amount / part.amount : 1;
      const line: BillLine = {
        description: part?.description ?? "Part payment",
        amount: next.amount,
        ...(part?.taxes ? { taxes: part.taxes.map((tax) => ({ rate: tax.rate, cgst: tax.cgst * share, sgst: tax.sgst * share })) } : {}),
        ...(short > 0 ? { short } : {}),
        ...(charge ? { charge } : {}),
      };
      saved.line_items = JSON.stringify([line]);
    } else if (repriced) {
      const bill = lines.filter((line) => !corrected(line) && line.description !== PAID_AHEAD);
      const wasFresh = sum(lines.filter((line) => line.description === PAID_AHEAD));
      const listed = payment.undo || short > 0 || lines.some(corrected);
      if (short > 0) bill.push({ description: rest === "waived" ? BALANCE_WAIVED : BALANCE_MOVED, amount: -short, ...(charge ? { charge } : {}) });
      else if (over > 0 && payment.undo) bill.push({ description: PAID_AHEAD, amount: over });
      if (listed) saved.line_items = JSON.stringify(bill);
      if (payment.undo) saved.advance = payment.advance - wasFresh + over;
      if (saved.advance > 0) notice += ` ${formatInr(saved.advance)} is kept for later bills.`;
    }
    if (receivedOn !== wasOn) {
      // The period starts on the due date, or on the day received when that is earlier. Ratings compare the two.
      const due = payment.undo ? (JSON.parse(payment.undo) as Undo).renewDate : payment.period_start < wasOn ? payment.period_start : receivedOn;
      run("UPDATE payments SET paid_at = ?, period_start = ? WHERE id = ?", receivedStamp(receivedOn), due > receivedOn ? receivedOn : due, payment.id);
    }
    run(
      "UPDATE payments SET amount = ?, method = ?, note = ?, kind = ?, advance = ?, line_items = ?, undo = ?, period_end = ?, receipt_snapshot = '' WHERE id = ? AND customer_id = ?",
      next.amount,
      next.method,
      next.note,
      saved.kind,
      saved.advance,
      saved.line_items,
      saved.undo,
      saved.period_end,
      payment.id,
      person.id,
    );
    if (short > 0) fields.push({ field: "Rest of the bill", from: "—", to: `${formatInr(short)} ${rest === "waived" ? "waived" : "still due"}` });
    recordPaymentChange(person.id, by, payment.reference, "changed", fields);
    db.exec("COMMIT");
    return { ok: true, notice, reopened };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
