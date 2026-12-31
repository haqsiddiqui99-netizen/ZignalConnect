import { billCycleLabel, billedPeriod, cycleAmount, cyclesBetween, cyclesFrom, daySpan, isBillCycle, periodsOnBill, type BillClock } from "@/lib/bill-cycle";
import { addDays, formatDate, formatInr, isDate } from "@/lib/format";
import { invoiceTotals, plainTotals, showsGst, type BillLine, type InvoiceTotals } from "@/lib/tax";

export const CHARGE_KINDS = [
  { value: "router", label: "Router charge" },
  { value: "installation", label: "Installation charge" },
  { value: "service", label: "Service charge" },
  { value: "other", label: "Other" },
] as const;

export type ChargeKind = (typeof CHARGE_KINDS)[number]["value"];
export type ChargeFrequency = "once" | "recurring";

export const TAX_PRESETS = [5, 12, 18, 22] as const;

export type ChargeInput = {
  kind: ChargeKind;
  label: string;
  frequency: ChargeFrequency;
  billCycle: string;
  amount: number;
  taxIncluded: boolean;
  taxPercent: number;
};

export type StoredCharge = ChargeInput & { id: number; billed: number };

export function frequencyLabel(value: string) {
  return value === "recurring" ? "Recurring" : "One-time";
}

const EMPTY_TAX = new Set(["", "null", "na", "n/a", "none", "included", "tax included", "incl", "inclusive", "0", "0%"]);

export function parseChargeTax(value: string): { ok: true; taxIncluded: boolean; taxPercent: number } | { ok: false } {
  const key = value.trim().toLowerCase().replace(/\s+/g, " ");
  if (EMPTY_TAX.has(key)) return { ok: true, taxIncluded: true, taxPercent: 0 };
  const match = key.match(/^(\d{1,3})\s*%?$/);
  if (!match) return { ok: false };
  const percent = Number(match[1]);
  if (percent > 100) return { ok: false };
  if (percent === 0) return { ok: true, taxIncluded: true, taxPercent: 0 };
  return { ok: true, taxIncluded: false, taxPercent: percent };
}

export function parseChargeFrequency(value: string): ChargeFrequency | "blank" | "invalid" {
  const key = value.trim().toLowerCase();
  if (!key || key === "null" || key === "na" || key === "n/a") return "blank";
  if (["once", "one-time", "one time", "onetime"].includes(key)) return "once";
  if (["recurring", "recur", "every", "monthly"].includes(key)) return "recurring";
  return "invalid";
}

export function blankChargeAmount(value: string) {
  const key = value.trim().toLowerCase();
  return !key || key === "null" || key === "na" || key === "n/a" || key === "none" || key === "-";
}

export function chargePayable(charge: {
  amount: number;
  taxIncluded?: boolean;
  taxPercent?: number;
  tax_included?: number;
  tax_percent?: number;
}) {
  const included = typeof charge.taxIncluded === "boolean" ? charge.taxIncluded : charge.tax_included !== 0;
  const percent = charge.taxPercent ?? charge.tax_percent ?? 0;
  if (included || percent <= 0) return charge.amount;
  return charge.amount + Math.round((charge.amount * percent) / 100);
}

export function chargeTaxAmount(charge: {
  amount: number;
  taxIncluded?: boolean;
  taxPercent?: number;
  tax_included?: number;
  tax_percent?: number;
}) {
  return chargePayable(charge) - charge.amount;
}

export function readCharges(formData: FormData): { ok: true; charges: ChargeInput[] } | { ok: false; error: string } {
  const kinds = formData.getAll("charge_kind").map(String);
  const labels = formData.getAll("charge_label").map((value) => String(value).trim());
  const frequencies = formData.getAll("charge_frequency").map(String);
  const amounts = formData.getAll("charge_amount").map(String);
  const taxes = formData.getAll("charge_tax").map(String);
  const customTaxes = formData.getAll("charge_tax_percent").map(String);
  if (kinds.length === 0) return { ok: true, charges: [] };
  if (kinds.length > 12) return { ok: false, error: "Add up to 12 charges." };
  if (
    kinds.length !== labels.length ||
    kinds.length !== frequencies.length ||
    kinds.length !== amounts.length ||
    kinds.length !== taxes.length ||
    kinds.length !== customTaxes.length
  ) {
    return { ok: false, error: "Each charge needs a type, a frequency, an amount, and a tax." };
  }

  const charges: ChargeInput[] = [];
  for (let i = 0; i < kinds.length; i += 1) {
    const known = CHARGE_KINDS.find((item) => item.value === kinds[i]);
    if (!known) return { ok: false, error: "Choose a charge from the list." };
    const picked = frequencies[i];
    const frequency = picked === "once" || picked === "recurring" ? picked : isBillCycle(picked) ? "recurring" : "";
    const billCycle = isBillCycle(picked) ? picked : "";
    if (!frequency) return { ok: false, error: "Choose a frequency for each charge." };
    const amount = Number(amounts[i]);
    if (!Number.isInteger(amount) || amount <= 0) return { ok: false, error: "Enter each charge in whole rupees." };
    const taxValue = taxes[i] === "custom" ? customTaxes[i] : taxes[i];
    const tax = parseChargeTax(taxValue);
    if (!tax.ok) return { ok: false, error: "Tax is a percent such as 18, or included when the amount already has tax." };
    const label = labels[i] || known.label;
    if (label.length < 2 || label.length > 40) {
      return { ok: false, error: "Name each charge in a few words." };
    }
    charges.push({
      kind: known.value,
      label,
      frequency,
      billCycle,
      amount,
      taxIncluded: tax.taxIncluded,
      taxPercent: tax.taxPercent,
    });
  }
  return { ok: true, charges };
}

