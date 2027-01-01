import { closeDue } from "@/lib/advance";
import { applyPayment, closeBill, keepPeriod, openBill, payWith } from "@/lib/balance";
import { trackBilling } from "@/lib/billing-history";
import { getDb, run } from "@/lib/db";
import { formatInr, nowStamp, todayISO } from "@/lib/format";
import { renewalAfterPayment } from "@/lib/off-days";
import { owedBy } from "@/lib/owed";
import { getSubscriber, type UpiClaim } from "@/lib/queries";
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

/**
 * `gap` is what stays due after this payment, over all the bills that are due. Below zero, the subscriber paid that much too much.
 * `billGap` is the same for the open bill alone, and says whether this payment closes it.
 */
export function claimCheck(person: Person, claim: UpiClaim) {
  const { open: bill, due, received, bills } = owedBy(person);
  const promo = promoValue(claim);
  return { bill, promo, owed: Math.max(0, due - received), renewed: person.renew_date !== claim.renew_date, bills: bills.length, gap: due - promo - received - claim.amount, billGap: bill.due - promo - received - claim.amount };
}

/** Records the payment and closes the claim together. When something is still due, it is a part payment and the bill stays open. */
export function settleClaim(person: Person, claim: UpiClaim, by: string) {
  const db = getDb();
  let done: ReturnType<typeof applyClaim>;
  db.exec("BEGIN");
  try {
    const { paymentId, kind } = applyClaim(person, claim, by);
    db.exec("COMMIT");
    done = { paymentId, kind };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  closeDue(person.id, claim.provider_id, `Closed by ${by}`);
  const now = getSubscriber(person.id, claim.provider_id);
  // Once this closed what was due, the next bill is not owed yet.
  const settled = !now || (done.kind === "full" && (now.left_on !== "" || now.renew_date > todayISO()));
  return { ...done, left: settled ? 0 : owedBy(now).balance };
}

/** The same, for a caller that already opened a transaction. `paidOn` is the day from a bank list, when there is one. */
export function applyClaim(person: Person, claim: UpiClaim, by: string, paidOn = "") {
  const { bill, promo, gap, billGap } = claimCheck(person, claim);
  let kind: "full" | "partial" = "full";
  let lineItems: string;
  let advance = 0;
  if (billGap > 0) {
    // The promo was promised for this bill, so it goes on the bill and lowers what is left to pay.
    if (promo > 0) trackBilling(person.id, by, () => addPromo(person, claim.promo_name, promo, bill.due));
    ({ kind, lineItems } = applyPayment(person, claim.amount));
  } else {
    const lines: BillLine[] = [...bill.lines];
    if (promo > 0) lines.push({ description: promoLine(claim.promo_name), amount: -promo });
    ({ lineItems, advance } = payWith(lines, bill.due - promo, bill.partPaid, claim.amount));
  }
  const full = kind === "full";
  const periodEnd = full ? renewalAfterPayment(person) : person.renew_date;
  const periodStart = full ? person.renew_date : paidOn || todayISO();
  const note = [
    `UPI reference ${claim.utr}, confirmed by ${by}`,
    claim.promo_name ? `Promo ${claim.promo_name}` : "",
    gap < 0 ? `${formatInr(-gap)} more than the bill, kept for later bills` : "",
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
    paidOn ? `${paidOn} 00:00` : nowStamp(),
    periodStart,
    periodEnd,
    note,
    kind,
    lineItems,
  );
  const paymentId = Number(saved.lastInsertRowid);
  if (full) closeBill(person, todayISO(), periodEnd, paymentId, advance);
  else keepPeriod(paymentId, person);
  run("UPDATE upi_claims SET status = 'confirmed', decided_at = ?, decided_by = ?, payment_id = ? WHERE id = ?", nowStamp(), by, paymentId, claim.id);
  return { paymentId, kind };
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
