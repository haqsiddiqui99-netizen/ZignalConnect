import { one } from "@/lib/db";
import { addDays, formatDate, formatInr, formatStamp, todayISO } from "@/lib/format";

/**
 * Why this payment looks like one the desk already has, or null. It is only a warning: the desk can still save it.
 * `token` names what was shown. Sent back with the save, it stands for "yes, record it anyway",
 * and stops matching when the amount changes or another payment arrives, so the desk is asked again.
 */
export function doublePayment(person: { id: number; name: string; renew_date: string }, amount: number, renewalOnPage = "", today = todayISO()) {
  const same = one<{ id: number; method: string; paid_at: string; note: string }>(
    "SELECT id, method, paid_at, note FROM payments WHERE customer_id = ? AND amount = ? AND substr(paid_at, 1, 10) BETWEEN ? AND ? ORDER BY id DESC LIMIT 1",
    person.id,
    amount,
    addDays(today, -1),
    today,
  );
  const claim = one<{ id: number; amount: number; utr: string }>("SELECT id, amount, utr FROM upi_claims WHERE customer_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1", person.id);
  const moved = renewalOnPage !== "" && renewalOnPage !== person.renew_date;
  const reasons: string[] = [];
  if (same) {
    // Imported payments have no time.
    const when = same.paid_at.endsWith(" 00:00") ? formatDate(same.paid_at) : formatStamp(same.paid_at);
    reasons.push(`${person.name} already has a payment of ${formatInr(amount)} by ${same.method}, ${when}${same.note ? ` (${same.note})` : ""}.`);
  }
  if (moved) reasons.push(`The renewal date changed to ${formatDate(person.renew_date)} after this page was opened, so the bill may already be paid.`);
  if (claim) reasons.push(`A UPI payment of ${formatInr(claim.amount)} (reference ${claim.utr}) is waiting on the Overview screen. If this is the same money, confirm it there instead.`);
  if (reasons.length === 0) return null;
  return {
    token: [amount, same?.id ?? 0, claim?.id ?? 0, moved ? person.renew_date : ""].join(":"),
    text: `${reasons.join(" ")} Nothing is saved yet. Record this one only if it is a separate payment.`,
  };
}
