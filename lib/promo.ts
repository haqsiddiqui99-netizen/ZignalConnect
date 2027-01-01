import type { openBill } from "@/lib/balance";
import { invoiceFor, type BillPerson } from "@/lib/charges";
import { one } from "@/lib/db";
import { findCataloguePromo } from "@/lib/queries";

type Checked = { ok: true; id: number; name: string; off: number } | { ok: false; error: string };

/** A rejected UPI payment, or a cancelled one, gives the code back. The name also finds payments from before the id was kept. */
function promoUsed(customerId: number, promo: { id: number; name: string }) {
  return Boolean(
    one("SELECT id FROM upi_claims WHERE customer_id = ? AND status <> 'rejected' AND (promo_id = ? OR lower(promo_name) = lower(?))", customerId, promo.id, promo.name) ||
      one("SELECT id FROM payments WHERE customer_id = ? AND promo_id = ?", customerId, promo.id),
  );
}

/**
 * A code typed by a subscriber. Only a discount the ISP opened to subscribers counts, each subscriber can use it once,
 * and it takes off only what it is for: one plan, one kind of charge, or the whole bill. `open` is the open bill.
 */
export function checkPromo(person: BillPerson & { id: number }, providerId: number, code: string, open: ReturnType<typeof openBill>): Checked {
  const promo = findCataloguePromo(providerId, code);
  // The same words for a staff discount and for an unknown name, so the box does not give away what the ISP has.
  if (!promo || (promo.mode !== "amount" && promo.mode !== "percent")) return { ok: false, error: "That promo code is not on this connection." };
  const same = open.discounts.filter((discount) => discount.name.toLowerCase() === promo.name.toLowerCase());
  if (same.some((discount) => discount.frequency !== "once" || !discount.billed)) return { ok: false, error: `${promo.name} is already on your account.` };
  if (same.length > 0 || promoUsed(person.id, promo)) return { ok: false, error: `You have already used ${promo.name}. Each code works once.` };
  const discount = { name: promo.name, applies_to: promo.applies_to, mode: promo.mode, value: promo.value, frequency: "once", billed: 0 };
  const less = open.due - invoiceFor(person, open.charges, { discounts: [...open.discounts, discount], extraPlans: open.extraPlans }).due;
  // Where tax is added at the end, a fixed amount off also lowers the tax. The code still takes off what it says.
  const off = Math.min(open.balance, promo.mode === "amount" ? Math.min(less, promo.value) : less);
  if (off <= 0) return { ok: false, error: `${promo.name} is for a plan or charge that is not on this bill.` };
  return { ok: true, id: promo.id, name: promo.name, off };
}
