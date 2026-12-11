export type ProductPlan =
  | "pro"
  | "ultra"
  | "premium_3000"
  | "premium_5000"
  | "premium_10000"
  | "premium_20000"
  | "premium_30000";

export type PlanFamily = "pro" | "ultra" | "premium";

export type Feature = "customBrand" | "logo" | "emailReminders" | "reports" | "sms" | "onlinePay" | "areas" | "renewalReminders" | "offers";

// Never below a plan's own per-subscriber rate (Pro is about ₹4), so extras are not cheaper than the base.
export const OVERAGE_RATE = 4;
export const STAFF_OVERAGE_RATE = 10;
export const EXTRA_MESSAGE_RATE = 0.5;
// What it costs to send one included reminder. Extras are sold at EXTRA_MESSAGE_RATE.
export const REMINDER_COST = 0.15;

export type BillTerm = "monthly" | "quarterly" | "yearly";

export const BILL_TERMS: { id: BillTerm; label: string; months: number; note: string }[] = [
  { id: "monthly", label: "Monthly", months: 1, note: "Billed every month" },
  { id: "quarterly", label: "Quarterly", months: 3, note: "10% off" },
  { id: "yearly", label: "Yearly", months: 12, note: "2 months free" },
];

export const CATALOG: Record<
  ProductPlan,
  { label: string; price: number; customers: number; reminders: number; staff: number; trialDays: number; blurb: string }
> = {
  pro: {
    label: "Pro",
    price: 1999,
    customers: 500,
    reminders: 1000,
    staff: 3,
    trialDays: 30,
    blurb: "A 30-day trial for a book of up to 500 subscribers.",
  },
  ultra: {
    label: "Ultra",
    price: 3499,
    customers: 1000,
    reminders: 2000,
    staff: 10,
    trialDays: 30,
    blurb: "A 30-day trial for a book of up to 1,000 subscribers.",
  },
  premium_3000: {
    label: "Premium 3,000",
    price: 8999,
    customers: 3000,
    reminders: 6000,
    staff: 20,
    trialDays: 30,
    blurb: "A 30-day trial for a book of up to 3,000 subscribers.",
  },
  premium_5000: {
    label: "Premium 5,000",
    price: 13999,
    customers: 5000,
    reminders: 10000,
    staff: 20,
    trialDays: 30,
    blurb: "A 30-day trial for a book of up to 5,000 subscribers.",
  },
  premium_10000: {
    label: "Premium 10,000",
    price: 24999,
    customers: 10000,
    reminders: 20000,
    staff: 20,
    trialDays: 30,
    blurb: "A 30-day trial for a book of up to 10,000 subscribers.",
  },
  premium_20000: {
    label: "Premium 20,000",
    price: 44999,
    customers: 20000,
    reminders: 40000,
    staff: 40,
    trialDays: 30,
    blurb: "A 30-day trial for a book of up to 20,000 subscribers.",
  },
  premium_30000: {
    label: "Premium 30,000",
    price: 64999,
    customers: 30000,
    reminders: 60000,
    staff: 60,
    trialDays: 30,
    blurb: "A 30-day trial for a book of up to 30,000 subscribers.",
  },
};

export const PLAN_ORDER = Object.keys(CATALOG) as ProductPlan[];

export const PLAN_POINTS: { label: string; plans: PlanFamily[] }[] = [
  { label: "Subscriber desk, plans, and manual payments", plans: ["pro", "ultra", "premium"] },
  { label: "Instant Support for tickets and plan questions", plans: ["pro", "ultra", "premium"] },
  { label: "AI chat shows your ISP name", plans: ["pro", "ultra", "premium"] },
  { label: "Subscribers raise connectivity complaints online", plans: ["pro", "ultra", "premium"] },
  { label: "Import customers from a spreadsheet", plans: ["pro", "ultra", "premium"] },
  { label: "Your ISP name on the subscriber portal", plans: ["pro", "ultra", "premium"] },
  { label: "One onboarding message with the plan, next payment date, and portal login", plans: ["pro", "ultra", "premium"] },
  { label: "Payment reminders 3 days before the due date and on the due date", plans: ["pro", "ultra", "premium"] },
  { label: "Email renewal reminders", plans: ["pro", "ultra", "premium"] },
  { label: "Collection report and export", plans: ["pro", "ultra", "premium"] },
  { label: "Promotional offers to all subscribers or by area, city, plan, or category", plans: ["pro", "ultra", "premium"] },
  { label: "3 staff logins", plans: ["pro"] },
  { label: "10 staff logins", plans: ["ultra"] },
  { label: "20 staff logins for every 10,000 subscribers", plans: ["premium"] },
  { label: "Extra staff logins at ₹10 each per month", plans: ["pro", "ultra", "premium"] },
  { label: "Logo on the portal", plans: ["pro", "ultra", "premium"] },
  { label: "SMS and WhatsApp reminders", plans: ["pro", "ultra", "premium"] },
  { label: "Subscribers pay renewal online", plans: ["pro", "ultra", "premium"] },
  { label: "Areas or branches", plans: ["pro", "ultra", "premium"] },
  { label: `10% subscriber overflow at ₹${OVERAGE_RATE} each`, plans: ["pro", "ultra", "premium"] },
];

