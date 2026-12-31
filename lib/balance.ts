import { billDay, renewalAfterBill } from "@/lib/bill-cycle";
import { recordPaymentChange, trackBilling } from "@/lib/billing-history";
import { invoiceFor, lineDay, openPeriod, type BillPerson } from "@/lib/charges";
import { getDb, many, one, run } from "@/lib/db";
import { addDays, formatInr, formatStamp, nowStamp, todayISO } from "@/lib/format";
import { offDays } from "@/lib/off-days";
import { listCustomerCharges, listCustomerDiscounts, listCustomerExtraPlans } from "@/lib/queries";
import { incomeDocument } from "@/lib/receipts";
import { ADVANCE_METHOD, PAID_AHEAD, RECEIVED_EARLIER, paise, type BillLine } from "@/lib/tax";

/**
 * Money still waiting to be used: every part payment recorded since the last full payment, and what that one left over.
 * A full payment closes the bill and uses the rest up. Matching on dates instead would lose the money when a renewal date is edited.
 * `pay` is the payments row, `OPEN_MONEY` picks the rows and `MONEY` is what each one is worth.
 */
export const MONEY = "CASE WHEN pay.kind = 'partial' THEN pay.amount ELSE pay.advance END";
export const OPEN_MONEY = `pay.id >= COALESCE((SELECT MAX(done.id) FROM payments done WHERE done.customer_id = pay.customer_id AND done.kind = 'full'), 0)`;

export function partPaid(customerId: number) {
  return one<{ n: number }>(`SELECT COALESCE(SUM(${MONEY}), 0) AS n FROM payments pay WHERE pay.customer_id = ? AND ${OPEN_MONEY}`, customerId)?.n ?? 0;
}

/** The open bill, what has been received for it, and what is left. `ahead` is money it does not need, which stays for later bills. Use `balance` wherever someone is asked to pay. */
export function openBill(person: BillPerson & { id: number }) {
  const parts = {
    charges: listCustomerCharges(person.id),
    discounts: listCustomerDiscounts(person.id),
    extraPlans: listCustomerExtraPlans(person.id),
  };
  const bill = invoiceFor(person, parts.charges, parts);
  const received = partPaid(person.id);
  const balance = Math.max(0, bill.due - received);
  return { ...parts, due: bill.due, lines: bill.lines, tax: bill.tax, partPaid: received, balance, ahead: Math.max(0, received - bill.due), covered: received > 0 && bill.due > 0 && balance === 0 };
}

/**
 * The lines of a payment that closes a bill of `due`, when `received` came earlier. They add up to `amount`.
 * What the bill does not need is the `advance`. Only this payment's own share of it is on the lines, because the rest is on an older receipt.
 */
export function payWith(lines: BillLine[], due: number, received: number, amount: number) {
  const advance = Math.max(0, received + amount - due);
  const fresh = Math.min(advance, amount);
  const all = fresh > 0 ? [...lines, { description: PAID_AHEAD, amount: fresh }] : lines;
  return { lineItems: JSON.stringify(withReceived(all, received - (advance - fresh))), advance };
}

/** What a payment of this amount does to the open bill. The lines of a closing payment add up to the bill less what came earlier. */
export function applyPayment(person: BillPerson & { id: number }, amount: number) {
  const open = openBill(person);
  if (amount < open.balance) {
    // Its share of the bill's tax, at the bill's own rates, for the receipt.
    const share = amount / open.due;
    const taxes = open.tax.taxes.map((tax) => ({ rate: tax.rate, cgst: paise(tax.cgst * share), sgst: paise(tax.sgst * share) }));
    const part: BillLine = { description: "Part payment", amount, taxes };
    return { kind: "partial" as const, lineItems: JSON.stringify([part]), advance: 0, balance: open.balance - amount };
  }
  return { kind: "full" as const, ...payWith(open.lines, open.due, open.partPaid, amount), balance: 0 };
}

/** What closing a bill changed. `lines` are plans and charges whose renewal moved, with the dates before and after. */
type Undo = {
  renewDate: string;
  promiseOn: string;
  promiseWasDown: number;
  planBilled: boolean;
  lines: { table: "customer_extra_plans" | "customer_charges"; id: number; from: string; to: string; day?: number; start?: string }[];
  charges: number[];
  discounts: number[];
  /** Days the line was off on this bill. Missing on payments from before that was counted. */
  offDays?: number;
  /** The real bill day, when the due date is cut by a short month. */
  billDay?: number;
  /** Where the bill started. */
  billFrom?: string;
  /** Only on a payment from somebody who has left: whether their final bill was paid before it. */
  leftPaid?: number;
};