export function openCharges<T extends { frequency: string; billed: number }>(charges: T[]) {
  return charges.filter((charge) => charge.frequency === "recurring" || (charge.frequency === "once" && !charge.billed));
}

export function chargesTotal(charges: { frequency: string; billed: number; amount: number; taxIncluded?: boolean; taxPercent?: number; tax_included?: number; tax_percent?: number }[]) {
  return openCharges(charges).reduce((sum, charge) => sum + chargePayable(charge), 0);
}

export function readBillTax(mode: string, percent: string) {
  if (mode === "custom") return parseChargeTax(percent);
  return parseChargeTax(mode);
}

export const DISCOUNT_TARGETS = [
  { value: "plan", label: "Plan" },
  { value: "router", label: "Router charge" },
  { value: "installation", label: "Installation charge" },
  { value: "service", label: "Service charge" },
  { value: "other", label: "Other charge" },
  { value: "invoice", label: "Full invoice" },
] as const;

export type DiscountTarget = (typeof DISCOUNT_TARGETS)[number]["value"];
export type DiscountMode = "amount" | "percent";

export type DiscountInput = {
  name: string;
  appliesTo: string;
  mode: DiscountMode;
  frequency: ChargeFrequency;
  value: number;
};

type BillCharge = {
  label: string;
  kind?: string;
  frequency: string;
  bill_cycle?: string;
  billed: number;
  amount: number;
  taxIncluded?: boolean;
  taxPercent?: number;
  tax_included?: number;
  tax_percent?: number;
  activated_on?: string;
  renews_on?: string;
  bill_day?: number;
  bill_from?: string;
  plan_parts?: string;
};

export type BillDiscount = {
  id?: number;
  name: string;
  appliesTo?: string;
  applies_to?: string;
  mode: string;
  value: number;
  frequency?: string;
  billed?: number;
};

type Period = { from: string; to: string };

export function periodText(period: Period) {
  return `${formatDate(period.from)} to ${formatDate(period.to)}`;
}

function withPeriod(label: string, period?: Period) {
  return period?.from ? `${label}, ${periodText(period)}` : label;
}

function discountTarget(discount: BillDiscount) {
  return discount.appliesTo ?? discount.applies_to ?? "";
}

function liveDiscounts(discounts: BillDiscount[]) {
  return discounts.filter((discount) => discount.frequency !== "once" || !discount.billed).map((discount) => ({
    id: discount.id,
    used: false,
    name: discount.name,
    appliesTo: discountTarget(discount),
    mode: discount.mode === "percent" ? ("percent" as const) : ("amount" as const),
    value: discount.value,
    remaining: discount.value,
  }));
}

function takeDiscount(discount: ReturnType<typeof liveDiscounts>[number], base: number) {
  if (base <= 0 || discount.value <= 0) return 0;
  const off = discount.mode === "percent" ? Math.min(base, Math.round((base * discount.value) / 100)) : Math.min(base, discount.remaining);
  if (discount.mode !== "percent") discount.remaining -= off;
  if (off > 0) discount.used = true;
  return off;
}

function applyTargetDiscounts(
  lines: { description: string; amount: number }[],
  discounts: ReturnType<typeof liveDiscounts>,
  target: string | string[],
  base: number,
  label: string,
) {
  const targets = Array.isArray(target) ? target : [target];
  let left = base;
  for (const discount of discounts) {
    if (!targets.includes(discount.appliesTo)) continue;
    const off = takeDiscount(discount, left);
    if (off <= 0) continue;
    left -= off;
    lines.push({ description: `${discount.name} on ${label}`, amount: -off });
  }
  return left;
}

export type ExtraPlanBill = {
  planId?: number;
  planLine: string;
  planAmount: number;
  planTaxIncluded: boolean;
  planTaxPercent: number;
  period?: Period;
};

type TaxedLine = { name: string; net: number; rate: number };

