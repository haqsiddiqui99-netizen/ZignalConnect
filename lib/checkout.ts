import type { GatewayPayment } from "@/lib/pay-instrument";
import type { BillTerm, ProductPlan } from "@/lib/entitlements";

export type UpgradeOrder = {
  id: number;
  provider_id: number;
  product_plan: ProductPlan;
  subscriber_base: number;
  plan_label: string;
  plan_amount: number;
  tax: number;
  total: number;
  gst_mode: "none" | "cgst" | "igst";
  status: "pending" | "paid";
  created_at: string;
  paid_at: string;
  billing_term: BillTerm;
  promo_code?: string;
  promo_off?: number;
  gateway_order_id?: string;
  gateway_payment_id?: string;
  /** Set when this pays one open invoice, and not a plan. `invoice` is that invoice's amounts. */
  desk_payment_id?: number;
  invoice?: string;
};

export function orderPayable(order: { total: number; promo_off?: number }) {
  return Math.max(0, order.total - Math.max(0, order.promo_off ?? 0));
}

export function promoOff(amount: number, mode: "amount" | "percent", value: number) {
  if (amount <= 0 || value <= 0) return 0;
  if (mode === "percent") return Math.min(amount, Math.round((amount * value) / 100));
  return Math.min(amount, value);
}

export type CheckoutResult = { ok: false; reason: "gateway_required" } | { ok: true };

/**
 * Plan upgrades are paid through Razorpay Checkout. See lib/razorpay.ts: the order is created on the server,
 * paid in the Razorpay popup, then confirmed by settleUpgradePayment (from the browser callback and the webhook).
 */

/**
 * Charge a subscriber bill.
 * This is the only function a subscriber payment gateway should replace.
 * On a confirmed charge, the caller records the payment and the receipt.
 * Do not insert a payment or advance the renewal from the gateway itself.
 */
export function collectSubscriberPayment(
  _customerId: number,
  _payment: GatewayPayment & { amount: number },
): CheckoutResult {
  return { ok: false, reason: "gateway_required" };
}
