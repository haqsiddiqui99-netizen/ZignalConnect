import { bookAgentCommission } from "@/lib/commission";
import { reportError } from "@/lib/alerts";
import { orderPayable, type UpgradeOrder } from "@/lib/checkout";
import { getDb, many, one, run } from "@/lib/db";
import { BILL_TERMS, CATALOG, isBillTerm, isProductPlan, termQuote, type BillTerm } from "@/lib/entitlements";
import { addDays, addMonths, daysUntil, formatInr, nowStamp, todayISO } from "@/lib/format";
import { PAID_ONLINE_TOO, getPlatformProfile, getProvider, getUsage, trialStatus } from "@/lib/queries";
import { gstAdded, gstMode } from "@/lib/tax";

/**
 * What an ISP owes Zignal. Every fee is a row in desk_payments:
 * - A plan row covers one term, from covers_from up to covers_to. The next term starts on covers_to.
 * - In a month where no term starts, a row without those dates holds the extra subscribers and staff, which are charged monthly.
 * - A plan paid online is a row with its order_id. There can be any number of those. Of the others there is one a month.
 */

type Provider = NonNullable<ReturnType<typeof getProvider>>;
type Billed = { id: number; trial_ends: string; created_at: string; billing_term: string };

type FeeRow = {
  id: number;
  provider_id: number;
  period: string;
  plan_label: string;
  plan_amount: number;
  overage_amount: number;
  prior_overage: number;
  prior_period: string;
  staff_overage_amount: number;
  prior_staff_overage: number;
  taxable: number;
  tax: number;
  total: number;
  gst_mode: "none" | "cgst" | "igst";
  paid_at: string;
  unbilled_overage: number;
  unbilled_carried: number;
  unbilled_staff: number;
  covers_from: string;
  covers_to: string;
  term: string;
  order_id: number;
  voided_at: string;
};

/** An ISP can pay for its next term this many days before the paid one ends. */
export const RENEW_DAYS = 30;

const PLAN_ROW = "covers_to <> '' AND ended_on = '' AND voided_at = ''";

const termOf = (value: string): BillTerm => (isBillTerm(value) ? value : "monthly");
const termLabel = (term: BillTerm) => BILL_TERMS.find((item) => item.id === term)?.label ?? "Monthly";
const monthsOf = (term: BillTerm) => termQuote(0, term).months;

function previousPeriod(period: string) {
  return addMonths(`${period}-01`, -1).slice(0, 7);
}

/** The row for a month's invoice. Plans paid online are not part of it. */
function monthRow(providerId: number, period: string) {
  return one<FeeRow>("SELECT * FROM desk_payments WHERE provider_id = ? AND period = ? AND order_id = 0", providerId, period);
}

function lastCover(providerId: number) {
  return one<{ day: string | null }>(`SELECT MAX(covers_to) AS day FROM desk_payments WHERE provider_id = ? AND ${PLAN_ROW}`, providerId)?.day ?? "";
}

function paidTwice(id: number) {
  return Boolean(one(`SELECT d.id FROM desk_payments d WHERE d.id = ? AND ${PAID_ONLINE_TOO}`, id));
}

/** The start of the newest term that has begun, counted in whole terms from `from`. */
function currentTerm(from: string, months: number, today: string) {
  let count = 0;
  while (count < 600 && addMonths(from, months * (count + 1)) <= today) count += 1;
  return addMonths(from, months * count);
}

/** The next day a desk fee falls due, today or later. An invoice that is already late does not change it. */
export function nextDeskFeeDate(provider: Billed, today = todayISO()) {
  const months = monthsOf(termOf(provider.billing_term));
  const open = one<{ day: string | null }>(
    `SELECT MIN(covers_from) AS day FROM desk_payments d WHERE provider_id = ? AND ${PLAN_ROW} AND paid_at = '' AND covers_from >= ? AND NOT ${PAID_ONLINE_TOO}`,
    provider.id,
    today,
  )?.day;
  if (open) return open;
  const from = lastCover(provider.id) || (provider.trial_ends || provider.created_at).slice(0, 10);
  if (!from || from >= today) return from;
  let count = 1;
  while (count < 600 && addMonths(from, months * count) < today) count += 1;
  return addMonths(from, months * count);
}