export function subscriberBill(input: {
  planLine: string;
  planAmount: number;
  planId?: number;
  planTaxIncluded: boolean;
  planTaxPercent: number;
  period?: Period;
  extraPlans?: ExtraPlanBill[];
  charges: (BillCharge & { period?: Period })[];
  discounts?: BillDiscount[];
  invoiceTaxIncluded: boolean;
  invoiceTaxPercent: number;
  /** False when the ISP is not registered for GST. The amounts stay the same, and none of it is called GST. */
  gst?: boolean;
}) {
  const gst = input.gst ?? true;
  const lines: BillLine[] = [];
  const discounts = liveDiscounts(input.discounts ?? []);
  const invoiceRate = input.invoiceTaxIncluded ? 0 : input.invoiceTaxPercent || 18;
  const taxed: TaxedLine[] = [];
  /** A line's own added tax is used in place of the invoice's, never on top of it. */
  const push = (name: string, description: string, amount: number, targets: string[], taxIncluded: boolean, taxPercent: number) => {
    if (amount <= 0) return;
    lines.push({ description, amount });
    const net = applyTargetDiscounts(lines, discounts, targets, amount, name);
    taxed.push({ name, net, rate: !taxIncluded && taxPercent > 0 ? taxPercent : invoiceRate });
  };
  for (const plan of [input, ...(input.extraPlans ?? [])]) {
    const targets = plan.planId ? ["plan", `plan:${plan.planId}`] : ["plan"];
    push(plan.planLine, withPeriod(plan.planLine, plan.period), plan.planAmount, targets, plan.planTaxIncluded, plan.planTaxPercent);
  }
  for (const charge of openCharges(input.charges)) {
    const included = charge.taxIncluded ?? charge.tax_included !== 0;
    const started = isDate(charge.activated_on ?? "") ? `${charge.label}, activated ${formatDate(charge.activated_on ?? "")}` : charge.label;
    push(charge.label, charge.period ? withPeriod(charge.label, charge.period) : started, charge.amount, [charge.kind ?? ""], included, charge.taxPercent ?? charge.tax_percent ?? 0);
  }
  const before = lines.reduce((sum, line) => sum + line.amount, 0);
  let subtotal = before;
  for (const discount of discounts) {
    if (discount.appliesTo !== "invoice") continue;
    const off = takeDiscount(discount, Math.max(0, subtotal));
    if (off <= 0) continue;
    subtotal -= off;
    lines.push({ description: `${discount.name} on invoice`, amount: -off });
  }
  // Tax is on what is left after every discount. One on the whole invoice comes off each line in proportion.
  const share = before > 0 ? subtotal / before : 0;
  const added: { rate: number; taxable: number; tax: number }[] = [];
  const live = taxed.filter((line) => line.net > 0);
  const rates = [...new Set(live.map((line) => line.rate))];
  for (const rate of rates) {
    if (rate <= 0) continue;
    const group = live.filter((line) => line.rate === rate);
    // The last rate takes what is left when every line is taxed, so rounding never loses a rupee.
    const last = !rates.includes(0) && rate === rates.at(-1);
    const taxable = last ? subtotal - added.reduce((sum, item) => sum + item.taxable, 0) : Math.round(group.reduce((sum, line) => sum + line.net, 0) * share);
    // Whole rupees, as every payment is.
    const amount = Math.round((taxable * rate) / 100);
    if (amount <= 0) continue;
    added.push({ rate, taxable, tax: amount });
    const names = group.map((line) => line.name).join(", ");
    lines.push(gst ? { description: `GST ${rate}% on ${names}`, amount, gst: { rate, taxable } } : { description: `${rate}% added on ${names}`, amount });
  }
  const due = subtotal + added.reduce((sum, item) => sum + item.tax, 0);
  const inclusive = subtotal - added.reduce((sum, item) => sum + item.taxable, 0);
  const tax = gst ? invoiceTotals(added, inclusive) : plainTotals(due);
  // A one-time discount for a line that is not on this bill waits for the bill that has it.
  const usedDiscounts = discounts.flatMap((discount) => (discount.used && discount.id ? [discount.id] : []));
  return { lines, due, tax, usedDiscounts };
}

export function readDiscounts(formData: FormData): { ok: true; discounts: DiscountInput[] } | { ok: false; error: string } {
  const names = formData.getAll("discount_name").map((value) => String(value).trim());
  const targets = formData.getAll("discount_applies").map(String);
  const frequencies = formData.getAll("discount_frequency").map(String);
  const modes = formData.getAll("discount_mode").map(String);
  const values = formData.getAll("discount_value").map(String);
  if (names.length === 0) return { ok: true, discounts: [] };
  if (names.length > 12) return { ok: false, error: "Add up to 12 discounts." };
  if (names.length !== targets.length || names.length !== frequencies.length || names.length !== modes.length || names.length !== values.length) {
    return { ok: false, error: "Each discount needs a name, what it applies to, a frequency, a basis, and a value." };
  }
  const discounts: DiscountInput[] = [];
  for (let i = 0; i < names.length; i += 1) {
    const known = DISCOUNT_TARGETS.find((item) => item.value === targets[i]);
    const planTarget = /^plan:\d+$/.test(targets[i]) ? targets[i] : "";
    if (!known && !planTarget) return { ok: false, error: "Choose what the discount applies to." };
    if (names[i].length < 2 || names[i].length > 40) return { ok: false, error: "Name each discount in a few words." };
    const frequency = frequencies[i] === "once" ? "once" : frequencies[i] === "recurring" ? "recurring" : "";
    if (!frequency) return { ok: false, error: "Choose whether each discount applies once or always with the plan." };
    const mode = modes[i] === "amount" ? "amount" : modes[i] === "percent" ? "percent" : null;
    if (!mode) return { ok: false, error: "Choose an amount or a percent for each discount." };
    const value = Number(values[i]);
    if (!Number.isInteger(value) || value <= 0) return { ok: false, error: "Enter each discount as a whole number." };
    if (mode === "percent" && value > 100) return { ok: false, error: "A percent discount cannot be more than 100." };
    discounts.push({ name: names[i], appliesTo: planTarget || known!.value, mode, frequency, value });
  }
  return { ok: true, discounts };
}

