import { settleDueDesks } from "@/lib/desk-close";
import { many, one, run } from "@/lib/db";
import { expectedRevenue } from "@/lib/expected-revenue";
import { open } from "@/lib/secret-box";
import type { SupportFollowup, SupportRequest } from "@/lib/support";
import { CATALOG, OVERAGE_RATE, STAFF_OVERAGE_RATE, customerLimit, isBillTerm, isProductPlan, overflowLimit, staffLimit, termQuote, type ProductPlan } from "@/lib/entitlements";
import { isLineStatus, lineStatusLabel, type LineStatus } from "@/lib/line-status";
import { nextFreeUserId, normalizeUserId, userIdBase } from "@/lib/user-id";
import type { BillCycle } from "@/lib/bill-cycle";
import { addDays, addMonths, daysUntil, formatDate, monthBounds, monthLabel, todayISO } from "@/lib/format";

export type Plan = {
  id: number;
  name: string;
  speed_mbps: number;
  price: number;
  data_cap: string;
  description: string;
  code: string;
  subscribers: number;
};

export type Subscriber = {
  id: number;
  user_id: number;
  name: string;
  email: string;
  mobile: string;
  address: string;
  city: string;
  pincode: string;
  state: string;
  country: string;
  area: string;
  status: LineStatus;
  plan_id: number;
  plan_label: string;
  plan_name: string;
  speed_mbps: number;
  price: number;
  data_cap: string;
  plan_description: string;
  renew_date: string;
  installation_date: string;
  notes: string;
  /** How often the main plan is billed. The renewal date moves by this. */
  bill_cycle: BillCycle;
  plan_amount: number;
  plan_cycle: string;
  reminders: number;
  plan_frequency: "once" | "recurring";
  plan_tax_included: number;
  plan_tax_percent: number;
  plan_billed: number;
  invoice_tax_included: number;
  invoice_tax_percent: number;
  password_via: "email" | "whatsapp" | "sms";
  line_name: string;
  account_category: string;
  disconnect_unpaid: number;
  promise_on: string;
  promise_was_down: number;
  cut_for: string;
  cut_error: string;
  cut_error_for: string;
  line_error: string;
  /** The day the line went off, or empty while it is on. See lib/off-days.ts. */
  off_since: string;
  off_days: number;
  /** The real day of the month a bill is due. Later than the day in `renew_date` when that month is too short. */
  bill_day: number;
  /** See `BillPerson` for these two. */
  bill_from: string;
  plan_parts: string;
  /** The day they closed the connection, or empty. See lib/leaving.ts for these four. */
  left_on: string;
  left_used: string;
  left_paid: number;
  left_was: string;
  isp_gstin: string;
  offers_opt_out: number;
  user_code: string;
};

export const ACCOUNT_CATEGORIES = [
  "Residential",
  "Corporate",
  "Hospital",
  "Bank",
  "Post Office",
  "School/College",
  "Government",
  "Others",
] as const;

export function isAccountCategory(value: string): value is (typeof ACCOUNT_CATEGORIES)[number] {
  return (ACCOUNT_CATEGORIES as readonly string[]).includes(value);
}

export function accountCategoryFromImport(value: string): (typeof ACCOUNT_CATEGORIES)[number] | "invalid" {
  const text = value.trim().toLowerCase();
  if (!text) return "Residential";
  return ACCOUNT_CATEGORIES.find((item) => item.toLowerCase() === text) ?? "invalid";
}

const CREDIT_LABELS = [
  "",
  "1 — Always overdue",
  "2 — Often pays late",
  "3 — Sometimes a few days late",
  "4 — Always pays on the due date",
  "5 — Always pays on time",
];

export function subscriberCredit(subscriber?: { id: number; installation_date: string; renew_date: string }) {
  if (!subscriber?.installation_date) return { value: "", placeholder: "Not rated yet" };
  const today = todayISO();
  const unlock = addMonths(subscriber.installation_date, 1);
  if (today < unlock) return { value: "", placeholder: `Not rated until ${formatDate(unlock)}` };
  const payments = many<{ paid_at: string; period_start: string }>(
    "SELECT paid_at, period_start FROM payments WHERE customer_id = ? AND kind = 'full' AND method <> 'Advance' AND period_start <> '' ORDER BY paid_at DESC LIMIT 6",
    subscriber.id,
  );
  const late = payments.map((payment) => daysUntil(payment.paid_at.slice(0, 10)) - daysUntil(payment.period_start.slice(0, 10)));
  if (subscriber.renew_date && subscriber.renew_date < today) late.push(-daysUntil(subscriber.renew_date));
  if (late.length === 0) return { value: "", placeholder: "Not rated until the first payment" };
  const worst = Math.max(...late);
  const score = worst > 30 ? 1 : worst > 7 ? 2 : worst > 0 ? 3 : worst === 0 ? 4 : 5;
  return { value: CREDIT_LABELS[score], placeholder: "" };
}

export type Payment = {
  id: number;
  customer_id: number;
  customer_name: string;
  amount: number;
  method: string;
  reference: string;
  paid_at: string;
  period_start: string;
  /** The next due date after this payment. */
  period_end: string;
  /** The days the bill was for. Empty on payments from before they were kept. */
  billed_from: string;
  billed_to: string;
  note: string;
  kind: "full" | "partial";
  line_items?: string;
  /** Money above the bill, kept for later bills. */
  advance: number;
  receipt_no: string;
  /** The payments whose money closed this bill, when nothing new came in. */
  paid_from: string | null;
  seller_gstin: string | null;
};

export type CancelledPayment = Pick<Payment, "id" | "amount" | "method" | "reference" | "paid_at"> & { reason: string; cancelled_at: string; cancelled_by: string };

export function listCancelledPayments(customerId: number) {
  return many<CancelledPayment>(
    "SELECT id, amount, method, reference, paid_at, reason, cancelled_at, cancelled_by FROM cancelled_payments WHERE customer_id = ? ORDER BY id DESC",
    customerId,
  );
}

export type Reminder = {
  id: number;
  customer_id: number;
  title: string;
  body: string;
  created_at: string;
  channel: string;
  stage: string;
  cycle_date: string;
  /** Empty unless the app itself sent it on WhatsApp: sending, sent, delivered, read, or failed. */
  wa_status: string;
  wa_error: string;
};

export type Complaint = {
  id: number;
  customer_id: number;
  customer_name: string;
  category: string;
  details: string;
  status: "open" | "in_progress" | "closed" | "cancelled" | "duplicate";
  provider_note: string;
  created_at: string;
  updated_at: string;
  assignee_id: number | null;
  assignee_name: string;
  resolved_at: string;
  sla_hours: number;
};

export type StaffMember = {
  id: number;
  name: string;
  email: string;
  mobile: string;
  is_owner: number;
};

export type ProviderRecord = {
  /** The most subscribers the desk had in `peak_month`, noted when somebody left or was written off. */
  peak_month: string;
  peak_customers: number;
  id: number;
  name: string;
  product_plan: ProductPlan;
  support_phone: string;
  otp_via: string;
  logo_letter: string;
  created_at: string;
  subscriber_base: number;
  trial_ends: string;
  gstin: string;
  address: string;
  city: string;
  state: string;
  country: string;
  pincode: string;
  pay_method: string;
  pay_via: string;
  pay_holder: string;
  pay_detail: string;
  pay_expiry: string;
  reminder_soon_title: string;
  reminder_soon_body: string;
  reminder_due_title: string;
  reminder_due_body: string;
  whatsapp_auto: number;
  billing_term: string;
  line_kind: string;
  line_host: string;
  line_port: number;
  line_user: string;
  line_secret: string;
  line_db: string;
  line_coa: string;
  line_tls: number;
  line_cert: string;
  /** For RADIUS: the router that ends sessions which are already online. Always encrypted. */
  line_drop_host: string;
  line_drop_port: number;
  line_drop_user: string;
  line_drop_secret: string;
  line_drop_cert: string;
  quit_on: string;
  quit_reason: string;
  closed_at: string;
  promise_on: string;
  collect_upi: string;
  collect_payee: string;
  bank_holder: string;
  bank_account: string;
  bank_ifsc: string;
  bank_pan: string;
  bank_status: string;
  bank_changed_at: string;
  agent_name: string;
  agent_rate: number;
};