/** The day the oldest unpaid plan fee was due, or empty when none is late. */
export function lateDeskFee(providerId: number, today = todayISO()) {
  return (
    one<{ day: string | null }>(
      `SELECT MIN(covers_from) AS day FROM desk_payments d WHERE provider_id = ? AND ${PLAN_ROW} AND paid_at = '' AND covers_from < ? AND NOT ${PAID_ONLINE_TOO}`,
      providerId,
      today,
    )?.day ?? ""
  );
}

/** What the desk has paid for, and whether it can pay for its plan now. */
export function deskTerm(provider: Billed, today = todayISO()) {
  const paidTo = one<{ day: string | null }>(`SELECT MAX(covers_to) AS day FROM desk_payments WHERE provider_id = ? AND ${PLAN_ROW} AND paid_at <> ''`, provider.id)?.day ?? "";
  const paidUntil = paidTo > today ? paidTo : "";
  return { paidUntil, renewable: !paidUntil || daysUntil(paidUntil) <= RENEW_DAYS };
}

function charged(gross: number, provider: Provider) {
  const seller = getPlatformProfile();
  const added = seller.gstin ? gstAdded(gross) : { taxable: gross, tax: 0, total: gross };
  return { taxable: added.taxable, tax: added.tax, total: added.total, gst_mode: seller.gstin ? gstMode(seller.state, provider.state) : ("none" as const) };
}

type Values = Record<string, string | number>;

function parties(provider: Provider): Values {
  const seller = getPlatformProfile();
  return {
    seller_name: seller.legal_name,
    seller_gstin: seller.gstin,
    seller_address: seller.address,
    seller_city: seller.city,
    seller_state: seller.state,
    seller_phone: seller.phone,
    seller_email: seller.email,
    buyer_name: provider.name,
    buyer_gstin: provider.gstin,
    buyer_address: provider.address,
    buyer_city: provider.city,
    buyer_state: provider.state,
    buyer_phone: provider.support_phone,
  };
}

function updateRow(id: number, values: Values) {
  const names = Object.keys(values);
  run(`UPDATE desk_payments SET ${names.map((name) => `${name} = ?`).join(", ")} WHERE id = ?`, ...Object.values(values), id);
}

function addRow(values: Values) {
  const names = Object.keys(values);
  return Number(run(`INSERT INTO desk_payments (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`, ...Object.values(values)).lastInsertRowid);
}

/** Takes the plan off an open invoice. What is left is for extra subscribers and staff. With nothing left, the invoice is cancelled. */
function dropPlan(row: FeeRow, provider: Provider) {
  const rest = row.overage_amount + row.prior_overage + row.staff_overage_amount + row.prior_staff_overage;
  updateRow(row.id, { ...charged(rest, provider), plan_amount: 0, covers_from: "", covers_to: "", term: row.term || "monthly", voided_at: rest === 0 ? nowStamp() : "" });
  return rest;
}