const DISCOUNT_IMPORT: Record<string, DiscountTarget> = {
  plan: "plan",
  router: "router",
  "router charge": "router",
  installation: "installation",
  "installation charge": "installation",
  "installation fee": "installation",
  service: "service",
  "service charge": "service",
  "service fee": "service",
  other: "other",
  "other charge": "other",
  invoice: "invoice",
  "full invoice": "invoice",
};

export function discountsFromImport(
  row: {
    discountName: string;
    discountApplies: string;
    discountMode: string;
    discountValue: string;
  },
  plans?: Map<string, number>,
): { ok: true; discounts: DiscountInput[] } | { ok: false; error: string } {
  const name = row.discountName.trim();
  const applies = row.discountApplies.trim();
  const modeText = row.discountMode.trim();
  const valueText = row.discountValue.trim();
  if (blankChargeAmount(name) && blankChargeAmount(applies) && blankChargeAmount(modeText) && blankChargeAmount(valueText)) {
    return { ok: true, discounts: [] };
  }
  if (blankChargeAmount(name) || name.length < 2 || name.length > 40) {
    return { ok: false, error: "Name the discount, or leave the whole discount blank." };
  }
  const known = DISCOUNT_IMPORT[applies.toLowerCase()];
  const planId = plans?.get(applies.toLowerCase());
  const appliesTo = known ?? (planId ? `plan:${planId}` : "");
  if (!appliesTo) return { ok: false, error: "Discount applies to an internet plan, router, installation, service, or the full invoice." };
    const modeKey = modeText.toLowerCase().replace(/\s+/g, "");
    const mode: DiscountMode | null = ["amount", "rupee", "rupees", "rs", "money", "monetary", "₹"].includes(modeKey)
      ? "amount"
      : ["percent", "percentage", "%", "%age", "pct"].includes(modeKey)
        ? "percent"
        : null;
  if (!mode) return { ok: false, error: "Discount basis is amount or percent." };
  const value = Number(valueText.replace(/[₹,%\s]/g, ""));
  if (!Number.isInteger(value) || value <= 0 || (mode === "percent" && value > 100)) {
    return { ok: false, error: "Discount value is a whole number of rupees, or a percent up to 100." };
  }
  return { ok: true, discounts: [{ name, appliesTo, mode, frequency: "recurring", value }] };
}

export type BillPerson = {
  /** The ISP's GSTIN. GST is shown only with one. */
  isp_gstin?: string;
  price: number;
  bill_cycle: string;
  plan_id?: number;
  plan_amount?: number;
  plan_cycle?: string;
  plan_name: string;
  plan_frequency: string;
  plan_billed: number;
  plan_tax_included: number;
  plan_tax_percent: number;
  invoice_tax_included: number;
  invoice_tax_percent: number;
  installation_date?: string;
  renew_date?: string;
  bill_day?: number;
  /** Where the open bill starts, when that is not one cycle before its due date. */
  bill_from?: string;
  /** The main plans before this one, as JSON. See `PlanPart`. */
  plan_parts?: string;
  /** The day somebody closed their connection. Their open bill is the final one, up to `left_used`, until `left_paid`. */
  left_on?: string;
  left_used?: string;
  left_paid?: number;
};

/** A main plan that was in use up to `to`, with its price for one `cycle`. */
export type PlanPart = { to: string; planId: number; name: string; amount: number; cycle: string; taxIncluded: boolean; taxPercent: number };

/** Oldest first. */
export function readPlanParts(saved = ""): PlanPart[] {
  return saved ? (JSON.parse(saved) as PlanPart[]) : [];
}

export type StoredExtraPlan = {
  plan_id?: number;
  plan_name: string;
  price: number;
  amount?: number;
  bill_cycle: string;
  tax_included: number;
  tax_percent: number;
  activated_on?: string;
  renews_on?: string;
  bill_day?: number;
  /** These two are as on `BillPerson`, for this line alone. */
  bill_from?: string;
  plan_parts?: string;
};

/** What the main plan is billed for one of its periods. */
export function mainPlanAmount(person: Pick<BillPerson, "price" | "plan_amount" | "plan_cycle" | "bill_cycle">) {
  return person.plan_amount && person.plan_amount > 0 ? person.plan_amount : cycleAmount(person.price, person.plan_cycle || person.bill_cycle);
}

export function extraPlanAmount(plan: Pick<StoredExtraPlan, "price" | "amount" | "bill_cycle">) {
  return plan.amount && plan.amount > 0 ? plan.amount : cycleAmount(plan.price, plan.bill_cycle);
}

export function billClock(person: { renew_date?: string; plan_cycle?: string; bill_cycle: string; bill_day?: number; bill_from?: string }): BillClock {
  return { renews: person.renew_date ?? "", cycle: person.plan_cycle || person.bill_cycle, day: person.bill_day, from: person.bill_from || undefined };
}

/** The days the open bill is for, up to the due date: one period of the main plan, unless its cycle was changed. */
export function openPeriod(person: Pick<BillPerson, "installation_date" | "renew_date" | "plan_cycle" | "bill_cycle" | "bill_day" | "bill_from">): Period {
  const bill = billClock(person);
  if (bill.from && bill.from < bill.renews) return { from: bill.from, to: bill.renews };
  return billedPeriod(person.installation_date ?? "", bill.renews, bill.cycle, bill.day);
}

type OwnLine = { bill_cycle?: string; activated_on?: string; renews_on?: string; bill_day?: number };