/** Subscribers of today, as `c`: not somebody who left, and not one the ISP has given up on. Only these count toward the plan and as overdue. */
export const CURRENT = "c.left_on = '' AND c.status <> 'write_off'";

export const subscriberSelect = `
  SELECT
    c.id, c.user_id, u.name, u.email, c.mobile, c.address, c.city, c.pincode, c.state, c.country, c.area, c.status,
    c.plan_id, c.plan_label, CASE WHEN c.plan_label <> '' THEN c.plan_label ELSE p.name END AS plan_name, p.speed_mbps, p.price, p.data_cap,
    p.description AS plan_description, c.renew_date, c.installation_date, c.notes,
    CASE WHEN c.plan_cycle <> '' THEN c.plan_cycle ELSE c.bill_cycle END AS bill_cycle, c.plan_amount, c.plan_cycle, c.reminders, c.plan_frequency, c.plan_tax_included, c.plan_tax_percent,
    c.plan_billed, c.invoice_tax_included, c.invoice_tax_percent, c.password_via, c.line_name,
    c.account_category, c.disconnect_unpaid, c.promise_on, c.promise_was_down, c.cut_for, c.cut_error, c.cut_error_for, c.line_error, c.off_since, c.off_days, c.bill_day, c.bill_from, c.plan_parts, c.left_on, c.left_used, c.left_paid, c.left_was, c.offers_opt_out, c.user_code,
    (SELECT gstin FROM providers WHERE id = u.provider_id) AS isp_gstin
  FROM customers c
  JOIN users u ON u.id = c.user_id
  JOIN plans p ON p.id = c.plan_id
`;

export type CustomerCharge = {
  id: number;
  customer_id: number;
  kind: string;
  label: string;
  frequency: "once" | "recurring";
  bill_cycle: string;
  amount: number;
  billed: number;
  tax_included: number;
  tax_percent: number;
  activated_on: string;
  /** The next renewal of a charge with its own cycle. Empty for a one-time charge, or one on every bill. */
  renews_on: string;
  bill_day: number;
  /** As on a subscriber, for this charge alone. */
  bill_from: string;
  plan_parts: string;
};

export function listCustomerCharges(customerId: number) {
  return many<CustomerCharge>(
    "SELECT id, customer_id, kind, label, frequency, bill_cycle, amount, billed, tax_included, tax_percent, activated_on, renews_on, bill_day, bill_from, plan_parts FROM customer_charges WHERE customer_id = ? ORDER BY id",
    customerId,
  );
}

export type CustomerDiscount = {
  id: number;
  customer_id: number;
  name: string;
  applies_to: string;
  mode: "amount" | "percent";
  frequency: "once" | "recurring";
  billed: number;
  value: number;
};

export function listCustomerDiscounts(customerId: number) {
  return many<CustomerDiscount>(
    "SELECT id, customer_id, name, applies_to, mode, frequency, billed, value FROM customer_discounts WHERE customer_id = ? ORDER BY id",
    customerId,
  );
}

export type CustomerExtraPlan = {
  id: number;
  customer_id: number;
  plan_id: number;
  label: string;
  plan_name: string;
  price: number;
  bill_cycle: string;
  amount: number;
  tax_included: number;
  tax_percent: number;
  activated_on: string;
  renews_on: string;
  bill_day: number;
  bill_from: string;
  plan_parts: string;
};

export function listCustomerExtraPlans(customerId: number) {
  return many<CustomerExtraPlan>(
    `SELECT e.id, e.customer_id, e.plan_id, e.label, CASE WHEN e.label <> '' THEN e.label ELSE p.name END AS plan_name, p.price, e.bill_cycle, e.amount, e.tax_included, e.tax_percent, e.activated_on, e.renews_on, e.bill_day, e.bill_from, e.plan_parts
     FROM customer_extra_plans e
     JOIN plans p ON p.id = e.plan_id
     WHERE e.customer_id = ?
     ORDER BY e.id`,
    customerId,
  );
}

export function getProvider(providerId: number) {
  const provider = one<ProviderRecord>("SELECT * FROM providers WHERE id = ?", providerId);
  if (!provider) return provider;
  // Bank, PAN, and network secrets are stored sealed. Every reader gets them opened from here.
  return {
    ...provider,
    bank_account: open(provider.bank_account),
    bank_pan: open(provider.bank_pan),
    line_secret: open(provider.line_secret),
    line_coa: open(provider.line_coa),
    line_drop_secret: open(provider.line_drop_secret),
  };
}

export type AgentCommissionRow = {
  id: number;
  provider_id: number;
  provider_name: string;
  agent_name: string;
  product_plan: string;
  billing_term: string;
  plan_fee: number;
  commission: number;
  cycle_key: string;
  created_at: string;
  paid_at: string;
};

export function listAgentCommissions(providerId?: number) {
  return many<AgentCommissionRow>(
    `SELECT c.id, c.provider_id, p.name AS provider_name, c.agent_name, c.product_plan, c.billing_term,
            c.plan_fee, c.commission, c.cycle_key, c.created_at, c.paid_at
     FROM agent_commissions c
     JOIN providers p ON p.id = c.provider_id
     ${providerId ? "WHERE c.provider_id = ?" : ""}
     ORDER BY c.paid_at = '' DESC, c.created_at DESC, c.id DESC`,
    ...(providerId ? [providerId] : []),
  );
}

export function providerDeskFacts(providerId: number) {
  const owner = one<{ name: string; email: string; mobile: string }>(
    "SELECT name, email, mobile FROM users WHERE provider_id = ? AND is_owner = 1 ORDER BY id LIMIT 1",
    providerId,
  );
  const lastLogin =
    one<{ last_login: string }>(
      "SELECT MAX(last_login) AS last_login FROM users WHERE provider_id = ? AND role = 'admin' AND last_login != ''",
      providerId,
    )?.last_login ?? "";
  const overdue =
    one<{ n: number }>(
      `SELECT COUNT(*) AS n
       FROM customers c
       JOIN users u ON u.id = c.user_id
       WHERE u.provider_id = ? AND c.renew_date < ? AND ${CURRENT}`,
      providerId,
      todayISO(),
    )?.n ?? 0;
  return {
    ownerName: owner?.name ?? "",
    ownerEmail: owner?.email ?? "",
    ownerMobile: owner?.mobile ?? "",
    lastLogin,
    overdue,
  };
}

export function trialStatus(trialEnds: string) {
  if (!trialEnds) return { active: false, ended: false, ends: "", daysLeft: 0 };
  const daysLeft = daysUntil(trialEnds);
  if (daysLeft < 0) return { active: false, ended: true, ends: trialEnds, daysLeft: 0 };
  return { active: true, ended: false, ends: trialEnds, daysLeft };
}