/** Keeps the days the open bill is for with a payment toward it, for the receipt. Call it before the due date moves on. */
export function keepPeriod(paymentId: number, person: Parameters<typeof openPeriod>[0] & Pick<BillPerson, "left_on" | "left_used" | "left_paid">) {
  let { from, to } = openPeriod(person);
  if (person.left_on) {
    to = person.left_used || person.left_on;
    if (person.left_paid || to <= from) from = to = "";
  }
  run("UPDATE payments SET billed_from = ?, billed_to = ? WHERE id = ?", from, to, paymentId);
}

/**
 * Marks everything on a fully paid bill as billed and moves each renewal on by its own period.
 * `person` is the subscriber as they were billed, and `today` the day their line is on again. Call it inside the transaction that records the payment, once its row is saved.
 */
export function closeBill(
  person: BillPerson & { id: number; status: string; renew_date: string; promise_on: string; promise_was_down: number; off_since: string; off_days: number },
  today: string,
  periodEnd: string,
  paymentId: number,
  advance: number,
) {
  const charges = listCustomerCharges(person.id);
  const extraPlans = listCustomerExtraPlans(person.id);
  const { usedDiscounts } = invoiceFor(person, charges, { discounts: listCustomerDiscounts(person.id), extraPlans });
  const off = offDays(person, today);
  const undo: Undo = {
    renewDate: person.renew_date,
    promiseOn: person.promise_on,
    promiseWasDown: person.promise_was_down,
    planBilled: person.plan_frequency === "once" && !person.plan_billed,
    lines: [],
    charges: charges.filter((charge) => charge.frequency === "once" && !charge.billed).map((charge) => charge.id),
    discounts: usedDiscounts,
    offDays: off,
    billDay: person.bill_day,
    billFrom: openPeriod(person).from,
  };
  keepPeriod(paymentId, person);
  if (person.left_on) {
    // A final bill. No renewal moves, and the line stays off.
    const last: Undo = { ...undo, offDays: person.off_days, billFrom: person.bill_from, leftPaid: person.left_paid ?? 0 };
    for (const id of undo.charges) run("UPDATE customer_charges SET billed = 1 WHERE id = ?", id);
    for (const id of usedDiscounts) run("UPDATE customer_discounts SET billed = 1 WHERE id = ? AND frequency = 'once'", id);
    run("UPDATE customers SET left_paid = 1, plan_billed = CASE WHEN plan_frequency = 'once' THEN 1 ELSE plan_billed END WHERE id = ?", person.id);
    run("UPDATE payments SET undo = ?, advance = ? WHERE id = ?", JSON.stringify(last), advance, paymentId);
    return;
  }
  // The database keeps the bill day by itself. Only days off give a new one, which a short month could hide.
  const newDay = (renews: string) => billDay(addDays(renews, off));
  const move = (table: Undo["lines"][number]["table"], line: { id: number; renews_on: string; bill_cycle: string; bill_day: number; bill_from: string }) => {
    const renews = line.renews_on || person.renew_date;
    const day = lineDay(person, line);
    const to = renewalAfterBill(renews, line.bill_cycle, person.renew_date, off, day);
    run(`UPDATE ${table} SET renews_on = ? WHERE id = ?`, to, line.id);
    if (to !== renews) run(`UPDATE ${table} SET bill_day = ? WHERE id = ?`, off > 0 ? newDay(renews) : Math.max(day ?? 0, billDay(renews)), line.id);
    undo.lines.push({ table, id: line.id, from: line.renews_on, to, day: line.bill_day, start: line.bill_from });
  };
  for (const plan of extraPlans) move("customer_extra_plans", plan);
  for (const charge of charges) if (charge.frequency !== "once" && charge.bill_cycle) move("customer_charges", charge);
  for (const id of undo.charges) run("UPDATE customer_charges SET billed = 1 WHERE id = ?", id);
  for (const id of usedDiscounts) run("UPDATE customer_discounts SET billed = 1 WHERE id = ? AND frequency = 'once'", id);
  run("UPDATE customers SET renew_date = ?, status = 'active', promise_on = '', promise_was_down = 0, off_since = '', off_days = 0 WHERE id = ?", periodEnd, person.id);
  if (off > 0) run("UPDATE customers SET bill_day = ? WHERE id = ?", newDay(person.renew_date), person.id);
  if (person.plan_frequency === "once") run("UPDATE customers SET plan_billed = 1 WHERE id = ?", person.id);
  run("UPDATE payments SET undo = ?, advance = ? WHERE id = ?", JSON.stringify(undo), advance, paymentId);
}

