export const INDIAN_STATES = [
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chhattisgarh",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
  "Andaman and Nicobar Islands",
  "Chandigarh",
  "Dadra and Nagar Haveli and Daman and Diu",
  "Delhi",
  "Jammu and Kashmir",
  "Ladakh",
  "Lakshadweep",
  "Puducherry",
];

const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

const BELOW_20 = [
  "",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

export function cleanGstin(value: string) {
  return value.replace(/\s+/g, "").toUpperCase();
}

export function isGstin(value: string) {
  return value === "" || GSTIN.test(value);
}

/** Only a business registered for GST may show it. `null` is a payment from before its ISP's GSTIN was kept, which stays as it was. */
export function showsGst(gstin: string | null | undefined) {
  return gstin == null || (gstin !== "" && isGstin(gstin));
}

/** How the PIN code directory and older lists write some states. */
const OTHER_STATE_NAMES: Record<string, string> = {
  "andaman and nicobar": "Andaman and Nicobar Islands",
  chattisgarh: "Chhattisgarh",
  chhatisgarh: "Chhattisgarh",
  "dadra and nagar haveli": "Dadra and Nagar Haveli and Daman and Diu",
  "daman and diu": "Dadra and Nagar Haveli and Daman and Diu",
  "new delhi": "Delhi",
  "nct of delhi": "Delhi",
  orissa: "Odisha",
  pondicherry: "Puducherry",
  tamilnadu: "Tamil Nadu",
  telengana: "Telangana",
  uttaranchal: "Uttarakhand",
};

/** The state as the app writes it, or nothing when it is not one. */
export function stateFrom(text: string) {
  const plain = text.toLowerCase().replace(/&/g, " and ").replace(/\s+/g, " ").trim();
  return INDIAN_STATES.find((state) => state.toLowerCase() === plain) ?? OTHER_STATE_NAMES[plain] ?? "";
}

export function isIndianState(value: string) {
  return value === "" || INDIAN_STATES.includes(value);
}

function below100(n: number) {
  if (n < 20) return BELOW_20[n];
  const ten = Math.floor(n / 10);
  const one = n % 10;
  return one ? `${TENS[ten]}-${BELOW_20[one]}` : TENS[ten];
}

function below1000(n: number) {
  if (n < 100) return below100(n);
  const hundred = Math.floor(n / 100);
  const rest = n % 100;
  return rest ? `${BELOW_20[hundred]} hundred ${below100(rest)}` : `${BELOW_20[hundred]} hundred`;
}

export function inrWords(amount: number) {
  const n = Math.round(amount);
  if (n === 0) return "Zero rupees only";
  const crore = Math.floor(n / 10_000_000);
  const lakh = Math.floor((n % 10_000_000) / 100_000);
  const thousand = Math.floor((n % 100_000) / 1000);
  const rest = n % 1000;
  const parts: string[] = [];
  if (crore) parts.push(`${below1000(crore)} crore`);
  if (lakh) parts.push(`${below100(lakh)} lakh`);
  if (thousand) parts.push(`${below1000(thousand)} thousand`);
  if (rest) parts.push(below1000(rest));
  const text = parts.join(" ");
  return `Rupees ${text.charAt(0).toUpperCase()}${text.slice(1)} only`;
}

export function paise(amount: number) {
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

export function gstOnTop(taxable: number) {
  const cgst = paise((taxable * 9) / 100);
  const sgst = cgst;
  const tax = paise(cgst + sgst);
  return { taxable: paise(taxable), tax, cgst, sgst, igst: tax, total: paise(taxable + tax) };
}

/** 18% GST added on top of a Zignal desk fee. Amounts are whole rupees. */
export function gstAdded(fee: number) {
  const taxable = Math.max(0, Math.round(fee));
  const tax = Math.round((taxable * 18) / 100);
  const cgst = Math.floor(tax / 2);
  const sgst = tax - cgst;
  return { taxable, tax, cgst, sgst, igst: tax, total: taxable + tax };
}

export function priceAndTax(amount: number, included: boolean, percent: number, label: string) {
  const rate = percent > 0 ? percent : 18;
  const halfText = String(rate / 2);
  if (amount <= 0 || rate <= 0) return { price: paise(amount), taxLines: [] as { description: string; amount: number }[] };
  const split = included ? gstIncluded(amount, rate) : gstOnRate(amount, rate);
  return {
    price: split.taxable,
    taxLines: [
      { description: `CGST ${halfText}% on ${label}`, amount: split.cgst },
      { description: `SGST ${halfText}% on ${label}`, amount: split.sgst },
    ].filter((line) => line.amount !== 0),
  };
}

function gstOnRate(amount: number, rate: number) {
  const cgst = paise((amount * (rate / 2)) / 100);
  const sgst = cgst;
  const tax = paise(cgst + sgst);
  return { taxable: paise(amount), tax, cgst, sgst, igst: tax, total: paise(amount + tax) };
}

export function addGstLines(base: number, label: string) {
  return priceAndTax(base, false, 18, label).taxLines;
}

/** A line of a bill. A tax line also keeps its rate and what it was worked out on, so a closed invoice shows the same tax. A part payment keeps the tax inside it in `taxes`. */
export type BillLine = { description: string; amount: number; gst?: { rate: number; taxable: number }; taxes?: InvoiceTotals["taxes"];
  /** After a correction: rupees the bill still needed from this part payment, and the charge that asks for them on a later bill. */
  short?: number;
  charge?: number;
};

export type InvoiceTotals = {
  subtotal: number;
  taxes: { rate: number; cgst: number; sgst: number }[];
  grand: number;
};

/** Splits a bill into its price and its tax, by rate. `added` is tax on top of a price. `inclusive` already has its tax inside. */
export function invoiceTotals(added: { rate: number; taxable: number; tax: number }[], inclusive: number, rate = 18): InvoiceTotals {
  const byRate = new Map<number, { rate: number; cgst: number; sgst: number }>();
  let subtotal = 0;
  let grand = 0;
  const put = (at: number, taxable: number, tax: number) => {
    const row = byRate.get(at) ?? { rate: at, cgst: 0, sgst: 0 };
    row.cgst = paise(row.cgst + tax / 2);
    row.sgst = row.cgst;
    byRate.set(at, row);
    subtotal += taxable;
    grand += taxable + tax;
  };
  for (const item of added) put(item.rate, item.taxable, item.tax);
  if (inclusive > 0) {
    const split = gstIncluded(inclusive, rate);
    put(rate > 0 ? rate : 18, split.taxable, split.tax);
  }
  return { subtotal: paise(subtotal), taxes: [...byRate.values()].sort((a, b) => b.rate - a.rate), grand: paise(grand) };
}

/** The totals of a bill from an ISP that is not registered for GST. */
export function plainTotals(amount: number): InvoiceTotals {
  return { subtotal: paise(amount), taxes: [], grand: paise(amount) };
}

/** The line on a closing payment that takes off the part payments made before it. */
export const RECEIVED_EARLIER = "Part payments received earlier";

/** The line for money above the bill. It waits for later bills, so it is not part of this one. */
export const PAID_AHEAD = "Paid in advance for later bills";

/** The lines that take off what a corrected payment did not bring in. */
export const BALANCE_WAIVED = "Rest of the bill, waived";
export const BALANCE_MOVED = "Rest of the bill, moved to a later one";

/** The method on a ₹0 payment that closed a bill with money received earlier. */
export const ADVANCE_METHOD = "Advance";

const TAX_ROW = /^(tax |cgst |sgst |igst )/i;

export function closedInvoiceView(raw: string | undefined, paid: number, gst = true) {
  let stored: BillLine[] = [];
  try {
    const parsed = JSON.parse(raw || "[]") as Partial<BillLine>[];
    if (Array.isArray(parsed)) {
      stored = parsed.filter((line) => line.description && Number.isInteger(line.amount)) as BillLine[];
    }
  } catch {
    stored = [];
  }
  // The invoice is for the whole bill, so its tax is worked out before the earlier part payments come off.
  const received = -stored.filter((line) => line.description === RECEIVED_EARLIER).reduce((sum, line) => sum + line.amount, 0);
  const ahead = stored.filter((line) => line.description === PAID_AHEAD).reduce((sum, line) => sum + line.amount, 0);
  stored = stored.filter((line) => line.description !== RECEIVED_EARLIER && line.description !== PAID_AHEAD);
  const amount = paid + received - ahead;
  const source = stored.length > 0 ? stored : [{ description: "Payment", amount }];

  if (!gst) return { lines: source, received, ahead, tax: plainTotals(amount) };
  const added = source.flatMap((line) => (line.gst ? [{ ...line.gst, tax: line.amount }] : []));
  if (added.length > 0) {
    const taxed = added.reduce((sum, item) => sum + item.taxable + item.tax, 0);
    // A promo comes off the total, tax and all, so it can leave less than the taxed lines came to.
    const share = Math.min(1, amount / taxed);
    const scaled = added.map((item) => ({ rate: item.rate, taxable: item.taxable * share, tax: item.tax * share }));
    return { lines: source, received, ahead, tax: invoiceTotals(scaled, paise(Math.max(0, amount - taxed))) };
  }

  // Payments from before tax lines were kept: a payment above its lines means 18% was added.
  const lines = source.filter((line) => !TAX_ROW.test(line.description));
  const goods = lines.length > 0 ? lines : [{ description: "Payment", amount }];
  const goodsSum = goods.reduce((sum, line) => sum + line.amount, 0);
  if (amount > goodsSum) {
    const onTop = gstOnRate(goodsSum, 18);
    return { lines: goods, received, ahead, tax: invoiceTotals([{ rate: 18, taxable: onTop.taxable, tax: onTop.tax }], 0) };
  }
  return { lines: goods, received, ahead, tax: invoiceTotals([], amount) };
}

export function gstIncluded(total: number, rate = 18) {
  const half = (rate > 0 ? rate : 18) / 2;
  const cgst = paise((total * half) / (100 + (rate > 0 ? rate : 18)));
  const sgst = cgst;
  const tax = paise(cgst + sgst);
  const taxable = paise(total - tax);
  return { taxable, tax, cgst, sgst, igst: tax, total: paise(total) };
}

export function gstMode(sellerState: string, buyerState: string): "cgst" | "igst" {
  if (sellerState && buyerState && sellerState !== buyerState) return "igst";
  return "cgst";
}
