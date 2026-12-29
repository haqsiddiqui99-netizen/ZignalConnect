import { renewalAfterBill } from "@/lib/bill-cycle";
import { invoiceFor, type BillPerson } from "@/lib/charges";
import { one, run } from "@/lib/db";
import { isDate } from "@/lib/format";
import { listCustomerCharges, listCustomerDiscounts, listCustomerExtraPlans } from "@/lib/queries";
import { RECEIVED_EARLIER, type BillLine } from "@/lib/tax";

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
  if (amount < open.balance) return { kind: "partial" as const, lineItems: "", balance: open.balance - amount };
  const { lines } = invoiceFor(person, open.charges, { ...open, paid: amount + open.partPaid });
  return { kind: "full" as const, lineItems: JSON.stringify(withReceived(lines, open.partPaid)), balance: 0 };
}

/**
 * Marks everything on a fully paid bill as billed and moves each renewal on by its own period.
 * `person` is the subscriber as they were billed. Call it inside the transaction that records the payment.
 */
export function closeBill(person: BillPerson & { id: number; renew_date: string; promise_on: string }, paidOn: string, periodEnd: string) {
  const charges = listCustomerCharges(person.id);
  const extraPlans = listCustomerExtraPlans(person.id);
  const { usedDiscounts } = invoiceFor(person, charges, { discounts: listCustomerDiscounts(person.id), extraPlans });
  const kept = isDate(person.promise_on) && paidOn <= person.promise_on;
  const lateOn = paidOn > person.renew_date && !kept ? paidOn : "";
  const next = (line: { renews_on: string; bill_cycle: string }) => renewalAfterBill(line.renews_on || person.renew_date, line.bill_cycle, person.renew_date, lateOn);
  for (const plan of extraPlans) run("UPDATE customer_extra_plans SET renews_on = ? WHERE id = ?", next(plan), plan.id);
  for (const charge of charges) {
    if (charge.frequency === "once") run("UPDATE customer_charges SET billed = 1 WHERE id = ?", charge.id);
    else if (charge.bill_cycle) run("UPDATE customer_charges SET renews_on = ? WHERE id = ?", next(charge), charge.id);
  }
  for (const id of usedDiscounts) run("UPDATE customer_discounts SET billed = 1 WHERE id = ? AND frequency = 'once'", id);
  run("UPDATE customers SET renew_date = ?, status = 'active', promise_on = '', promise_was_down = 0 WHERE id = ?", periodEnd, person.id);
  if (person.plan_frequency === "once") run("UPDATE customers SET plan_billed = 1 WHERE id = ?", person.id);
}

export function withReceived(lines: BillLine[], received: number): BillLine[] {
  return received > 0 ? [...lines, { description: RECEIVED_EARLIER, amount: -received }] : lines;
}