/** `customers` is how many there are now. The fee is for `feeCustomers`, the most there were this month. */
export function getUsage(providerId: number, today = todayISO()) {
  const provider = getProvider(providerId);
  const plan = provider?.product_plan && isProductPlan(provider.product_plan) ? provider.product_plan : "pro";
  const customers = one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? AND ${CURRENT}`,
    providerId,
  );
  const staff = one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM users WHERE provider_id = ? AND role = 'admin'",
    providerId,
  );
  const customerCap = customerLimit(plan);
  const hardCap = overflowLimit(plan);
  const staffCap = staffLimit(plan);
  const customerCount = customers?.n ?? 0;
  const staffCount = staff?.n ?? 0;
  const feeCustomers = Math.max(customerCount, provider?.peak_month === today.slice(0, 7) ? provider.peak_customers : 0);
  const overage = Math.max(0, feeCustomers - customerCap);
  const staffOverage = Number.isFinite(staffCap) ? Math.max(0, staffCount - staffCap) : 0;
  return {
    provider,
    plan,
    customers: customerCount,
    feeCustomers,
    staff: staffCount,
    customerCap,
    overflowCap: hardCap,
    overage,
    overageDue: overage * OVERAGE_RATE,
    staffOverage,
    staffOverageDue: staffOverage * STAFF_OVERAGE_RATE,
    staffCap,
    customerSlots: Math.max(0, customerCap - customerCount),
    overflowSlots: Math.max(0, hardCap - customerCount),
    staffSlots: Number.isFinite(staffCap) ? Math.max(0, staffCap - staffCount) : Number.POSITIVE_INFINITY,
    catalog: CATALOG[plan],
    subscriberBase: provider?.subscriber_base ?? 0,
    trial: trialStatus(provider?.trial_ends ?? ""),
  };
}

export type ChargeCatalogueItem = {
  id: number;
  name: string;
  kind: string;
  amount: number;
  tax_included: number;
  tax_percent: number;
  code: string;
};

export type DiscountCatalogueItem = {
  id: number;
  name: string;
  applies_to: string;
  frequency: string;
  mode: string;
  value: number;
  code: string;
  /** 1 when subscribers can type its name as a promo code on their payment page. */
  online: number;
};

export function listChargeCatalogue(providerId: number) {
  return many<ChargeCatalogueItem>(
    "SELECT id, name, kind, amount, tax_included, tax_percent, code FROM charge_catalogue WHERE provider_id = ? ORDER BY name",
    providerId,
  );
}

export function listDiscountCatalogue(providerId: number) {
  return many<DiscountCatalogueItem>(
    "SELECT id, name, applies_to, frequency, mode, value, code, online FROM discount_catalogue WHERE provider_id = ? ORDER BY name",
    providerId,
  );
}

export type PlanCoupon = {
  id: number;
  code: string;
  mode: "amount" | "percent";
  value: number;
  active: number;
  provider_id: number;
  provider_name?: string;
  created_at: string;
  deactivated_at: string;
  desks: number;
  discount: number;
  paid_discount: number;
  desk_names: string;
};

export function listPlanCoupons() {
  return many<PlanCoupon>(
    `SELECT c.id, c.code, c.mode, c.value, c.active, c.provider_id, c.created_at, c.deactivated_at,
            COALESCE(p.name, '') AS provider_name,
            COALESCE(u.desks, 0) AS desks,
            COALESCE(u.discount, 0) AS discount,
            COALESCE(u.paid_discount, 0) AS paid_discount,
            COALESCE(u.desk_names, '') AS desk_names
     FROM plan_coupons c
     LEFT JOIN providers p ON p.id = c.provider_id
     LEFT JOIN (
       SELECT lower(o.promo_code) AS code,
              COUNT(DISTINCT o.provider_id) AS desks,
              SUM(o.promo_off) AS discount,
              SUM(CASE WHEN o.status = 'paid' THEN o.promo_off ELSE 0 END) AS paid_discount,
              GROUP_CONCAT(DISTINCT pr.name) AS desk_names
       FROM upgrade_orders o
       JOIN providers pr ON pr.id = o.provider_id
       WHERE o.promo_code <> '' AND o.promo_off > 0
       GROUP BY lower(o.promo_code)
     ) u ON u.code = lower(c.code)
     ORDER BY c.code`,
  );
}

export function findPlanCoupon(code: string) {
  return one<PlanCoupon>(
    `SELECT c.id, c.code, c.mode, c.value, c.active, c.provider_id, c.created_at, c.deactivated_at,
            COALESCE(p.name, '') AS provider_name,
            0 AS desks, 0 AS discount, 0 AS paid_discount, '' AS desk_names
     FROM plan_coupons c
     LEFT JOIN providers p ON p.id = c.provider_id
     WHERE lower(c.code) = ? AND c.active = 1`,
    code.trim().toLowerCase(),
  );
}

export type PromoUse = {
  id: number;
  provider_id: number;
  provider_name: string;
  promo_code: string;
  promo_off: number;
  plan_label: string;
  total: number;
  status: string;
  created_at: string;
  paid_at: string;
};

export function listPromoUses() {
  return many<PromoUse>(
    `SELECT o.id, o.provider_id, pr.name AS provider_name, o.promo_code, o.promo_off,
            o.plan_label, o.total, o.status, o.created_at, o.paid_at
     FROM upgrade_orders o
     JOIN providers pr ON pr.id = o.provider_id
     WHERE o.promo_code <> '' AND o.promo_off > 0
     ORDER BY o.created_at DESC, o.id DESC`,
  );
}

/** A discount that subscribers may use as a code. The others are only for the desk. */
export function findCataloguePromo(providerId: number, code: string) {
  return one<DiscountCatalogueItem>(
    "SELECT id, name, applies_to, frequency, mode, value, code, online FROM discount_catalogue WHERE provider_id = ? AND lower(name) = ? AND online = 1",
    providerId,
    code.trim().toLowerCase(),
  );
}

export function listPlans(providerId: number) {
  return many<Plan>(
    `SELECT p.id, p.name, p.speed_mbps, p.price, p.data_cap, p.description, p.code, (SELECT COUNT(*) FROM customers c WHERE c.plan_id = p.id) AS subscribers
     FROM plans p
     WHERE p.provider_id = ? AND p.listed = 1
     ORDER BY p.speed_mbps`,
    providerId,
  );
}

/** Check if a code is already taken for this ISP. */
export function codeTaken(providerId: number, code: string, table: "plans" | "charge_catalogue" | "discount_catalogue", exceptId = 0) {
  return Boolean(
    one<{ id: number }>(
      `SELECT id FROM ${table} WHERE provider_id = ? AND code = ? AND id <> ?`,
      providerId,
      code,
      exceptId,
    ),
  );
}

/** The next free code for a category on this ISP. */
export function nextFreeCatalogueCode(providerId: number, category: "RC" | "NRC" | "DSC") {
  const table = category === "RC" ? "plans" : category === "NRC" ? "charge_catalogue" : "discount_catalogue";
  const taken = new Set<number>();
  const rows = many<{ code: string }>(
    `SELECT code FROM ${table} WHERE provider_id = ? AND code <> ''`,
    providerId,
  );
  for (const row of rows) {
    const match = row.code.match(/^(?:RC|NRC|DSC)(\d+)$/);
    if (match) taken.add(Number(match[1]));
  }
  for (let n = 1; ; n += 1) {
    if (!taken.has(n)) return `${category}${String(n).padStart(3, "0")}`;
  }
}

export function subscriberStatusCounts(providerId: number) {
  const rows = many<{ status: string; n: number }>(
    `SELECT CASE WHEN c.left_on <> '' THEN 'left' ELSE c.status END AS status, COUNT(*) AS n
     FROM customers c
     JOIN users u ON u.id = c.user_id
     WHERE u.provider_id = ?
     GROUP BY 1`,
    providerId,
  );
  const counts = { active: 0, suspended: 0, disconnected: 0, collection: 0, write_off: 0, left: 0 };
  for (const row of rows) {
    if (row.status === "left" || isLineStatus(row.status)) counts[row.status] = row.n;
  }
  return counts;
}

export function listSubscribers(providerId: number, filters: { q?: string; status?: string; billing?: string; line?: string; page?: number }) {
  const today = todayISO();
  const where = ["u.provider_id = ?"];
  const params: Array<string | number> = [providerId];

  const q = filters.q?.trim();
  if (q) {
    const like = `%${q.replace(/[%_]/g, "")}%`;
    where.push("(u.name LIKE ? OR u.email LIKE ? OR c.user_code LIKE ? OR c.mobile LIKE ? OR c.city LIKE ? OR c.address LIKE ? OR c.area LIKE ?)");
    params.push(like, like, like, like, like, like, like);
  }
  // Somebody who left is found by name, or under Left. They stay out of every other list.
  if (filters.status === "left") where.push("c.left_on <> ''");
  else if (!q || (filters.status && isLineStatus(filters.status))) where.push("c.left_on = ''");
  if (filters.status && isLineStatus(filters.status)) {
    where.push("c.status = ?");
    params.push(filters.status);
  }
  if (filters.line === "none") where.push(NO_LINE_NAME);
  if (filters.billing === "taxed") where.push(TAX_ADDED);
  if (filters.billing === "overdue") {
    where.push("c.renew_date < ?", CURRENT);
    params.push(today);
  } else if (filters.billing === "due") {
    where.push("c.renew_date >= ? AND c.renew_date <= ?", CURRENT);
    params.push(today, addDays(today, 7));
  }

  const joined = `FROM customers c JOIN users u ON u.id = c.user_id JOIN plans p ON p.id = c.plan_id WHERE ${where.join(" AND ")}`;
  const total = one<{ n: number }>(`SELECT COUNT(*) AS n ${joined}`, ...params)?.n ?? 0;
  const pageSize = 50;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const requested = filters.page && Number.isInteger(filters.page) && filters.page > 0 ? filters.page : 1;
  const page = Math.min(pages, requested);
  const rows = many<Subscriber>(
    `${subscriberSelect} WHERE ${where.join(" AND ")} ORDER BY c.renew_date ASC, u.name ASC LIMIT ? OFFSET ?`,
    ...params,
    pageSize,
    (page - 1) * pageSize,
  );
  return { rows, total, page, pages };
}

export function getSubscriber(id: number, providerId: number) {
  return one<Subscriber>(`${subscriberSelect} WHERE c.id = ? AND u.provider_id = ?`, id, providerId);
}

/** True when another subscriber on this desk already has this user_id. */
export function userIdTaken(providerId: number, code: string, exceptCustomerId = 0) {
  return Boolean(
    one<{ id: number }>(
      `SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id
       WHERE u.provider_id = ? AND lower(c.user_code) = ? AND c.id <> ?`,
      providerId,
      normalizeUserId(code),
      exceptCustomerId,
    ),
  );
}

/** The other subscriber of this ISP who has this PPPoE username. Two with one name would be cut together. RADIUS ignores capitals. */
export function lineNameOwner(providerId: number, lineName: string, exceptCustomerId = 0) {
  return one<{ name: string }>(
    `SELECT u.name FROM customers c JOIN users u ON u.id = c.user_id
     WHERE u.provider_id = ? AND lower(c.line_name) = lower(?) AND c.id <> ?`,
    providerId,
    lineName,
    exceptCustomerId,
  );
}

const NO_LINE_NAME = "c.line_name = '' AND c.status <> 'write_off'";

/** Tax on top of a price. An ISP without a GSTIN should not be charging it. */
const TAX_ADDED = `c.status <> 'write_off' AND (
  c.invoice_tax_included = 0
  OR (c.plan_tax_included = 0 AND c.plan_tax_percent > 0)
  OR EXISTS (SELECT 1 FROM customer_extra_plans e WHERE e.customer_id = c.id AND e.tax_included = 0 AND e.tax_percent > 0)
  OR EXISTS (SELECT 1 FROM customer_charges h WHERE h.customer_id = c.id AND h.billed = 0 AND h.tax_included = 0 AND h.tax_percent > 0)
)`;

export function countTaxAdded(providerId: number) {
  return one<{ n: number }>(`SELECT COUNT(*) AS n FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? AND ${TAX_ADDED}`, providerId)?.n ?? 0;
}

/** Subscribers the network box cannot be told about. */
export function countNoLineName(providerId: number) {
  return one<{ n: number }>(`SELECT COUNT(*) AS n FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? AND ${NO_LINE_NAME}`, providerId)?.n ?? 0;
}

/** The next free amehta1-style user_id on this desk, from the subscriber's name or a typed base. */
export function suggestUserId(providerId: number, nameOrBase: string) {
  const typed = normalizeUserId(nameOrBase).replace(/\d+$/, "");
  const base = /^[a-z][a-z0-9._-]{1,27}$/.test(typed) && !/\s/.test(nameOrBase.trim()) ? typed : userIdBase(nameOrBase);
  const taken = new Set(
    many<{ code: string }>(
      `SELECT lower(c.user_code) AS code FROM customers c JOIN users u ON u.id = c.user_id
       WHERE u.provider_id = ? AND lower(c.user_code) LIKE ?`,
      providerId,
      `${base.replace(/[%_]/g, "")}%`,
    ).map((row) => row.code),
  );
  return nextFreeUserId(base, taken);
}

/** The subscriber on this desk with this user_id. */
export function findByUserId(providerId: number, code: string) {
  return one<Subscriber>(`${subscriberSelect} WHERE u.provider_id = ? AND lower(c.user_code) = ?`, providerId, normalizeUserId(code));
}

export function getSubscriberByUserId(userId: number) {
  return one<Subscriber>(`${subscriberSelect} WHERE c.user_id = ?`, userId);
}

const PAYMENT_SORTS: Record<string, string> = {
  paid_at: "pay.paid_at",
  amount: "pay.amount",
  subscriber: "u.name",
  method: "pay.method",
  reference: "pay.reference",
  kind: "pay.kind",
};

export function listPayments(
  scope: { providerId: number } | { customerId: number },
  options?: { from?: string; to?: string; sort?: string; dir?: "asc" | "desc" },
) {
  const filters = ["providerId" in scope ? "u.provider_id = ?" : "pay.customer_id = ?"];
  const params: Array<string | number> = ["providerId" in scope ? scope.providerId : scope.customerId];
  if (options?.from) {
    filters.push("pay.paid_at >= ?");
    params.push(options.from);
  }
  if (options?.to) {
    filters.push("pay.paid_at < ?");
    params.push(options.to);
  }
  const column = PAYMENT_SORTS[options?.sort ?? ""] ?? "pay.paid_at";
  const dir = options?.dir === "asc" ? "ASC" : "DESC";
  return many<Payment>(
    `SELECT pay.*, u.name AS customer_name
     FROM payments pay
     JOIN customers c ON c.id = pay.customer_id
     JOIN users u ON u.id = c.user_id
     WHERE ${filters.join(" AND ")}
     ORDER BY ${column} ${dir}, pay.id DESC`,
    ...params,
  );
}

export function listProviderPayments(options?: { from?: string; to?: string; sort?: string; dir?: "asc" | "desc" }) {
  const filters: string[] = [];
  const params: Array<string | number> = [];
  if (options?.from) {
    filters.push("pay.paid_at >= ?");
    params.push(options.from);
  }
  if (options?.to) {
    filters.push("pay.paid_at < ?");
    params.push(options.to);
  }
  const sorts: Record<string, string> = { ...PAYMENT_SORTS, provider: "pr.name" };
  const column = sorts[options?.sort ?? ""] ?? "pay.paid_at";
  const dir = options?.dir === "asc" ? "ASC" : "DESC";
  const where = filters.length ? `WHERE ${filters.join(" AND ")}` : "";
  return many<Payment & { provider_name: string }>(
    `SELECT pay.*, u.name AS customer_name, pr.name AS provider_name
     FROM payments pay
     JOIN customers c ON c.id = pay.customer_id
     JOIN users u ON u.id = c.user_id
     JOIN providers pr ON pr.id = u.provider_id
     ${where}
     ORDER BY ${column} ${dir}, pay.id DESC`,
    ...params,
  );
}

export function paymentYears(providerId?: number) {
  const row = one<{ min: string | null; max: string | null }>(
    `SELECT MIN(pay.paid_at) AS min, MAX(pay.paid_at) AS max
     FROM payments pay
     JOIN customers c ON c.id = pay.customer_id
     JOIN users u ON u.id = c.user_id
     ${providerId ? "WHERE u.provider_id = ?" : ""}`,
    ...(providerId ? [providerId] : []),
  );
  const now = Number(todayISO().slice(0, 4));
  const start = row?.min ? Number(row.min.slice(0, 4)) : now;
  const end = Math.max(now, row?.max ? Number(row.max.slice(0, 4)) : now);
  const years: number[] = [];
  for (let year = end; year >= start; year -= 1) years.push(year);
  return years;
}

export function listReminders(customerId: number) {
  return many<Reminder>("SELECT * FROM reminders WHERE customer_id = ? ORDER BY id DESC", customerId);
}

export type DeskMailSettings = {
  on: boolean;
  soonTitle: string;
  soonBody: string;
  dueTitle: string;
  dueBody: string;
};

export const DESK_MAIL_DEFAULTS = {
  soonTitle: "Desk fee in 3 days",
  soonBody: "{plan} is due on {date}. The booked desk fee is {amount}. No card is charged from this note.",
  dueTitle: "Desk fee due today",
  dueBody: "Today, {date}, is the due date for {plan}. The booked desk fee is {amount}. No card is charged from this note.",
};

export function deskMailSettings(): DeskMailSettings {
  const row = one<{
    desk_mail_on: number;
    desk_soon_title: string;
    desk_soon_body: string;
    desk_due_title: string;
    desk_due_body: string;
  }>("SELECT desk_mail_on, desk_soon_title, desk_soon_body, desk_due_title, desk_due_body FROM platform_profile WHERE id = 1");
  return {
    on: (row?.desk_mail_on ?? 1) !== 0,
    soonTitle: row?.desk_soon_title || DESK_MAIL_DEFAULTS.soonTitle,
    soonBody: row?.desk_soon_body || DESK_MAIL_DEFAULTS.soonBody,
    dueTitle: row?.desk_due_title || DESK_MAIL_DEFAULTS.dueTitle,
    dueBody: row?.desk_due_body || DESK_MAIL_DEFAULTS.dueBody,
  };
}

export type DeskMailLog = {
  id: number;
  isp: string;
  title: string;
  body: string;
  created_at: string;
  channel: string;
};

export function listDeskMailLog() {
  return many<DeskMailLog>(
    `SELECT n.id, p.name AS isp, n.title, n.body, n.created_at, n.channel
     FROM desk_notices n
     JOIN providers p ON p.id = n.provider_id
     ORDER BY n.id DESC
     LIMIT 30`,
  );
}

export function listDeskNotices(providerId: number) {
  return many<{ id: number; title: string; body: string; created_at: string; channel: string }>(
    "SELECT id, title, body, created_at, channel FROM desk_notices WHERE provider_id = ? ORDER BY id DESC",
    providerId,
  );
}

/** An open invoice for days that an online payment has paid for. From before online payments closed invoices. `d` is the invoice. */
export const PAID_ONLINE_TOO = `(d.paid_at = '' AND d.voided_at = '' AND d.covers_to <> '' AND EXISTS (
  SELECT 1 FROM desk_payments o
  WHERE o.provider_id = d.provider_id AND o.order_id > 0 AND o.paid_at <> ''
    AND d.covers_from < COALESCE(NULLIF(o.ended_on, ''), o.covers_to) AND d.covers_to > o.covers_from
))`;

export type ProviderDeskBill = {
  id: number;
  period: string;
  plan_label: string;
  plan_amount: number;
  overage_amount: number;
  prior_overage: number;
  staff_overage_amount: number;
  prior_staff_overage: number;
  taxable: number;
  tax: number;
  total: number;
  gst_mode: "none" | "cgst" | "igst";
  paid_at: string;
  method: string;
  reference: string;
  issued_at: string;
  covers_from: string;
  covers_to: string;
  term: string;
  reported_at: string;
  reported_method: string;
  reported_reference: string;
  twice: number;
};

export function listProviderDeskBills(providerId: number) {
  return many<ProviderDeskBill>(
    `SELECT id, period, plan_label, plan_amount, overage_amount, prior_overage, staff_overage_amount, prior_staff_overage,
            taxable, tax, total, gst_mode, paid_at, method, reference, issued_at,
            covers_from, covers_to, term, reported_at, reported_method, reported_reference, ${PAID_ONLINE_TOO} AS twice
     FROM desk_payments d
     WHERE provider_id = ? AND voided_at = ''
     ORDER BY period DESC, id DESC`,
    providerId,
  );
}

export function listOpenDesks() {
  // A desk whose owner has not confirmed the email yet is not open, so it is not offered to subscribers.
  return many<{ id: number; name: string }>(
    `SELECT id, name FROM providers
     WHERE closed_at = ''
       AND EXISTS (SELECT 1 FROM users o WHERE o.provider_id = providers.id AND o.is_owner = 1 AND o.email_verified = 1)
     ORDER BY name`,
  );
}

export function listComplaints(scope: { providerId: number } | { customerId: number }) {
  const where = "providerId" in scope ? "u.provider_id = ?" : "k.customer_id = ?";
  const param = "providerId" in scope ? scope.providerId : scope.customerId;
  return many<Complaint>(
    `SELECT k.*, u.name AS customer_name, COALESCE(a.name, '') AS assignee_name
     FROM complaints k
     JOIN customers c ON c.id = k.customer_id
     JOIN users u ON u.id = c.user_id
     LEFT JOIN users a ON a.id = k.assignee_id
     WHERE ${where}
     ORDER BY CASE k.status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 ELSE 2 END, k.created_at DESC`,
    param,
  );
}

export function getComplaint(id: number, providerId: number) {
  return one<Complaint>(
    `SELECT k.*, u.name AS customer_name, COALESCE(a.name, '') AS assignee_name
     FROM complaints k
     JOIN customers c ON c.id = k.customer_id
     JOIN users u ON u.id = c.user_id
     LEFT JOIN users a ON a.id = k.assignee_id
     WHERE k.id = ? AND u.provider_id = ?`,
    id,
    providerId,
  );
}

export function listStaff(providerId: number) {
  return many<StaffMember>(
    "SELECT id, name, email, mobile, is_owner FROM users WHERE provider_id = ? AND role = 'admin' ORDER BY is_owner DESC, name",
    providerId,
  );
}

export function dashboard(providerId: number) {
  const today = todayISO();
  const soon = addDays(today, 7);
  const horizon = addDays(today, 14);
  const { start, next } = monthBounds(today);
  const scope = "c.user_id IN (SELECT id FROM users WHERE provider_id = ?)";
  const active = one<{ n: number }>(`SELECT COUNT(*) AS n FROM customers c WHERE ${scope} AND c.status = 'active'`, providerId);
  const due = one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM customers c WHERE ${scope} AND c.status = 'active' AND c.renew_date >= ? AND c.renew_date <= ?`,
    providerId,
    today,
    soon,
  );
  const overdue = one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM customers c WHERE ${scope} AND c.renew_date < ? AND ${CURRENT}`,
    providerId,
    today,
  );
  const collected = one<{ n: number }>(
    `SELECT COALESCE(SUM(pay.amount), 0) AS n
     FROM payments pay
     JOIN customers c ON c.id = pay.customer_id
     WHERE ${scope} AND pay.paid_at >= ? AND pay.paid_at < ?`,
    providerId,
    start,
    next,
  );
  const renewals = many<Subscriber>(
    `${subscriberSelect} WHERE u.provider_id = ? AND c.renew_date <= ? AND ${CURRENT} ORDER BY c.renew_date ASC LIMIT 8`,
    providerId,
    horizon,
  );
  return {
    active: active?.n ?? 0,
    due: due?.n ?? 0,
    overdue: overdue?.n ?? 0,
    booked: expectedRevenue(providerId, today).monthly,
    collected: collected?.n ?? 0,
    renewals,
    recent: listPayments({ providerId }).slice(0, 6),
    subscribers: one<{ n: number }>(`SELECT COUNT(*) AS n FROM customers c WHERE ${scope} AND ${CURRENT}`, providerId)?.n ?? 0,
    plans: one<{ n: number }>("SELECT COUNT(*) AS n FROM plans WHERE provider_id = ? AND listed = 1", providerId)?.n ?? 0,
  };
}

export type ImportIssue = { line: number; message: string };

export function getImportReport(providerId: number, batchId?: number, kind: "customers" | "plans" | "catalogue" | "payments" = "customers") {
  const batch = batchId
    ? one<{ id: number; imported: number; updated: number; skipped: number; created_at: string }>(
        "SELECT id, imported, updated, skipped, created_at FROM import_batches WHERE id = ? AND provider_id = ? AND kind = ?",
        batchId,
        providerId,
        kind,
      )
    : one<{ id: number; imported: number; updated: number; skipped: number; created_at: string }>(
        "SELECT id, imported, updated, skipped, created_at FROM import_batches WHERE provider_id = ? AND kind = ? ORDER BY id DESC LIMIT 1",
        providerId,
        kind,
      );
  if (!batch) return null;
  const issues = many<ImportIssue>("SELECT line, message FROM import_issues WHERE batch_id = ? AND kind = '' ORDER BY line", batch.id);
  const changes = many<ImportIssue>("SELECT line, message FROM import_issues WHERE batch_id = ? AND kind = 'change' ORDER BY line, id", batch.id);
  const held = kind === "payments" ? (one<{ n: number }>("SELECT COUNT(*) AS n FROM import_held WHERE batch_id = ?", batch.id)?.n ?? 0) : 0;
  return { batch, issues, changes, held };
}

export function collectionReport(providerId: number) {
  const { start, next } = monthBounds();
  const byPlan = many<{ plan_name: string; amount: number; count: number }>(
    `SELECT p.name AS plan_name, COALESCE(SUM(pay.amount), 0) AS amount, COUNT(pay.id) AS count
     FROM payments pay
     JOIN customers c ON c.id = pay.customer_id
     JOIN users u ON u.id = c.user_id
     JOIN plans p ON p.id = c.plan_id
     WHERE u.provider_id = ? AND pay.method <> 'Advance' AND pay.paid_at >= ? AND pay.paid_at < ?
     GROUP BY p.id
     ORDER BY amount DESC`,
    providerId,
    start,
    next,
  );
  const byArea = many<{ area: string; amount: number; count: number }>(
    `SELECT CASE WHEN c.area = '' THEN 'Unassigned' ELSE c.area END AS area,
            COALESCE(SUM(pay.amount), 0) AS amount, COUNT(pay.id) AS count
     FROM payments pay
     JOIN customers c ON c.id = pay.customer_id
     JOIN users u ON u.id = c.user_id
     WHERE u.provider_id = ? AND pay.method <> 'Advance' AND pay.paid_at >= ? AND pay.paid_at < ?
     GROUP BY area
     ORDER BY amount DESC`,
    providerId,
    start,
    next,
  );
  const total = byPlan.reduce((sum, row) => sum + row.amount, 0);
  return { start, next, byPlan, byArea, total };
}

export type OperatorProvider = {
  id: number;
  name: string;
  product_plan: string;
  support_phone: string;
  created_at: string;
  subscriber_base: number;
  subscribers: number;
  active: number;
  paused: number;
  overdue: number;
  billing_term: string;
  owner_name: string;
  owner_email: string;
  last_login: string;
  city: string;
  state: string;
  trial_ends: string;
  staff: number;
  fee: number;
  quit_on: string;
  quit_reason: string;
  closed_at: string;
  promise_on: string;
};

export function operatorDesk() {
  settleDueDesks();
  const today = todayISO();
  const providers = many<Omit<OperatorProvider, "fee">>(
    `SELECT p.id, p.name, p.product_plan, p.billing_term, p.support_phone, p.created_at, p.subscriber_base,
            p.city, p.state, p.trial_ends, p.quit_on, p.quit_reason, p.closed_at, p.promise_on,
            (SELECT u.name FROM users u WHERE u.provider_id = p.id AND u.is_owner = 1 LIMIT 1) AS owner_name,
            (SELECT u.email FROM users u WHERE u.provider_id = p.id AND u.is_owner = 1 LIMIT 1) AS owner_email,
            (SELECT MAX(u.last_login) FROM users u WHERE u.provider_id = p.id AND u.role = 'admin' AND u.last_login != '') AS last_login,
            (SELECT COUNT(*) FROM users u WHERE u.provider_id = p.id AND u.role = 'admin') AS staff,
            (SELECT COUNT(*) FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = p.id AND ${CURRENT}) AS subscribers,
            (SELECT COUNT(*) FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = p.id AND c.status = 'active') AS active,
            (SELECT COUNT(*) FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = p.id AND c.status = 'suspended') AS paused,
            (SELECT COUNT(*) FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = p.id AND c.renew_date < ? AND ${CURRENT}) AS overdue
     FROM providers p
     WHERE EXISTS (SELECT 1 FROM users o WHERE o.provider_id = p.id AND o.is_owner = 1 AND o.email_verified = 1)
     ORDER BY p.name`,
    today,
  ).map((provider) => {
    const product_plan = isProductPlan(provider.product_plan) ? provider.product_plan : "pro";
    const billing_term = isBillTerm(provider.billing_term) ? provider.billing_term : "monthly";
    return {
      ...provider,
      product_plan,
      billing_term,
      owner_name: provider.owner_name || "",
      owner_email: provider.owner_email || "",
      last_login: provider.last_login || "",
      city: provider.city || "",
      state: provider.state || "",
      trial_ends: provider.trial_ends || "",
      quit_on: provider.quit_on || "",
      quit_reason: provider.quit_reason || "",
      closed_at: provider.closed_at || "",
      promise_on: provider.promise_on || "",
      fee: termQuote(CATALOG[product_plan].price, billing_term).perMonth,
    };
  });
  const booked = providers.reduce((sum, provider) => sum + (provider.closed_at ? 0 : provider.fee), 0);
  const plans = (Object.keys(CATALOG) as ProductPlan[]).map((plan) => {
    const onPlan = providers.filter((provider) => provider.product_plan === plan);
    const price = CATALOG[plan].price;
    return {
      plan,
      label: CATALOG[plan].label,
      providers: onPlan.length,
      price,
      revenue: onPlan.reduce((sum, provider) => sum + provider.fee, 0),
    };
  });
  return {
    providers,
    booked,
    plans,
    subscribers: providers.reduce((sum, provider) => sum + provider.subscribers, 0),
    active: providers.reduce((sum, provider) => sum + provider.active, 0),
    paused: providers.reduce((sum, provider) => sum + provider.paused, 0),
    overdue: providers.reduce((sum, provider) => sum + provider.overdue, 0),
  };
}

export type { SupportFollowup, SupportRequest } from "@/lib/support";
export { SUPPORT_PRIORITIES, SUPPORT_TOPICS, supportCode } from "@/lib/support";

function recentMonthStarts(count: number) {
  const { start } = monthBounds();
  const months = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const monthStart = addMonths(start, -i);
    months.push({ start: monthStart, next: addMonths(monthStart, 1), key: monthStart.slice(0, 7), label: monthLabel(monthStart) });
  }
  return months;
}

function collectedBetween(providerId: number, start: string, next: string) {
  return (
    one<{ n: number }>(
      `SELECT COALESCE(SUM(pay.amount), 0) AS n
       FROM payments pay
       JOIN customers c ON c.id = pay.customer_id
       JOIN users u ON u.id = c.user_id
       WHERE u.provider_id = ? AND pay.paid_at >= ? AND pay.paid_at < ?`,
      providerId,
      start,
      next,
    )?.n ?? 0
  );
}

export type RevenuePoint = { label: string; amount: number | null; expected?: boolean };

export function providerRevenue(providerId: number, range?: { from: string; to: string; ahead?: boolean }) {
  const { start, next } = monthBounds();
  const lastStart = addMonths(start, -1);
  const current = collectedBetween(providerId, start, next);
  const past = collectedBetween(providerId, lastStart, start);
  const expected = expectedRevenue(providerId).nextMonth;
  const from = range?.from ?? `${start.slice(0, 4)}-01-01`;
  const to = range?.to ?? next;
  const series: RevenuePoint[] = [];
  let cursor = `${from.slice(0, 7)}-01`;
  const spansYears = from.slice(0, 4) !== addDays(to, -1).slice(0, 4);
  while (cursor < to) {
    const monthEnd = addMonths(cursor, 1);
    const sliceFrom = cursor < from ? from : cursor;
    const sliceTo = monthEnd < to ? monthEnd : to;
    const year = cursor.slice(0, 4);
    series.push({
      label: spansYears ? `${monthLabel(cursor)} ${year.slice(2)}` : monthLabel(cursor),
      amount: collectedBetween(providerId, sliceFrom, sliceTo),
    });
    cursor = monthEnd;
    if (series.length > 36) break;
  }
  if (!range || range.ahead) series.push({ label: "Next month", amount: expected, expected: true });
  return { current, past, expected, series, from, to };
}

export function zignalRevenue() {
  const desk = operatorDesk();
  const { start, next } = monthBounds();
  const month = start.slice(0, 7);
  run(
    `INSERT INTO platform_fee_months (month, booked, providers) VALUES (?, ?, ?)
     ON CONFLICT(month) DO UPDATE SET booked = excluded.booked, providers = excluded.providers`,
    month,
    desk.booked,
    desk.providers.length,
  );
  const saved = many<{ month: string; booked: number }>("SELECT month, booked FROM platform_fee_months");
  const byMonth = new Map(saved.map((row) => [row.month, row.booked]));
  const lastKey = addMonths(start, -1).slice(0, 7);
  const series: RevenuePoint[] = recentMonthStarts(6).map((item) => ({
    label: item.label,
    amount: byMonth.has(item.key) ? (byMonth.get(item.key) ?? 0) : null,
  }));
  series.push({ label: monthLabel(next), amount: desk.booked, expected: true });
  return {
    current: desk.booked,
    past: byMonth.has(lastKey) ? (byMonth.get(lastKey) ?? 0) : null,
    expected: desk.booked,
    providers: desk.providers.length,
    series,
  };
}

export type PlatformProfile = {
  legal_name: string;
  gstin: string;
  address: string;
  city: string;
  state: string;
  phone: string;
  email: string;
};

export function getPlatformProfile(): PlatformProfile {
  return (
    one<PlatformProfile>(
      "SELECT legal_name, gstin, address, city, state, phone, email FROM platform_profile WHERE id = 1",
    ) ?? {
      legal_name: "Zignal Connect",
      gstin: "",
      address: "",
      city: "",
      state: "",
      phone: "",
      email: "",
    }
  );
}

export function deskMobile(userId: number) {
  return one<{ mobile: string }>("SELECT mobile FROM users WHERE id = ?", userId)?.mobile ?? "";
}

export function listSupport(scope: { providerId: number } | { all: true }) {
  const where = "providerId" in scope ? "WHERE s.provider_id = ?" : "";
  const params = "providerId" in scope ? [scope.providerId] : [];
  return many<SupportRequest>(
    `SELECT s.*, p.name AS provider_name, u.name AS sender_name
     FROM support_requests s
     JOIN providers p ON p.id = s.provider_id
     JOIN users u ON u.id = s.user_id
     ${where}
     ORDER BY CASE s.status WHEN 'new' THEN 0 WHEN 'in_progress' THEN 1 ELSE 2 END, s.id DESC`,
    ...params,
  );
}

export function listSupportFollowups(requestIds: number[]) {
  if (requestIds.length === 0) return [];
  const marks = requestIds.map(() => "?").join(", ");
  return many<SupportFollowup>(
    `SELECT f.id, f.request_id, f.message, f.created_at, u.name AS sender_name
     FROM support_followups f
     JOIN users u ON u.id = f.user_id
     WHERE f.request_id IN (${marks})
     ORDER BY f.id`,
    ...requestIds,
  );
}

export type UpiClaim = {
  id: number;
  provider_id: number;
  customer_id: number;
  customer_name: string;
  amount: number;
  utr: string;
  line_items: string;
  promo_name: string;
  renew_date: string;
  status: "pending" | "confirmed" | "rejected";
  created_at: string;
  decided_at: string;
  decided_by: string;
  payment_id: number;
};

const upiClaimSelect = `
  SELECT k.id, k.provider_id, k.customer_id, u.name AS customer_name, k.amount, k.utr, k.line_items, k.promo_name,
         k.renew_date, k.status, k.created_at, k.decided_at, k.decided_by, k.payment_id
  FROM upi_claims k
  JOIN customers c ON c.id = k.customer_id
  JOIN users u ON u.id = c.user_id