/** The real bill day of a line. One without its own renewal date follows the main plan. */
export function lineDay(person: { bill_day?: number }, line: OwnLine) {
  return line.renews_on ? line.bill_day : person.bill_day;
}

/** The days an extra plan or a recurring charge is billed for. A charge set to every bill has the bill's own period. */
function linePeriod(person: BillPerson, line: OwnLine, periods: number) {
  const activated = line.activated_on || person.installation_date || "";
  if (!line.bill_cycle) {
    const { from, to } = openPeriod({ ...person, installation_date: activated });
    return { from: activated > from && activated < to ? activated : from, to };
  }
  return billedPeriod(activated, line.renews_on || person.renew_date || "", line.bill_cycle, lineDay(person, line), periods);
}

/** Periods of an extra plan or a recurring charge on this bill. A one-time charge, or one set to every bill, always counts once. */
export function linePeriods(person: BillPerson, line: OwnLine & { frequency?: string }) {
  if (line.frequency === "once" || !line.bill_cycle) return 1;
  return periodsOnBill(line.renews_on || person.renew_date || "", line.bill_cycle, billClock(person), lineDay(person, line));
}

/** An extra plan, or a recurring charge, as it is stored. */
export type StoredLine = OwnLine & Pick<StoredExtraPlan, "plan_id" | "bill_from" | "plan_parts" | "amount"> & {
  plan_name?: string;
  label?: string;
  price?: number;
  tax_included?: number;
  tax_percent?: number;
};

/**
 * An extra plan or a recurring charge seen as a main plan of its own, so that one set of rules shares out the days of all three.
 * A charge set to every bill has the bill's own dates. The result is a plain object, which can be sent to the browser.
 */
export function lineAsPlan(person: BillPerson, line: StoredLine): BillPerson & { plan_id: number; plan_label: string } {
  const own = Boolean(line.bill_cycle);
  const cycle = line.bill_cycle || person.plan_cycle || person.bill_cycle;
  return {
    price: line.price ?? 0,
    plan_id: line.plan_id ?? 0,
    plan_name: line.plan_name ?? line.label ?? "",
    plan_label: line.plan_name === undefined ? "" : (line.label ?? ""),
    plan_amount: line.amount ?? 0,
    plan_cycle: cycle,
    bill_cycle: cycle,
    plan_frequency: "recurring",
    plan_billed: 0,
    plan_tax_included: line.tax_included ?? 1,
    plan_tax_percent: line.tax_percent ?? 0,
    invoice_tax_included: 1,
    invoice_tax_percent: 0,
    installation_date: line.activated_on || person.installation_date || "",
    renew_date: (own && line.renews_on) || person.renew_date || "",
    bill_day: own ? lineDay(person, line) : person.bill_day,
    bill_from: line.bill_from || (own ? "" : person.bill_from) || "",
    plan_parts: line.plan_parts ?? "",
  };
}

type PlanLine = ReturnType<typeof mainPlanLines>[number];

/** Joins the days of one plan that follow each other. */
function joined(lines: PlanLine[]) {
  const all: PlanLine[] = [];
  for (const line of lines) {
    const last = all.at(-1);
    const same = last && last.period.to === line.period.from && last.planId === line.planId && last.planLine === line.planLine && last.planTaxIncluded === line.planTaxIncluded && last.planTaxPercent === line.planTaxPercent;
    // Two prices of one plan stay apart, so everybody can see what changed.
    if (same && last.price === line.price) all[all.length - 1] = { ...last, planAmount: last.planAmount + line.planAmount, period: { from: last.period.from, to: line.period.to } };
    else all.push(line);
  }
  return all;
}

/** `count` periods of a line, each shared out between the prices it had. */
export function linePlanLines(plan: BillPerson, count: number) {
  const { renews, cycle, day } = billClock(plan);
  const lines: PlanLine[] = [];
  for (let at = 0; at < count; at += 1) {
    const to = at === 0 ? renews : cyclesFrom(renews, cycle, at, day);
    lines.push(...mainPlanLines({ ...plan, renew_date: to, bill_from: at === 0 ? plan.bill_from : cyclesFrom(renews, cycle, at - 1, day) }));
  }
  return joined(lines);
}

/** Whether a line had another price, or an unusual start, on a bill that is still open. */
function wasChanged(plan: BillPerson, line: StoredLine) {
  if (line.bill_from) return true;
  if (!line.plan_parts) return false;
  const { from } = openPeriod(plan);
  return readPlanParts(line.plan_parts).some((part) => part.to > from);
}

/**
 * What is owed when an extra plan or a recurring charge is taken off: `ended` for periods that are over and not paid,
 * which stay on the bill, and `running` for the one in use, which the desk can bill in full, for the days used, or not at all.
 * `until` is the day after the last one that was used.
 */