const FEATURES: Record<Feature, PlanFamily[]> = {
  customBrand: ["pro", "ultra", "premium"],
  logo: ["pro", "ultra", "premium"],
  emailReminders: ["pro", "ultra", "premium"],
  reports: ["pro", "ultra", "premium"],
  sms: ["pro", "ultra", "premium"],
  onlinePay: ["pro", "ultra", "premium"],
  areas: ["pro", "ultra", "premium"],
  renewalReminders: ["pro", "ultra", "premium"],
  offers: ["pro", "ultra", "premium"],
};

export function isProductPlan(value: string): value is ProductPlan {
  return PLAN_ORDER.includes(value as ProductPlan);
}

export function isBillTerm(value: string): value is BillTerm {
  return value === "monthly" || value === "quarterly" || value === "yearly";
}

export function termQuote(monthly: number, term: BillTerm) {
  const months = term === "yearly" ? 12 : term === "quarterly" ? 3 : 1;
  const full = monthly * months;
  // Yearly is 12 months for the price of 10 (two months free). Quarterly is 10% off.
  const due = term === "yearly" ? Math.round(monthly * 10) : term === "quarterly" ? Math.round(monthly * 3 * 0.9) : monthly;
  const save = full - due;
  return { months, full, due, save, perMonth: Math.round(due / months), percent: full > 0 ? Math.round((save / full) * 100) : 0 };
}

/** The fee per subscriber per month, when the book is full, as text such as "₹3.33". */
export function perSubscriber(due: number, months: number, customers: number) {
  if (!customers || !months) return "";
  return `₹${(due / months / customers).toFixed(2)}`;
}

export function planFamily(plan: ProductPlan): PlanFamily {
  if (plan === "pro" || plan === "ultra") return plan;
  return "premium";
}

export function allows(plan: ProductPlan, feature: Feature) {
  return FEATURES[feature].includes(planFamily(plan));
}

export function customerLimit(plan: ProductPlan) {
  return CATALOG[plan].customers;
}

export function overflowLimit(plan: ProductPlan) {
  return Math.floor(CATALOG[plan].customers * 1.1);
}

export function staffLimit(plan: ProductPlan) {
  return CATALOG[plan].staff;
}

export function limitLabel(limit: number) {
  return Number.isFinite(limit) ? new Intl.NumberFormat("en-IN").format(limit) : "Unlimited";
}

export function planFitsBase(plan: ProductPlan, base: number) {
  return Number.isInteger(base) && base >= 1 && base <= CATALOG[plan].customers;
}

export function minimumPlan(base: number): ProductPlan {
  return PLAN_ORDER.find((plan) => base <= CATALOG[plan].customers) ?? "premium_30000";
}

export function planForBook(base: number) {
  if (base > CATALOG.premium_30000.customers) return "a custom plan";
  return CATALOG[minimumPlan(base)].label;
}

export const PREMIUM_PLANS = PLAN_ORDER.filter((plan) => planFamily(plan) === "premium");

export function quotePremium(base: number):
  | { ok: true; plan: ProductPlan }
  | { ok: false; custom?: boolean; error: string } {
  if (!Number.isInteger(base) || base < 1) {
    return { ok: false, error: "Enter the subscriber base as a whole number." };
  }
  const ceiling = CATALOG.premium_30000.customers;
  if (base > ceiling) {
    return {
      ok: false,
      custom: true,
      error: `A book above ${limitLabel(ceiling)} subscribers is a custom offer.`,
    };
  }
  const plan = PREMIUM_PLANS.find((item) => base <= CATALOG[item].customers);
  if (!plan) {
    return { ok: false, custom: true, error: `A book above ${limitLabel(ceiling)} subscribers is a custom offer.` };
  }
  return { ok: true, plan };
}

export function portalBrand(plan: ProductPlan, ispName: string, logoLetter: string) {
  const letter = logoLetter.trim().slice(0, 2).toUpperCase();
  const mark = allows(plan, "logo") && letter ? letter : ispName.trim().slice(0, 1).toUpperCase() || "Z";
  return { title: ispName.trim().toUpperCase() || "ZIGNAL", mark };
}
