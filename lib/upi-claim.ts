import { applyPayment, closeBill, openBill, withReceived } from "@/lib/balance";
import { trackBilling } from "@/lib/billing-history";
import { getDb, run } from "@/lib/db";
import { formatInr, nowStamp, todayISO } from "@/lib/format";
import { renewalAfterPayment } from "@/lib/promise-pay";
import type { getSubscriber, UpiClaim } from "@/lib/queries";
import type { BillLine } from "@/lib/tax";

/**
 * A subscriber pays by UPI, sends the reference, and the desk confirms it later. The bill can change in between,
 * so the money is always compared with the bill as it stands when the desk confirms.
 */

type Person = NonNullable<ReturnType<typeof getSubscriber>>;

const promoLine = (name: string) => `${name} promo`;

/** What the promo took off when the subscriber paid. The desk still honours it, whatever happened to the promo since. */
function promoValue(claim: UpiClaim) {
  if (!claim.promo_name || !claim.line_items) return 0;
  const lines = JSON.parse(claim.line_items) as BillLine[];
  return -(lines.find((line) => line.description === promoLine(claim.promo_name) && line.amount < 0)?.amount ?? 0);
}

/** `gap` is what stays due after this payment. Below zero, the subscriber paid that much too much. */
export function claimCheck(person: Person, claim: UpiClaim) {
  const bill = openBill(person);
  const promo = promoValue(claim);
  return { bill, promo, renewed: person.renew_date !== claim.renew_date, gap: bill.due - promo - bill.partPaid - claim.amount };
}

/** Records the payment and closes the claim together. When something is still due, it is a part payment and the bill stays open. */
export function settleClaim(person: Person, claim: UpiClaim, by: string) {
  const { bill, promo, gap } = claimCheck(person, claim);
  const today = todayISO();
  const db = getDb();
  let paymentId = 0;
  let kind: "full" | "partial" = "full";
  db.exec("BEGIN");
  try {
    let lineItems: string;
    if (gap > 0) {
      // The promo was promised for this bill, so it goes on the bill and lowers what is left to pay.
      if (promo > 0) trackBilling(person.id, by, () => addPromo(person, claim.promo_name, promo, bill.due));
      ({ kind, lineItems } = applyPayment(person, claim.amount));
    } else {
      const lines: BillLine[] = [...bill.lines];
      if (promo > 0) lines.push({ description: promoLine(claim.promo_name), amount: -promo });
      if (gap < 0) lines.push({ description: "Additional amount", amount: -gap });
      lineItems = JSON.stringify(withReceived(lines, bill.partPaid));
    }
    const full = kind === "full";
    const periodEnd = full ? renewalAfterPayment(person.renew_date, person.promise_on, today, person.bill_cycle) : person.renew_date;
    const periodStart = full && person.renew_date > today ? person.renew_date : today;
    const note = [
      `UPI reference ${claim.utr}, confirmed by ${by}`,
      claim.promo_name ? `Promo ${claim.promo_name}` : "",
      gap < 0 ? `${formatInr(-gap)} more than the bill` : "",
    ]
      .filter(Boolean)
      .join(". ");
    const saved = run(
      `INSERT INTO payments
        (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items)
       VALUES (?, ?, 'UPI', ?, ?, ?, ?, ?, ?, ?)`,
      person.id,
      claim.amount,
      claim.utr,
      nowStamp(),
      periodStart,
      periodEnd,
      note,
      kind,
      lineItems,
    );
    paymentId = Number(saved.lastInsertRowid);
    if (full) closeBill(person, today, periodEnd, paymentId);
    run("UPDATE upi_claims SET status = 'confirmed', decided_at = ?, decided_by = ?, payment_id = ? WHERE id = ?", nowStamp(), by, paymentId, claim.id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { paymentId, kind, left: kind === "full" ? 0 : openBill(person).balance };
}

function addPromo(person: Person, name: string, off: number, due: number) {
  const saved = run(
    "INSERT INTO customer_discounts (customer_id, name, applies_to, mode, frequency, value) VALUES (?, ?, 'invoice', 'amount', 'once', ?)",
    person.id,
    name,
    off,
  );
  // On a bill with tax added at the end, a discount also lowers the tax. Take that out, so the bill drops by the promo and no more.
  const dropped = due - openBill(person).due;
  if (dropped > off) run("UPDATE customer_discounts SET value = ? WHERE id = ?", Math.max(1, Math.round((off * off) / dropped)), Number(saved.lastInsertRowid));
}