export function lineSettlement(person: BillPerson, line: StoredLine, today: string, until = addDays(today, 1)) {
  const plan = lineAsPlan(person, line);
  const { renews, cycle, day } = billClock(plan);
  const { from } = openPeriod(plan);
  if (!isDate(renews) || today < (plan.installation_date ?? "")) return { notStarted: isDate(renews), paidTo: "", ended: [], running: null };
  if (today < from) return { notStarted: false, paidTo: from, ended: [], running: null };
  let count = 0;
  while (count < 5000 && cyclesFrom(renews, cycle, count, day) <= today) count += 1;
  const to = cyclesFrom(renews, cycle, count, day);
  const now = { ...plan, renew_date: to, bill_from: count === 0 ? plan.bill_from : cyclesFrom(renews, cycle, count - 1, day) };
  const start = openPeriod(now).from;
  return {
    notStarted: false,
    paidTo: from,
    ended: linePlanLines(plan, count),
    running: until <= start ? null : { from: start, to, usedDays: daySpan(start, until), cycleDays: daySpan(start, to), full: mainPlanLines(now), prorate: mainPlanLines(now, undefined, until < to ? until : "") },
  };
}

function periodName(name: string, cycle: string, periods: number) {
  return periods > 1 ? `${name} (${periods} × ${billCycleLabel(cycle).toLowerCase()})` : name;
}

/** The main plan on the open bill. A plan changed during the bill has a line for each plan, for the days it was in use. `until` stops it early. */
export function mainPlanLines(person: BillPerson, name = person.plan_name, until = ""): (ExtraPlanBill & { period: Period; price: number })[] {
  const period = openPeriod(person);
  const { cycle, day } = billClock(person);
  const now = { planId: person.plan_id ?? 0, name, amount: mainPlanAmount(person), cycle, taxIncluded: person.plan_tax_included !== 0, taxPercent: person.plan_tax_percent };
  const used: { plan: Omit<PlanPart, "to">; from: string; to: string }[] = [];
  const stop = until && until < period.to ? until : period.to;
  let at = period.from;
  for (const part of period.from ? readPlanParts(person.plan_parts) : []) {
    if (part.to <= at || at >= stop) continue;
    const to = part.to < stop ? part.to : stop;
    used.push({ plan: part, from: at, to });
    at = to;
  }
  if (at < stop || used.length === 0) used.push({ plan: now, from: at, to: stop });
  // A bill of one normal cycle is shared out by its own days, so the lines of one price add up to that price.
  const normal = !period.from || openPeriod({ ...person, bill_from: "" }).from === period.from;
  const share = ({ plan, from, to }: (typeof used)[number]) => {
    if (normal && plan.cycle === cycle) return used.length === 1 && stop === period.to ? 1 : daySpan(from, to) / daySpan(period.from, period.to);
    return cyclesBetween(from, to, plan.cycle, day, !until && to === period.to);
  };
  return used.map((item) => ({
    planId: item.plan.planId,
    planLine: item.plan.name,
    planAmount: Math.round(item.plan.amount * share(item)),
    price: item.plan.amount,
    planTaxIncluded: item.plan.taxIncluded,
    planTaxPercent: item.plan.taxPercent,
    period: { from: item.from, to: item.to },
  }));
}

/** How many periods of a line are used up to `end`. One period ends on `renews`, and `from` is its first day. */
function usedPeriods({ from, to: renews }: Period, end: string, cycle: string, day = 0) {
  if (!from) return 1;
  if (end <= from) return 0;
  return end < renews ? daySpan(from, end) / daySpan(from, renews) : 1 + cyclesBetween(renews, end, cycle, day);
}

/** The main plan on a final bill: the open bill, cut short or carried on to the last day the internet was used. */
function finalPlanLines(person: BillPerson, name: string | undefined, end: string) {
  const { from, to } = openPeriod(person);
  if (!from) return mainPlanLines(person, name);
  if (end <= from) return [];
  if (end <= to) return mainPlanLines(person, name, end);
  return [...mainPlanLines(person, name), ...mainPlanLines({ ...person, renew_date: end, bill_from: to }, name, end)];
}

/**
 * The final bill of somebody who left. Everything regular is charged for the days it was used, and one-time items in full.
 * Once it is paid only a one-time item added later, such as a router that was not returned, can still be owed.
 */
function finalParts(person: BillPerson, charges: Parameters<typeof subscriberBill>[0]["charges"], extra: Parameters<typeof invoiceFor>[2], end: string) {
  const paid = Boolean(person.left_paid);
  const { cycle, day } = billClock(person);
  const none = { ...mainPlanLines(person, extra?.planLine)[0], planAmount: 0 };
  const main = person.plan_frequency === "once" ? mainPlanLines(person, extra?.planLine) : paid ? [] : finalPlanLines(person, extra?.planLine, end);
  const own = (line: OwnLine) => {
    const period = linePeriod(person, line, 1);
    const periods = paid ? 0 : line.bill_cycle ? usedPeriods(period, end, line.bill_cycle, lineDay(person, line)) : usedPeriods(period, end, cycle, day);
    return { periods, period: { from: period.from, to: end } };
  };
  const share = paid ? 0 : usedPeriods(openPeriod(person), end, cycle, day);
  return {
    main: main.length > 0 ? main : [none],
    extraPlans: (extra?.extraPlans ?? []).flatMap((plan) => {
      const { periods, period } = own(plan);
      const split = lineAsPlan(person, plan);
      if (wasChanged(split, plan)) return paid ? [] : joined(finalPlanLines(split, undefined, end));
      return { planId: plan.plan_id, price: extraPlanAmount(plan), planLine: plan.plan_name, planAmount: Math.round(extraPlanAmount(plan) * periods), planTaxIncluded: plan.tax_included !== 0, planTaxPercent: plan.tax_percent, period };
    }),
    charges: charges.flatMap<DatedCharge>((charge) => {
      if (charge.frequency === "once") return { ...charge, activated_on: charge.activated_on || person.installation_date };
      const split = lineAsPlan(person, charge);
      if (wasChanged(split, charge)) return paid ? [] : joined(finalPlanLines(split, undefined, end)).map((line) => chargeLine(charge, line));
      const { periods, period } = own(charge);
      return { ...charge, amount: Math.round(charge.amount * periods), period };
    }),
    // A fixed amount off every bill is for a whole period, so it is shared out in the same way.
    discounts: (extra?.discounts ?? []).map((discount) =>
      discount.mode === "percent" || discount.frequency === "once" ? discount : { ...discount, value: Math.round(discount.value * share) },
    ),
  };
}

