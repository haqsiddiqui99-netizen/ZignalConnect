import { invoiceFor, type BillPerson } from "@/lib/charges";
import { one } from "@/lib/db";
import { listCustomerCharges, listCustomerDiscounts, listCustomerExtraPlans } from "@/lib/queries";
import { RECEIVED_EARLIER } from "@/lib/tax";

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
  return { ...parts, due: bill.due, lines: bill.lines, partPaid: received, balance, covered: received > 0 && bill.due > 0 && balance === 0 };
}

/** What a payment of this amount does to the open bill. The lines of a closing payment add up to the bill less what came earlier. */
export function applyPayment(person: BillPerson & { id: number }, amount: number) {
  const open = openBill(person);
  if (amount < open.balance) return { kind: "partial" as const, lineItems: "", balance: open.balance - amount };
  const { lines } = invoiceFor(person, open.charges, { ...open, paid: amount + open.partPaid });
  return { kind: "full" as const, lineItems: JSON.stringify(withReceived(lines, open.partPaid)), balance: 0 };
}

export function withReceived(lines: { description: string; amount: number }[], received: number) {
  return received > 0 ? [...lines, { description: RECEIVED_EARLIER, amount: -received }] : lines;
}