/** What a corrected amount does to the money a full payment kept for later bills. */
export function correctedAdvance(
  customerId: number,
  payment: { id: number; amount: number; kind: string; undo: string; advance: number; line_items: string },
  amount: number,
): { ok: true; advance: number; lineItems: string } | { ok: false; error: string } {
  const same = { ok: true as const, advance: payment.advance, lineItems: payment.line_items };
  // Payments from before `undo` was kept did not always list every line, so there is nothing sure to compare with.
  if (amount === payment.amount || payment.kind !== "full" || !payment.undo) return same;
  if (payment.id !== lastFullPayment(customerId)) {
    if (payment.advance === 0) return same;
    return { ok: false, error: "The extra money from this payment is already used on a later bill. Cancel this payment, then record it again with the right amount." };
  }
  const lines = JSON.parse(payment.line_items || "[]") as BillLine[];
  const bill = lines.filter((line) => line.description !== PAID_AHEAD);
  const wasFresh = lines.reduce((sum, line) => sum + line.amount, 0) - bill.reduce((sum, line) => sum + line.amount, 0);
  const fresh = Math.max(0, amount - bill.reduce((sum, line) => sum + line.amount, 0));
  return {
    ok: true,
    advance: payment.advance - wasFresh + fresh,
    lineItems: JSON.stringify(fresh > 0 ? [...bill, { description: PAID_AHEAD, amount: fresh }] : bill),
  };
}

function lastFullPayment(customerId: number) {
  return one<{ id: number | null }>("SELECT MAX(id) AS id FROM payments WHERE customer_id = ? AND kind = 'full'", customerId)?.id ?? 0;
}

/**
 * Takes back a payment recorded by mistake, or one that bounced. Its receipt stays, marked as cancelled.
 * A part payment stops counting toward the open bill. The payment that closed the last bill opens that bill again.
 * Bills that were closed since then with money received earlier open again too, because that money may be going back.
 * An older one cannot be cancelled once a newer payment closed a bill, because later bills were built on it.
 */