type DatedCharge = BillCharge & { period?: Period };

/** The days of a recurring charge at one price. */
function chargeLine(charge: BillCharge, line: PlanLine) {
  return { ...charge, label: line.planLine, amount: line.planAmount, taxIncluded: line.planTaxIncluded, taxPercent: line.planTaxPercent, period: line.period };
}

export function invoiceFor(
  person: BillPerson,
  charges: Parameters<typeof subscriberBill>[0]["charges"],
  extra?: { planLine?: string; discounts?: BillDiscount[]; extraPlans?: StoredExtraPlan[] },
) {
  const billed = person.plan_frequency === "once" && person.plan_billed;
  const taxes = { invoiceTaxIncluded: person.invoice_tax_included !== 0, invoiceTaxPercent: person.invoice_tax_percent, gst: showsGst(person.isp_gstin) };
  if (person.left_on) {
    const { main: [first, ...others], ...final } = finalParts(person, charges, extra, person.left_used || person.left_on);
    return subscriberBill({ ...first, ...final, planAmount: billed ? 0 : first.planAmount, extraPlans: [...others, ...final.extraPlans], ...taxes });
  }
  const [main, ...rest] = mainPlanLines(person, extra?.planLine);
  const extraPlans = (extra?.extraPlans ?? []).flatMap((plan) => {
      const periods = linePeriods(person, plan);
      if (periods === 0) return [];
      const split = lineAsPlan(person, plan);
      if (wasChanged(split, plan)) return linePlanLines(split, periods);
      return {
        price: extraPlanAmount(plan),
        planId: plan.plan_id,
        planLine: periodName(plan.plan_name, plan.bill_cycle, periods),
        planAmount: extraPlanAmount(plan) * periods,
        planTaxIncluded: plan.tax_included !== 0,
        planTaxPercent: plan.tax_percent,
        period: linePeriod(person, plan, periods),
      };
    });
  return subscriberBill({
    ...main,
    planAmount: billed ? 0 : main.planAmount,
    extraPlans: [...(billed ? [] : rest), ...extraPlans],
    charges: charges.flatMap<DatedCharge>((charge) => {
      const periods = linePeriods(person, charge);
      if (periods === 0) return [];
      const split = charge.frequency === "once" ? null : lineAsPlan(person, charge);
      if (split && wasChanged(split, charge)) return linePlanLines(split, periods).map((line) => chargeLine(charge, line));
      return {
        ...charge,
        label: periodName(charge.label, charge.bill_cycle ?? "", periods),
        amount: charge.amount * periods,
        activated_on: charge.activated_on || person.installation_date,
        period: charge.frequency === "once" ? undefined : linePeriod(person, charge, periods),
      };
    }),
    discounts: extra?.discounts,
    ...taxes,
  });
}

export type ExtraPlanInput = {
  planId: number;
  customName: string;
  billCycle: string;
  amount: number;
  taxIncluded: boolean;
  taxPercent: number;
};

export function readPlanLines(formData: FormData):
  | { ok: true; cycle: string; amount: number; customName: string; plans: ExtraPlanInput[] }
  | { ok: false; error: string } {
  const ids = formData.getAll("plan_id").map(String);
  const customNames = formData.getAll("plan_custom_name").map((value) => String(value).trim());
  const cycles = formData.getAll("plan_cycle").map(String);
  const amounts = formData.getAll("plan_amount").map(String);
  const taxes = formData.getAll("plan_tax").map(String);
  const percents = formData.getAll("plan_tax_percent").map(String);
  if (ids.length === 0) return { ok: false, error: "Choose an internet plan." };
  if (ids.length > 8) return { ok: false, error: "Add up to 8 plans." };
  if (
    ids.length !== customNames.length ||
    ids.length !== cycles.length ||
    ids.length !== amounts.length ||
    ids.length !== taxes.length ||
    ids.length !== percents.length
  ) {
    return { ok: false, error: "Each internet plan needs a frequency, an amount, and a tax." };
  }
  const parsed: ExtraPlanInput[] = [];
  for (let i = 0; i < ids.length; i += 1) {
    const custom = ids[i] === "__custom__";
    const planId = custom ? 0 : Number(ids[i]);
    if (!custom && (!Number.isInteger(planId) || planId <= 0)) return { ok: false, error: "Choose an internet plan on each line." };
    if (custom && (customNames[i].length < 2 || customNames[i].length > 40)) {
      return { ok: false, error: "Name each custom internet plan in a few words." };
    }
    if (!isBillCycle(cycles[i])) return { ok: false, error: "Choose a frequency on each internet plan." };
    const amount = Number(amounts[i]);
    if (!Number.isInteger(amount) || amount <= 0) return { ok: false, error: "Enter each internet plan amount in whole rupees." };
    const tax = readBillTax(taxes[i], percents[i]);
    if (!tax.ok) return { ok: false, error: "Plan tax is a percent, or included when the plan amount already has tax." };
    parsed.push({
      planId,
      customName: custom ? customNames[i] : "",
      billCycle: cycles[i],
      amount,
      taxIncluded: tax.taxIncluded,
      taxPercent: tax.taxPercent,
    });
  }
  const [primary, ...plans] = parsed;
  return { ok: true, cycle: primary.billCycle, amount: primary.amount, customName: primary.customName, plans };
}