`;

export function listPendingUpiClaims(providerId: number) {
  return many<UpiClaim>(`${upiClaimSelect} WHERE k.provider_id = ? AND k.status = 'pending' ORDER BY k.id`, providerId);
}

export function getUpiClaim(id: number, providerId: number) {
  return one<UpiClaim>(`${upiClaimSelect} WHERE k.id = ? AND k.provider_id = ?`, id, providerId);
}

export function latestUpiClaim(customerId: number) {
  return one<UpiClaim>(`${upiClaimSelect} WHERE k.customer_id = ? ORDER BY k.id DESC LIMIT 1`, customerId);
}

export function maskAccount(account: string) {
  return account ? `XXXX ${account.slice(-4)}` : "";
}

export type CollectOptions = { upi: boolean; gateway: boolean; bankSaved: boolean };

export function collectOptions(provider: Pick<ProviderRecord, "collect_upi" | "bank_account" | "bank_status"> | undefined): CollectOptions {
  return {
    upi: Boolean(provider?.collect_upi),
    gateway: provider?.bank_status === "active",
    bankSaved: Boolean(provider?.bank_account),
  };
}

export function collectLine(provider: Pick<ProviderRecord, "collect_upi" | "bank_account" | "bank_status"> | undefined) {
  const ways = collectOptions(provider);
  if (ways.gateway) return "Credit card, debit card, net banking, UPI, and cash";
  if (ways.upi) return ways.bankSaved ? "UPI and cash. Cards and net banking wait for the payment gateway." : "UPI and cash";
  return ways.bankSaved ? "Cash only. Cards and net banking wait for the payment gateway." : "Cash only";
}

export type OfferAudience = {
  all: boolean;
  areas: string[];
  cities: string[];
  pincodes: string[];
  categories: string[];
  planIds: number[];
  statuses: string[];
  overdue: boolean;
};

export const EMPTY_AUDIENCE: OfferAudience = {
  all: true,
  areas: [],
  cities: [],
  pincodes: [],
  categories: [],
  planIds: [],
  statuses: [],
  overdue: false,
};

/** Reads the audience picker. `values(key)` returns every value sent for that field, from a form or the URL. */
export function readAudience(values: (key: string) => string[]): OfferAudience {
  const clean = (key: string, limit = 80) =>
    [...new Set(values(key).map((value) => value.trim()).filter((value) => value && value.length <= limit))].slice(0, 200);
  const audience: OfferAudience = {
    all: values("audience")[0] !== "choose",
    areas: clean("area"),
    cities: clean("city"),
    pincodes: clean("pincode", 12),
    categories: clean("category").filter(isAccountCategory),
    planIds: clean("plan").map(Number).filter((id) => Number.isInteger(id) && id > 0),
    statuses: clean("status").filter(isLineStatus),
    overdue: values("overdue")[0] === "1",
  };
  const narrowed =
    audience.areas.length + audience.cities.length + audience.pincodes.length + audience.categories.length + audience.planIds.length + audience.statuses.length > 0 ||
    audience.overdue;
  if (!narrowed) audience.all = true;
  return audience;
}

export function audienceSummary(audience: OfferAudience, planNames: Map<number, string>) {
  if (audience.all) return "All subscribers";
  const parts: string[] = [];
  if (audience.areas.length) parts.push(`Area: ${audience.areas.join(", ")}`);
  if (audience.cities.length) parts.push(`City: ${audience.cities.join(", ")}`);
  if (audience.pincodes.length) parts.push(`PIN: ${audience.pincodes.join(", ")}`);
  if (audience.categories.length) parts.push(`Category: ${audience.categories.join(", ")}`);
  if (audience.planIds.length) parts.push(`Plan: ${audience.planIds.map((id) => planNames.get(id) ?? `#${id}`).join(", ")}`);
  if (audience.statuses.length) parts.push(`Status: ${audience.statuses.map(lineStatusLabel).join(", ")}`);
  if (audience.overdue) parts.push("Overdue only");
  return parts.join(" · ");
}

export function parseAudience(stored: string): OfferAudience {
  try {
    return { ...EMPTY_AUDIENCE, ...(JSON.parse(stored) as Partial<OfferAudience>) };
  } catch {
    return EMPTY_AUDIENCE;
  }
}

export type OfferTarget = {
  id: number;
  name: string;
  email: string;
  area: string;
  city: string;
  pincode: string;
  plan_name: string;
  status: string;
  offers_opt_out: number;
};

function audienceWhere(providerId: number, audience: OfferAudience) {
  const where = ["u.provider_id = ?", "c.left_on = ''"];
  const params: Array<string | number> = [providerId];
  if (audience.all) return { where, params };
  const within = (column: string, values: Array<string | number>) => {
    if (values.length === 0) return;
    where.push(`${column} IN (${values.map(() => "?").join(", ")})`);
    params.push(...values);
  };
  within("c.area", audience.areas);
  within("c.city", audience.cities);
  within("c.pincode", audience.pincodes);
  within("c.account_category", audience.categories);
  within("c.plan_id", audience.planIds);
  within("c.status", audience.statuses);
  if (audience.overdue) {
    where.push("c.renew_date < ?");
    params.push(todayISO());
  }
  return { where, params };
}

/** Everyone the audience matches, including subscribers who turned offers off (they are skipped when sending). */
export function offerAudience(providerId: number, audience: OfferAudience) {
  const { where, params } = audienceWhere(providerId, audience);
  return many<OfferTarget>(
    `SELECT c.id, u.name, u.email, c.area, c.city, c.pincode, COALESCE(NULLIF(c.plan_label, ''), p.name) AS plan_name,
            c.status, c.offers_opt_out
     FROM customers c
     JOIN users u ON u.id = c.user_id
     JOIN plans p ON p.id = c.plan_id
     WHERE ${where.join(" AND ")}
     ORDER BY u.name`,
    ...params,
  );
}

export function audienceOptions(providerId: number) {
  const distinct = (column: string) =>
    many<{ value: string }>(
      `SELECT DISTINCT TRIM(c.${column}) AS value
       FROM customers c JOIN users u ON u.id = c.user_id
       WHERE u.provider_id = ? AND TRIM(c.${column}) <> ''
       ORDER BY value`,
      providerId,
    ).map((row) => row.value);
  return {
    areas: distinct("area"),
    cities: distinct("city"),
    pincodes: distinct("pincode"),
    plans: many<{ id: number; name: string }>(
      "SELECT id, name FROM plans WHERE provider_id = ? ORDER BY speed_mbps, name",
      providerId,
    ),
  };
}

export type Offer = {
  id: number;
  provider_id: number;
  title: string;
  body: string;
  plan_id: number;
  discount_id: number;
  valid_until: string;
  audience: string;
  channels: string;
  sent: number;
  failed: number;
  created_by: string;
  created_at: string;
  plan_name: string;
  discount_name: string;
  recipients: number;
  interested: number;
};

const offerSelect = `
  SELECT o.*,
         COALESCE(p.name, '') AS plan_name,
         COALESCE(d.name, '') AS discount_name,
         (SELECT COUNT(*) FROM offer_recipients r WHERE r.offer_id = o.id) AS recipients,
         (SELECT COUNT(*) FROM offer_recipients r WHERE r.offer_id = o.id AND r.interested_at <> '') AS interested
  FROM offers o
  LEFT JOIN plans p ON p.id = o.plan_id
  LEFT JOIN discount_catalogue d ON d.id = o.discount_id`;

export function listOffers(providerId: number) {
  return many<Offer>(`${offerSelect} WHERE o.provider_id = ? ORDER BY o.id DESC`, providerId);
}

export function getOffer(id: number, providerId: number) {
  return one<Offer>(`${offerSelect} WHERE o.id = ? AND o.provider_id = ?`, id, providerId);
}

export function offersSentToday(providerId: number) {
  return (
    one<{ n: number }>("SELECT COUNT(*) AS n FROM offers WHERE provider_id = ? AND substr(created_at, 1, 10) = ?", providerId, todayISO())?.n ?? 0
  );
}

export type OfferRecipient = {
  customer_id: number;
  name: string;
  email: string;
  area: string;
  plan_name: string;
  email_status: string;
  interested_at: string;
};

export function listOfferRecipients(offerId: number, providerId: number) {
  return many<OfferRecipient>(
    `SELECT r.customer_id, u.name, u.email, c.area, COALESCE(NULLIF(c.plan_label, ''), p.name) AS plan_name,
            r.email_status, r.interested_at
     FROM offer_recipients r
     JOIN offers o ON o.id = r.offer_id
     JOIN customers c ON c.id = r.customer_id
     JOIN users u ON u.id = c.user_id
     JOIN plans p ON p.id = c.plan_id
     WHERE r.offer_id = ? AND o.provider_id = ?
     ORDER BY (r.interested_at = '') ASC, r.interested_at DESC, u.name`,
    offerId,
    providerId,
  );
}

export type CustomerOffer = {
  id: number;
  title: string;
  body: string;
  valid_until: string;
  created_at: string;
  plan_name: string;
  discount_name: string;
  interested_at: string;
};

/** Offers a subscriber can still act on: not expired and not dismissed. */
export function listCustomerOffers(customerId: number) {
  return many<CustomerOffer>(
    `SELECT o.id, o.title, o.body, o.valid_until, o.created_at,
            COALESCE(p.name, '') AS plan_name, COALESCE(d.name, '') AS discount_name, r.interested_at
     FROM offer_recipients r
     JOIN offers o ON o.id = r.offer_id
     LEFT JOIN plans p ON p.id = o.plan_id
     LEFT JOIN discount_catalogue d ON d.id = o.discount_id
     WHERE r.customer_id = ? AND r.dismissed_at = '' AND (o.valid_until = '' OR o.valid_until >= ?)
     ORDER BY o.id DESC
     LIMIT 5`,
    customerId,
    todayISO(),
  );
}