/** Writes this month's invoice, or brings the open one up to date. */
export function ensureDeskCharge(providerId: number, today = todayISO()) {
  const provider = getProvider(providerId);
  if (!provider || provider.closed_at || trialStatus(provider.trial_ends).active) return;
  const period = today.slice(0, 7);
  const existing = monthRow(providerId, period);
  if (existing?.paid_at) {
    syncDeskOverflow(providerId, today);
    return;
  }
  // Zignal decides what to do with an invoice for days that were also paid online.
  if (existing && paidTwice(existing.id)) return;

  const term = termOf(provider.billing_term);
  const months = monthsOf(term);
  let start = existing?.covers_from ?? "";
  if (!start) {
    const last = lastCover(providerId);
    const from = last || (provider.trial_ends || provider.created_at).slice(0, 10);
    const first = one<{ day: string | null }>(`SELECT MIN(covers_from) AS day FROM desk_payments WHERE provider_id = ? AND ${PLAN_ROW}`, providerId)?.day;
    // Paid before the trial ended, so nothing is charged until the first term starts.
    if (first && first > today) return;
    if (from <= today) start = currentTerm(from, months, today);
    // The term that starts later this month brings the extra subscribers and staff with it.
    else if (from.slice(0, 7) === period) return;
  }

  const usage = getUsage(providerId, today);
  const plan = isProductPlan(provider.product_plan) ? provider.product_plan : "pro";
  const before = monthRow(providerId, previousPeriod(period));
  const brought = before?.paid_at && !before.unbilled_carried && (before.unbilled_overage > 0 || before.unbilled_staff > 0) ? before : null;
  const priorOverage = existing?.prior_overage || brought?.unbilled_overage || 0;
  const priorStaff = existing?.prior_staff_overage || brought?.unbilled_staff || 0;
  const planAmount = start ? termQuote(CATALOG[plan].price, term).due : 0;
  const gross = planAmount + usage.overageDue + priorOverage + usage.staffOverageDue + priorStaff;
  if (!existing && gross === 0) return;
  const values: Values = {
    plan_label: `${CATALOG[plan].label} · ${termLabel(term)}`,
    plan_amount: planAmount,
    overage_amount: usage.overageDue,
    prior_overage: priorOverage,
    prior_period: existing?.prior_period || brought?.period || "",
    staff_overage_amount: usage.staffOverageDue,
    prior_staff_overage: priorStaff,
    ...charged(gross, provider),
    ...parties(provider),
    covers_from: start,
    covers_to: start ? addMonths(start, months) : "",
    term,
    voided_at: gross === 0 ? existing?.voided_at || nowStamp() : "",
  };
  if (existing) updateRow(existing.id, values);
  else addRow({ provider_id: providerId, period, ...values, issued_at: nowStamp() });
  if (brought) run("UPDATE desk_payments SET unbilled_carried = 1 WHERE id = ?", brought.id);
}

export function ensureDeskCharges(providerId?: number) {
  const providers = providerId ? [{ id: providerId }] : many<{ id: number }>("SELECT id FROM providers");
  for (const provider of providers) ensureDeskCharge(provider.id);
}

/** Extra subscribers and staff added after this month's invoice was paid wait for the next one. An open invoice is brought up to date. */
export function syncDeskOverflow(providerId: number, today = todayISO()) {
  const provider = getProvider(providerId);
  if (!provider || trialStatus(provider.trial_ends).active) return;
  const row = monthRow(providerId, today.slice(0, 7));
  if (!row) return;
  if (!row.paid_at) {
    ensureDeskCharge(providerId, today);
    return;
  }
  if (row.unbilled_carried) return;
  const usage = getUsage(providerId, today);
  const unbilled = Math.max(0, usage.overageDue - row.overage_amount);
  const unbilledStaff = Math.max(0, usage.staffOverageDue - row.staff_overage_amount);
  if (unbilled === row.unbilled_overage && unbilledStaff === row.unbilled_staff) return;
  run("UPDATE desk_payments SET unbilled_overage = ?, unbilled_staff = ? WHERE id = ?", unbilled, unbilledStaff, row.id);
}

export function carriedOverflow(providerId: number) {
  const row = monthRow(providerId, todayISO().slice(0, 7));
  return row?.paid_at && !row.unbilled_carried ? row.unbilled_overage : 0;
}

export function carriedStaffOverflow(providerId: number) {
  const row = monthRow(providerId, todayISO().slice(0, 7));
  return row?.paid_at && !row.unbilled_carried ? row.unbilled_staff : 0;
}

/** After a plan fee is paid: the trial and any promise are over, and the sales agent has earned the commission. */
function planPaid(row: FeeRow) {
  run("UPDATE providers SET promise_on = '' WHERE id = ?", row.provider_id);
  if (!row.covers_to) return;
  run("UPDATE providers SET trial_ends = '' WHERE id = ?", row.provider_id);
  const provider = getProvider(row.provider_id);
  if (!provider) return;
  bookAgentCommission({
    providerId: provider.id,
    deskPaymentId: row.id,
    period: row.covers_from.slice(0, 7),
    plan: provider.product_plan,
    // Invoices from before terms were kept follow the desk's own term.
    term: termOf(row.term || provider.billing_term),
    agentName: provider.agent_name || "",
    agentRate: Number(provider.agent_rate) || 0,
  });
}