export function readBillSettings(formData: FormData):
  | {
      ok: true;
      planFrequency: ChargeFrequency;
      planTaxIncluded: boolean;
      planTaxPercent: number;
      invoiceTaxIncluded: boolean;
      invoiceTaxPercent: number;
    }
  | { ok: false; error: string } {
  const frequency = String(formData.get("plan_frequency") ?? "recurring");
  if (frequency !== "once" && frequency !== "recurring") {
    return { ok: false, error: "Choose one-time or recurring for the plan." };
  }
  const planTax = readBillTax(String(formData.get("plan_tax") ?? "included"), String(formData.get("plan_tax_percent") ?? ""));
  if (!planTax.ok) return { ok: false, error: "Plan tax is a percent, or included when the plan amount already has tax." };
  const invoiceTax = readBillTax(String(formData.get("invoice_tax") ?? "included"), String(formData.get("invoice_tax_percent") ?? ""));
  if (!invoiceTax.ok) {
    return { ok: false, error: "Invoice tax is a percent, or included when nothing extra should be added to the invoice." };
  }
  return {
    ok: true,
    planFrequency: frequency,
    planTaxIncluded: planTax.taxIncluded,
    planTaxPercent: planTax.taxPercent,
    invoiceTaxIncluded: invoiceTax.taxIncluded,
    invoiceTaxPercent: invoiceTax.taxIncluded ? 18 : invoiceTax.taxPercent,
  };
}

export function billTaxNote(tax: InvoiceTotals) {
  if (tax.taxes.length === 0) return "";
  const rates = tax.taxes.map((item) => `CGST ${item.rate / 2}% and SGST ${item.rate / 2}%`).join(", plus ");
  return ` The amount due has its tax in it: ${rates}.`;
}

export type ImportChargeFields = {
  routerAmount: string;
  routerFrequency: string;
  routerTax: string;
  installationAmount: string;
  installationFrequency: string;
  installationTax: string;
  serviceAmount: string;
  serviceFrequency: string;
  serviceTax: string;
  otherCharge: string;
  otherAmount: string;
  otherFrequency: string;
  otherTax: string;
};

export function chargesFromImport(row: ImportChargeFields): { ok: true; charges: ChargeInput[] } | { ok: false; error: string } {
  const slots: { kind: ChargeKind; label: string; amount: string; frequency: string; tax: string }[] = [
    { kind: "router", label: "Router charge", amount: row.routerAmount, frequency: row.routerFrequency, tax: row.routerTax },
    { kind: "installation", label: "Installation charge", amount: row.installationAmount, frequency: row.installationFrequency, tax: row.installationTax },
    { kind: "service", label: "Service charge", amount: row.serviceAmount, frequency: row.serviceFrequency, tax: row.serviceTax },
    { kind: "other", label: row.otherCharge.trim(), amount: row.otherAmount, frequency: row.otherFrequency, tax: row.otherTax },
  ];
  const charges: ChargeInput[] = [];
  for (const slot of slots) {
    const unnamed = slot.kind === "other" && blankChargeAmount(slot.label);
    if (blankChargeAmount(slot.amount) && blankChargeAmount(slot.frequency) && blankChargeAmount(slot.tax) && unnamed) continue;
    if (blankChargeAmount(slot.amount)) {
      return { ok: false, error: `${slot.kind === "other" ? "Other charge" : slot.label} needs an amount, or leave the whole charge blank.` };
    }
    const amount = Number(slot.amount.replace(/[₹,\s]/g, ""));
    if (!Number.isInteger(amount) || amount <= 0) {
      return { ok: false, error: "Charge amounts are whole rupees. Leave a charge blank, NULL, or NA to skip it." };
    }
    const frequency = parseChargeFrequency(slot.frequency);
    if (frequency === "invalid") return { ok: false, error: "Charge frequency is one-time or recurring. Leave it blank for one-time." };
    const tax = parseChargeTax(slot.tax);
    if (!tax.ok) return { ok: false, error: "Charge tax is a percent such as 18, or included, blank, NULL, or NA." };
    if (slot.kind === "other" && slot.label && (slot.label.length < 2 || slot.label.length > 40)) {
      return { ok: false, error: "Name the other charge, or leave it blank." };
    }
    charges.push({
      kind: slot.kind,
      label: slot.kind === "other" ? slot.label || "Other charge" : slot.label,
      frequency: frequency === "blank" ? "once" : frequency,
      billCycle: "",
      amount,
      taxIncluded: tax.taxIncluded,
      taxPercent: tax.taxPercent,
    });
  }
  return { ok: true, charges };
}
