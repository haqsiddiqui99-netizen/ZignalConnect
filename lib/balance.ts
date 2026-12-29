import { renewalAfterBill } from "@/lib/bill-cycle";
import { recordPaymentChange, trackBilling } from "@/lib/billing-history";
import { invoiceFor, type BillPerson } from "@/lib/charges";
import { getDb, one, run } from "@/lib/db";
import { formatInr, formatStamp, isDate, nowStamp, todayISO } from "@/lib/format";
import { listCustomerCharges, listCustomerDiscounts, listCustomerExtraPlans } from "@/lib/queries";
import { incomeDocument } from "@/lib/receipts";
import { RECEIVED_EARLIER, paise, type BillLine } from "@/lib/tax";

/**
 * Part payments still waiting to be used: every one recorded since the last full payment.
 * A full payment closes the bill and uses them up. Matching on dates instead would lose the money when a renewal date is edited.
 * `pay` is the payments row this condition applies to.
 */
export const OPEN_PART_PAYMENT = `pay.kind = 'partial'
  AND pay.id > COALESCE((SELECT MAX(done.id) FROM payments done WHERE done.customer_id = pay.customer_id AND done.kind = 'full'), 0)`;

export function partPaid(customerId: number) {
  return one<{ n: number }>(`SELECT COALESCE(SUM(pay.amount), 0) AS n FROM payments pay WHERE pay.customer_id = ? AND ${OPEN_PART_PAYMENT}`, customerId)?.n ?? 0;
}

/** The open bill, what has been paid toward it, and what is left. Use `balance` wherever someone is asked to pay. */
export function openBill(person: BillPerson & { id: number }) {
  const parts = {
    charges: listCustomerCharges(person.id),
    discounts: listCustomerDiscounts(person.id),
    extraPlans: listCustomerExtraPlans(person.id),
  };
  const bill = invoiceFor(person, parts.charges, parts);
  const received = partPaid(person.id);
  const balance = Math.max(0, bill.due - received);
  return { ...parts, due: bill.due, lines: bill.lines, tax: bill.tax, partPaid: received, balance, covered: received > 0 && bill.due > 0 && balance === 0 };
}

/** What a payment of this amount does to the open bill. The lines of a closing payment add up to the bill less what came earlier. */
export function applyPayment(person: BillPerson & { id: number }, amount: number) {
  const open = openBill(person);
  if (amount < open.balance) {
    // Its share of the bill's tax, at the bill's own rates, for the receipt.
    const share = amount / open.due;
    const taxes = open.tax.taxes.map((tax) => ({ rate: tax.rate, cgst: paise(tax.cgst * share), sgst: paise(tax.sgst * share) }));
    const part: BillLine = { description: "Part payment", amount, taxes };
    return { kind: "partial" as const, lineItems: JSON.stringify([part]), balance: open.balance - amount };
  }
  const { lines } = invoiceFor(person, open.charges, { ...open, paid: amount + open.partPaid });
  return { kind: "full" as const, lineItems: JSON.stringify(withReceived(lines, open.partPaid)), balance: 0 };
}

/** What closing a bill changed. `lines` are plans and charges whose renewal moved, with the dates before and after. */
type Undo = {
  renewDate: string;
  promiseOn: string;
  promiseWasDown: number;
  planBilled: boolean;
  lines: { table: "customer_extra_plans" | "customer_charges"; id: number; from: string; to: string }[];
  charges: number[];
  discounts: number[];
};

/**
 * Marks everything on a fully paid bill as billed and moves each renewal on by its own period.
 * `person` is the subscriber as they were billed. Call it inside the transaction that records the payment, once its row is saved.
 */