/** Marks an open invoice as paid. Returns false when it is not open any more. */
export function payDeskInvoice(id: number, method: string, reference: string) {
  const changed = run(
    "UPDATE desk_payments SET method = ?, reference = ?, paid_at = ?, reported_at = '', report_note = '' WHERE id = ? AND paid_at = '' AND voided_at = ''",
    method,
    reference,
    nowStamp(),
    id,
  );
  if (Number(changed.changes) === 0) return false;
  planPaid(one<FeeRow>("SELECT * FROM desk_payments WHERE id = ?", id)!);
  return true;
}

/** Takes the plan fee off an invoice for days that were also paid online. */
export function dropDoubleFee(id: number) {
  const row = one<FeeRow>("SELECT * FROM desk_payments WHERE id = ?", id);
  const provider = row ? getProvider(row.provider_id) : undefined;
  if (!row || !provider || !paidTwice(id)) return null;
  return { left: dropPlan(row, provider), providerId: provider.id };
}

const FROZEN = ["plan_amount", "overage_amount", "prior_overage", "staff_overage_amount", "prior_staff_overage", "taxable", "tax", "total", "gst_mode"] as const;

/** Starts an online payment for one open invoice. The order keeps the invoice's amounts, in case it grows while the ISP pays. */
export function openInvoiceOrder(id: number, providerId: number) {
  const row = one<FeeRow>("SELECT * FROM desk_payments WHERE id = ? AND provider_id = ? AND paid_at = '' AND voided_at = ''", id, providerId);
  const provider = getProvider(providerId);
  if (!row || !provider || paidTwice(id)) return 0;
  const frozen = Object.fromEntries(FROZEN.map((name) => [name, row[name]]));
  const inserted = run(
    `INSERT INTO upgrade_orders (
      provider_id, product_plan, subscriber_base, plan_label, plan_amount, tax, total, gst_mode, status, created_at, billing_term, desk_payment_id, invoice
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
    providerId,
    isProductPlan(provider.product_plan) ? provider.product_plan : "pro",
    provider.subscriber_base,
    `Invoice DR-${String(id).padStart(5, "0")}`,
    row.taxable,
    row.tax,
    row.total,
    row.gst_mode,
    nowStamp(),
    termOf(provider.billing_term),
    id,
    JSON.stringify(frozen),
  );
  return Number(inserted.lastInsertRowid);
}

/** Why an order can no longer be paid, or empty. Asked just before Razorpay opens. */
export function orderProblem(order: UpgradeOrder) {
  if (!order.desk_payment_id) return "";
  const row = one<FeeRow>("SELECT * FROM desk_payments WHERE id = ?", order.desk_payment_id);
  if (!row || row.paid_at || row.voided_at) return "This invoice is already closed. Nothing was charged.";
  if (row.total !== order.total) return "This invoice has changed. Go back to Revenue and press Pay online again.";
  return "";
}

function payInvoiceOrder(order: UpgradeOrder, reference: string) {
  const id = order.desk_payment_id ?? 0;
  const open = one<{ id: number }>("SELECT id FROM desk_payments WHERE id = ? AND paid_at = '' AND voided_at = ''", id);
  if (!open) {
    void reportError("desk payment", new Error(`Order ${order.id} was paid online, but invoice ${id} was already closed. The ISP may be owed ${formatInr(orderPayable(order))}.`));
    return;
  }
  updateRow(id, JSON.parse(order.invoice || "{}") as Values);
  payDeskInvoice(id, "Razorpay", reference);
}

const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/**
 * Records a plan paid online, for the term it pays for.
 * - The invoice that is open for the plan becomes this payment, so the term keeps its start.
 * - The same plan paid early starts when the paid term ends. During a trial it starts when the trial ends.
 * - A different plan starts today. What is left of the paid term is worth extra days on the new one.
 */
function payPlanOrder(order: UpgradeOrder, reference: string, today: string) {
  ensureDeskCharge(order.provider_id, today);
  const provider = getProvider(order.provider_id);
  if (!provider) return;
  const months = monthsOf(termOf(order.billing_term));
  const trial = trialStatus(provider.trial_ends);
  const paid = many<FeeRow>(`SELECT * FROM desk_payments WHERE provider_id = ? AND ${PLAN_ROW} AND paid_at <> '' AND covers_to > ? ORDER BY covers_to`, provider.id, today);
  const open = paid.length
    ? undefined
    : one<FeeRow>(
        `SELECT d.* FROM desk_payments d WHERE provider_id = ? AND ${PLAN_ROW} AND paid_at = '' AND covers_to > ? ORDER BY covers_from DESC, id DESC LIMIT 1`,
        provider.id,
        today,
      );
  let start = today;
  let extra = 0;
  if (open) start = open.covers_from;
  else if (paid.length > 0 && provider.product_plan === order.product_plan) start = paid[paid.length - 1].covers_to;
  else if (paid.length > 0) {
    let left = 0;
    for (const row of paid) {
      const from = row.covers_from > today ? row.covers_from : today;
      left += (row.plan_amount * days(from, row.covers_to)) / Math.max(1, days(row.covers_from, row.covers_to));
      run("UPDATE desk_payments SET ended_on = ? WHERE id = ?", from, row.id);
    }
    if (order.plan_amount > 0) extra = Math.floor((left / order.plan_amount) * days(today, addMonths(today, months)));
  } else if (trial.active) start = trial.ends.slice(0, 10);

  const off = Math.max(0, order.promo_off ?? 0);
  const net = Math.max(0, order.plan_amount - off);
  const values: Values = {
    period: start.slice(0, 7),
    plan_label: `${order.plan_label}${off > 0 ? `, less ${formatInr(off)} with promo ${order.promo_code}` : ""}`,
    plan_amount: net,
    overage_amount: 0,
    taxable: net,
    tax: order.tax,
    total: orderPayable(order),
    gst_mode: order.gst_mode,
    ...parties(provider),
    covers_from: start,
    covers_to: addDays(addMonths(start, months), extra),
    term: termOf(order.billing_term),
    order_id: order.id,
    method: orderPayable(order) > 0 ? "Razorpay" : "Promo",
    reference,
    paid_at: nowStamp(),
    reported_at: "",
    report_note: "",
  };
  let id = open?.id ?? 0;
  const extras = open ? open.overage_amount + open.prior_overage + open.staff_overage_amount + open.prior_staff_overage : 0;
  if (open && extras === 0) updateRow(open.id, values);
  else {
    // The extra subscribers and staff on the open invoice are still owed.
    if (open) dropPlan(open, provider);
    id = addRow({ provider_id: provider.id, ...values, issued_at: nowStamp() });
  }
  run(
    "UPDATE providers SET product_plan = ?, subscriber_base = ?, billing_term = ? WHERE id = ?",
    order.product_plan,
    order.subscriber_base,
    order.billing_term || "monthly",
    provider.id,
  );
  planPaid(one<FeeRow>("SELECT * FROM desk_payments WHERE id = ?", id)!);
}

/** Settles an online payment: the plan or the invoice it was for is paid, with its receipt. Safe to call more than once. */
export function markUpgradePaid(orderId: number, reference = "", today = todayISO()) {
  const order = one<UpgradeOrder>("SELECT * FROM upgrade_orders WHERE id = ?", orderId);
  if (!order || order.status === "paid") return order ?? null;
  const db = getDb();
  db.exec("BEGIN");
  try {
    run("UPDATE upgrade_orders SET status = 'paid', paid_at = ? WHERE id = ?", nowStamp(), orderId);
    if (order.desk_payment_id) payInvoiceOrder(order, reference);
    else payPlanOrder(order, reference, today);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return one<UpgradeOrder>("SELECT * FROM upgrade_orders WHERE id = ?", orderId) ?? null;
}