export function cancelPayment(person: { id: number; renew_date: string }, providerId: number, paymentId: number, reason: string, by: string): Cancelled {
  const later = many<{ id: number; method: string }>(
    "SELECT id, method FROM payments WHERE customer_id = ? AND kind = 'full' AND id > ? ORDER BY id DESC",
    person.id,
    paymentId,
  );
  const undoFirst = later.every((payment) => payment.method === ADVANCE_METHOD) ? later.map((payment) => payment.id) : [];
  const db = getDb();
  db.exec("BEGIN");
  try {
    let renewDate = person.renew_date;
    let reopened = false;
    for (const id of [...undoFirst, paymentId]) {
      const result = cancelOne({ id: person.id, renew_date: renewDate }, providerId, id, reason, by);
      if (!result.ok) {
        db.exec("ROLLBACK");
        return result;
      }
      renewDate = result.renewDate;
      reopened ||= result.reopened;
    }
    db.exec("COMMIT");
    return { ok: true, reopened, renewDate };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

type Cancelled = { ok: true; reopened: boolean; renewDate: string } | { ok: false; error: string };

function cancelOne(person: { id: number; renew_date: string }, providerId: number, paymentId: number, reason: string, by: string): Cancelled {
  const payment = one<{ id: number; amount: number; method: string; reference: string; paid_at: string; period_end: string; kind: string; undo: string }>(
    "SELECT id, amount, method, reference, paid_at, period_end, kind, undo FROM payments WHERE id = ? AND customer_id = ?",
    paymentId,
    person.id,
  );
  if (!payment) return { ok: false, error: "That payment was not found on this account." };
  const lastFull = lastFullPayment(person.id);
  const full = payment.kind === "full";
  if (payment.id < lastFull) return { ok: false, error: "This payment belongs to a bill that is closed. Cancel the newest full payment first." };
  if (full && !payment.undo) return { ok: false, error: "This payment was recorded before cancelling was available, so its bill cannot be opened again. Edit the payment, or change the renewal date with Change Plan." };
  if (full && person.renew_date !== payment.period_end) {
    return { ok: false, error: "The renewal date was changed after this payment, so its bill cannot be opened again. Edit the payment instead." };
  }
  const receipt = incomeDocument(payment.id, { role: "admin", providerId, uid: 0 });
  if (!receipt) return { ok: false, error: "That payment was not found on this account." };
  const undo = full ? (JSON.parse(payment.undo) as Undo) : null;
  if (undo?.leftPaid !== undefined && !one("SELECT id FROM customers WHERE id = ? AND left_on <> ''", person.id)) {
    return { ok: false, error: "This payment closed a final bill, and the subscriber has come back since. Edit the payment instead." };
  }
  {
    run(
      "INSERT INTO cancelled_payments (id, customer_id, amount, method, reference, paid_at, reason, cancelled_at, cancelled_by, receipt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      payment.id,
      person.id,
      payment.amount,
      payment.method,
      payment.reference,
      payment.paid_at,
      reason,
      nowStamp(),
      by,
      JSON.stringify({ ...receipt, status: "Cancelled", note: "This payment was cancelled. It does not count toward any bill." }),
    );
    run("DELETE FROM payments WHERE id = ?", payment.id);
    // A rejected UPI claim lets the subscriber send the same reference again.
    run("UPDATE upi_claims SET status = 'rejected', decided_at = ?, decided_by = ? WHERE payment_id = ? AND status = 'confirmed'", nowStamp(), by, payment.id);
    recordPaymentChange(person.id, by, payment.reference, "removed", [
      { field: "Amount", from: formatInr(payment.amount), to: "" },
      { field: "Method", from: payment.method, to: "" },
      { field: "Paid", from: formatStamp(payment.paid_at), to: "" },
      { field: "Reason", from: reason, to: "" },
    ]);
    if (undo) {
      trackBilling(person.id, by, () => {
        const promise = undo.promiseOn >= todayISO() ? undo.promiseOn : "";
        run(
          "UPDATE customers SET renew_date = ?, promise_on = ?, promise_was_down = ?, cut_for = '', off_days = ? WHERE id = ?",
          undo.renewDate,
          promise,
          promise ? undo.promiseWasDown : 0,
          undo.offDays ?? 0,
          person.id,
        );
        if (undo.billDay) run("UPDATE customers SET bill_day = ? WHERE id = ?", undo.billDay, person.id);
        // The plan can have another cycle by now, so the start of the bill is not worked out again.
        if (undo.billFrom) run("UPDATE customers SET bill_from = ? WHERE id = ?", undo.billFrom, person.id);
        if (undo.leftPaid !== undefined) run("UPDATE customers SET left_paid = ? WHERE id = ?", undo.leftPaid, person.id);
        if (undo.planBilled) run("UPDATE customers SET plan_billed = 0 WHERE id = ?", person.id);
        // A line edited since the payment keeps its new date.
        for (const line of undo.lines) {
          const moved = run(`UPDATE ${line.table} SET renews_on = ? WHERE id = ? AND customer_id = ? AND renews_on = ?`, line.from, line.id, person.id, line.to);
          if (moved.changes && line.start) run(`UPDATE ${line.table} SET bill_from = ? WHERE id = ?`, line.start, line.id);
          if (moved.changes && line.day) run(`UPDATE ${line.table} SET bill_day = ? WHERE id = ?`, line.day, line.id);
        }
        for (const id of undo.charges) run("UPDATE customer_charges SET billed = 0 WHERE id = ? AND customer_id = ?", id, person.id);
        for (const id of undo.discounts) run("UPDATE customer_discounts SET billed = 0 WHERE id = ? AND customer_id = ? AND frequency = 'once'", id, person.id);
      });
    }
  }
  return { ok: true, reopened: full, renewDate: undo?.renewDate ?? person.renew_date };
}

export function withReceived(lines: BillLine[], received: number): BillLine[] {
  return received > 0 ? [...lines, { description: RECEIVED_EARLIER, amount: -received }] : lines;
}