export function closeBill(
  person: BillPerson & { id: number; renew_date: string; promise_on: string; promise_was_down: number },
  paidOn: string,
  periodEnd: string,
  paymentId: number,
) {
  const charges = listCustomerCharges(person.id);
  const extraPlans = listCustomerExtraPlans(person.id);
  const { usedDiscounts } = invoiceFor(person, charges, { discounts: listCustomerDiscounts(person.id), extraPlans });
  const kept = isDate(person.promise_on) && paidOn <= person.promise_on;
  const lateOn = paidOn > person.renew_date && !kept ? paidOn : "";
  const next = (line: { renews_on: string; bill_cycle: string }) => renewalAfterBill(line.renews_on || person.renew_date, line.bill_cycle, person.renew_date, lateOn);
  const undo: Undo = {
    renewDate: person.renew_date,
    promiseOn: person.promise_on,
    promiseWasDown: person.promise_was_down,
    planBilled: person.plan_frequency === "once" && !person.plan_billed,
    lines: [],
    charges: charges.filter((charge) => charge.frequency === "once" && !charge.billed).map((charge) => charge.id),
    discounts: usedDiscounts,
  };
  const move = (table: Undo["lines"][number]["table"], line: { id: number; renews_on: string; bill_cycle: string }) => {
    const to = next(line);
    run(`UPDATE ${table} SET renews_on = ? WHERE id = ?`, to, line.id);
    undo.lines.push({ table, id: line.id, from: line.renews_on, to });
  };
  for (const plan of extraPlans) move("customer_extra_plans", plan);
  for (const charge of charges) if (charge.frequency !== "once" && charge.bill_cycle) move("customer_charges", charge);
  for (const id of undo.charges) run("UPDATE customer_charges SET billed = 1 WHERE id = ?", id);
  for (const id of usedDiscounts) run("UPDATE customer_discounts SET billed = 1 WHERE id = ? AND frequency = 'once'", id);
  run("UPDATE customers SET renew_date = ?, status = 'active', promise_on = '', promise_was_down = 0 WHERE id = ?", periodEnd, person.id);
  if (person.plan_frequency === "once") run("UPDATE customers SET plan_billed = 1 WHERE id = ?", person.id);
  run("UPDATE payments SET undo = ? WHERE id = ?", JSON.stringify(undo), paymentId);
}

/**
 * Takes back a payment recorded by mistake, or one that bounced. Its receipt stays, marked as cancelled.
 * A part payment stops counting toward the open bill. The payment that closed the last bill opens that bill again.
 * An older one cannot be cancelled, because later bills were built on it.
 */
export function cancelPayment(
  person: { id: number; renew_date: string },
  providerId: number,
  paymentId: number,
  reason: string,
  by: string,
): { ok: true; reopened: boolean; renewDate: string } | { ok: false; error: string } {
  const payment = one<{ id: number; amount: number; method: string; reference: string; paid_at: string; period_end: string; kind: string; undo: string }>(
    "SELECT id, amount, method, reference, paid_at, period_end, kind, undo FROM payments WHERE id = ? AND customer_id = ?",
    paymentId,
    person.id,
  );
  if (!payment) return { ok: false, error: "That payment was not found on this account." };
  const lastFull = one<{ id: number | null }>("SELECT MAX(id) AS id FROM payments WHERE customer_id = ? AND kind = 'full'", person.id)?.id ?? 0;
  const full = payment.kind === "full";
  if (payment.id < lastFull) return { ok: false, error: "This payment belongs to a bill that is closed. Cancel the newest full payment first." };
  if (full && !payment.undo) return { ok: false, error: "This payment was recorded before cancelling was available, so its bill cannot be opened again. Edit the payment, or change the renewal date with Change Plan." };
  if (full && person.renew_date !== payment.period_end) {
    return { ok: false, error: "The renewal date was changed after this payment, so its bill cannot be opened again. Edit the payment instead." };
  }
  const receipt = incomeDocument(payment.id, { role: "admin", providerId, uid: 0 });
  if (!receipt) return { ok: false, error: "That payment was not found on this account." };
  const undo = full ? (JSON.parse(payment.undo) as Undo) : null;
  const db = getDb();
  db.exec("BEGIN");
  try {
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
          "UPDATE customers SET renew_date = ?, promise_on = ?, promise_was_down = ?, cut_for = '' WHERE id = ?",
          undo.renewDate,
          promise,
          promise ? undo.promiseWasDown : 0,
          person.id,
        );
        if (undo.planBilled) run("UPDATE customers SET plan_billed = 0 WHERE id = ?", person.id);
        // A line edited since the payment keeps its new date.
        for (const line of undo.lines) run(`UPDATE ${line.table} SET renews_on = ? WHERE id = ? AND customer_id = ? AND renews_on = ?`, line.from, line.id, person.id, line.to);
        for (const id of undo.charges) run("UPDATE customer_charges SET billed = 0 WHERE id = ? AND customer_id = ?", id, person.id);
        for (const id of undo.discounts) run("UPDATE customer_discounts SET billed = 0 WHERE id = ? AND customer_id = ? AND frequency = 'once'", id, person.id);
      });
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { ok: true, reopened: full, renewDate: undo?.renewDate ?? person.renew_date };
}

export function withReceived(lines: BillLine[], received: number): BillLine[] {
  return received > 0 ? [...lines, { description: RECEIVED_EARLIER, amount: -received }] : lines;
}
