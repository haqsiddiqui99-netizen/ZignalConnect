import { many, one, run } from "@/lib/db";
import { CATALOG, isProductPlan } from "@/lib/entitlements";
import { formatDate, formatInr, formatStamp, nowStamp, todayISO } from "@/lib/format";
import { getPlatformProfile, getProvider, getUsage, trialStatus } from "@/lib/queries";
import { PAID_AHEAD, RECEIVED_EARLIER, closedInvoiceView, gstAdded, gstIncluded, gstMode, paise, showsGst, type BillLine } from "@/lib/tax";
import type { ReceiptDoc } from "@/components/receipt-sheet";

export type DeskCharge = {
  id: number;
  provider_id: number;
  provider_name: string;
  period: string;
  plan_label: string;
  total: number;
  paid_at: string;
  method: string;
  reference: string;
};

type Party = {
  name: string;
  address: string;
  city: string;
  state: string;
  country?: string;
  phone: string;
  gstin: string;
  email?: string;
};

function partyLines(party: Party) {
  const place = [party.city, party.state, party.country].filter(Boolean).join(", ");
  const lines = [party.address, place, party.phone, party.email ?? ""].filter(Boolean);
  lines.push(party.gstin ? `GSTIN ${party.gstin}` : "GSTIN not registered");
  return lines;
}

function logoMark(letter: string, name: string) {
  const mark = letter.trim().slice(0, 2).toUpperCase();
  return mark || name.trim().slice(0, 1).toUpperCase() || "Z";
}

function receiptNumber(prefix: "SR" | "DR", id: number) {
  return `${prefix}-${String(id).padStart(5, "0")}`;
}

function monthYear(period: string) {
  const [y, m] = period.split("-").map(Number);
  return new Date(y, (m || 1) - 1, 1).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
}

type IncomeRow = {
  id: number;
  amount: number;
  method: string;
  reference: string;
  paid_at: string;
  period_start: string;
  period_end: string;
  note: string;
  kind: string;
  receipt_snapshot: string;
  line_items: string;
  receipt_no: string;
  seller_gstin: string | null;
  user_id: number;
  customer_name: string;
  email: string;
  mobile: string;
  address: string;
  city: string;
  pincode: string;
  state: string;
  country: string;
  plan_name: string;
  provider_id: number;
  isp_name: string;
  gstin: string;
  isp_address: string;
  isp_city: string;
  isp_state: string;
  isp_country: string;
  support_phone: string;
  logo_letter: string;
};

function storedLines(row: IncomeRow) {
  if (!row.line_items) return [] as BillLine[];
  try {
    const parsed = JSON.parse(row.line_items) as Partial<BillLine>[];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((line) => line.description && Number.isInteger(line.amount) && (line.amount as number) !== 0) as BillLine[];
  } catch {
    return [];
  }
}

/** This receipt is only for the balance. The earlier part payments have their own, and the closed invoice has the full breakdown. */
function balanceLine(stored: BillLine[], paid: number, received: number) {
  const ahead = stored.find((line) => line.description === PAID_AHEAD)?.amount ?? 0;
  const items = stored.filter((line) => line.amount > 0 && !line.gst && line.description !== PAID_AHEAD).map((line) => line.description).join("; ");
  const balance = {
    description: `Balance of ${formatInr(paid + received - ahead)} bill, after ${formatInr(received)} received earlier: ${items}`,
    sac: "998422",
    amount: paid - ahead,
  };
  return ahead > 0 ? [balance, { description: PAID_AHEAD, sac: "998422", amount: ahead }] : [balance];
}

/** The tax in this payment, by rate, when the bill kept its tax lines. A balance carries its share of the whole bill's tax. */
function keptTax(row: IncomeRow, stored: BillLine[], received: number) {
  if (!stored.some((line) => line.gst)) return null;
  const view = closedInvoiceView(row.line_items, row.amount);
  const toBill = row.amount - view.ahead;
  const share = toBill / (toBill + received);
  const round = (value: number) => Math.round(value * 100) / 100;
  const taxes = view.tax.taxes.map((tax) => ({ rate: tax.rate, cgst: round(tax.cgst * share), sgst: round(tax.sgst * share) }));
  if (view.ahead > 0 && taxes[0]) {
    // Money paid in advance has its tax inside it, at this bill's main rate.
    const inside = gstIncluded(view.ahead, taxes[0].rate);
    taxes[0] = { rate: taxes[0].rate, cgst: round(taxes[0].cgst + inside.cgst), sgst: round(taxes[0].sgst + inside.sgst) };
  }
  return { taxes, taxable: round(row.amount - taxes.reduce((sum, tax) => sum + tax.cgst + tax.sgst, 0)) };
}

/** The tax in a part payment, as it was worked out on the open bill. The amount may have been corrected since. */
function partTax(row: IncomeRow, part: BillLine | undefined) {
  if (row.kind !== "partial" || !part?.taxes) return null;
  const share = row.amount / part.amount;
  const taxes = part.taxes.map((tax) => ({ rate: tax.rate, cgst: paise(tax.cgst * share), sgst: paise(tax.sgst * share) }));
  return { taxes, taxable: paise(row.amount - taxes.reduce((sum, tax) => sum + tax.cgst + tax.sgst, 0)) };
}

function buildIncome(row: IncomeRow): ReceiptDoc {
  const partial = row.kind === "partial" ? "Partial payment toward " : "";
  const kept = storedLines(row);
  const gst = showsGst(row.seller_gstin);
  const gstin = row.seller_gstin ?? row.gstin;
  const part = partTax(row, kept[0]);
  const stored = row.kind === "partial" ? [] : kept;
  const received = -stored.filter((line) => line.description === RECEIVED_EARLIER).reduce((sum, line) => sum + line.amount, 0);
  const lines =
    received > 0
      ? balanceLine(stored, row.amount, received)
      : stored.length > 0
      ? stored.map((line) => ({ description: line.description, sac: line.gst ? "" : "998422", amount: line.amount }))
      : [
          {
            description: `${partial}${row.plan_name}, ${formatDate(row.period_start)} to ${formatDate(row.period_end)}`,
            sac: "998422",
            amount: part ? part.taxable : row.amount,
          },
        ];
  const seller: Party = {
    name: row.isp_name,
    address: row.isp_address,
    city: row.isp_city,
    state: row.isp_state,
    country: row.isp_country,
    phone: row.support_phone,
    gstin: gst ? gstin : "",
  };
  return {
    title: "Payment receipt",
    status: "Paid",
    number: row.receipt_no || receiptNumber("SR", row.id),
    when: formatStamp(row.paid_at),
    logo: logoMark(row.logo_letter, row.isp_name),
    showLogo: true,
    sellerName: seller.name,
    sellerLines: partyLines(seller),
    buyerName: row.customer_name,
    buyerLines: [row.address, [row.city, row.state, row.pincode].filter(Boolean).join(", "), row.country, row.mobile, row.email].filter(Boolean),
    place: row.isp_state || row.isp_city || row.city || "Not set",
    lines,
    taxable: row.amount,
    cgst: 0,
    sgst: 0,
    igst: 0,
    total: row.amount,
    gstMode: "none",
    // An empty `taxes` says there is none. Without it, the sheet works out the GST inside the total.
    ...(gst ? (part ?? keptTax(row, stored, received)) : { taxes: [], taxable: row.amount }),
    method: row.method,
    reference: row.reference,
    period: `${formatDate(row.period_start)} to ${formatDate(row.period_end)}`,
    note: row.note,
  };
}

/** The receipt of a cancelled payment, as it was printed, with its status changed. */
function cancelledDocument(paymentId: number, viewer: { role: "admin" | "customer"; providerId: number; uid: number }) {
  const row = one<{ receipt: string; user_id: number; provider_id: number }>(
    `SELECT x.receipt, u.id AS user_id, u.provider_id
     FROM cancelled_payments x JOIN customers c ON c.id = x.customer_id JOIN users u ON u.id = c.user_id
     WHERE x.id = ?`,
    paymentId,
  );
  if (!row) return null;
  const allowed = viewer.role === "admin" ? viewer.providerId === row.provider_id : viewer.uid === row.user_id;
  return allowed ? (JSON.parse(row.receipt) as ReceiptDoc) : null;
}

export function incomeDocument(paymentId: number, viewer: { role: "admin" | "customer"; providerId: number; uid: number }) {
  const row = one<IncomeRow>(
    `SELECT pay.id, pay.amount, pay.method, pay.reference, pay.paid_at, pay.period_start, pay.period_end,
            pay.note, pay.kind, pay.receipt_snapshot, pay.line_items, pay.receipt_no, pay.seller_gstin, u.id AS user_id, u.name AS customer_name, u.email,
            c.mobile, c.address, c.city, c.pincode, c.state, c.country, p.name AS plan_name, pr.id AS provider_id, pr.name AS isp_name,
            pr.gstin, pr.address AS isp_address, pr.city AS isp_city, pr.state AS isp_state, pr.country AS isp_country,
            pr.support_phone, pr.logo_letter
     FROM payments pay
     JOIN customers c ON c.id = pay.customer_id
     JOIN users u ON u.id = c.user_id
     JOIN plans p ON p.id = c.plan_id
     JOIN providers pr ON pr.id = u.provider_id
     WHERE pay.id = ?`,
    paymentId,
  );
  if (!row) return cancelledDocument(paymentId, viewer);
  const allowed = viewer.role === "admin" ? viewer.providerId === row.provider_id : viewer.uid === row.user_id;
  if (!allowed) return null;
  if (row.receipt_snapshot) {
    try {
      const saved = JSON.parse(row.receipt_snapshot) as ReceiptDoc;
      saved.showLogo = true;
      saved.logo = saved.logo || logoMark(row.logo_letter, row.isp_name);
      return saved;
    } catch {
      /* rebuild a damaged snapshot */
    }
  }
  const doc = buildIncome(row);
  run("UPDATE payments SET receipt_snapshot = ? WHERE id = ?", JSON.stringify(doc), row.id);
  return doc;
}

type DeskRow = {
  id: number;
  provider_id: number;
  period: string;
  plan_label: string;
  plan_amount: number;
  overage_amount: number;
  taxable: number;
  tax: number;
  total: number;
  gst_mode: "none" | "cgst" | "igst";
  seller_name: string;
  seller_gstin: string;
  seller_address: string;
  seller_city: string;
  seller_state: string;
  seller_phone: string;
  seller_email: string;
  buyer_name: string;
  buyer_gstin: string;
  buyer_address: string;
  buyer_city: string;
  buyer_state: string;
  buyer_phone: string;
  method: string;
  reference: string;
  paid_at: string;
  issued_at: string;
  unbilled_overage: number;
  unbilled_carried: number;
  prior_overage: number;
  prior_period: string;
  staff_overage_amount: number;
  prior_staff_overage: number;
};

type DeskBillRow = {
  id: number;
  paid_at: string;
  overage_amount: number;
  unbilled_overage: number;
  unbilled_carried: number;
  prior_overage: number;
  prior_period: string;
  staff_overage_amount: number;
  unbilled_staff: number;
  prior_staff_overage: number;
  period: string;
};

function previousPeriod(period: string) {
  const [year, month] = period.split("-").map(Number);
  const date = new Date(year, month - 2, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function deskPayment(providerId: number, period: string) {
  return one<DeskBillRow>(
    `SELECT id, paid_at, overage_amount, unbilled_overage, unbilled_carried, prior_overage, prior_period,
            staff_overage_amount, unbilled_staff, prior_staff_overage, period
     FROM desk_payments WHERE provider_id = ? AND period = ?`,
    providerId,
    period,
  );
}

function buildDesk(row: DeskRow): ReceiptDoc {
  const paid = Boolean(row.paid_at);
  const month = monthYear(row.period);
  const lines = [{ description: `${row.plan_label} desk for ${month}`, sac: "998315", amount: row.plan_amount }];
  if (row.prior_overage > 0) {
    const priorMonth = monthYear(row.prior_period || previousPeriod(row.period));
    lines.push({ description: `Subscriber overflow for ${priorMonth}`, sac: "998315", amount: row.prior_overage });
  }
  if (row.overage_amount > 0) {
    lines.push({ description: `Subscriber overflow for ${month}`, sac: "998315", amount: row.overage_amount });
  }
  if (row.prior_staff_overage > 0) {
    const priorMonth = monthYear(row.prior_period || previousPeriod(row.period));
    lines.push({ description: `Staff overflow for ${priorMonth}`, sac: "998315", amount: row.prior_staff_overage });
  }
  if (row.staff_overage_amount > 0) {
    lines.push({ description: `Staff overflow for ${month}`, sac: "998315", amount: row.staff_overage_amount });
  }
  const goods = lines.reduce((sum, line) => sum + line.amount, 0);
  const onTop = row.gst_mode !== "none" && row.tax > 0 && row.total > goods;
  const included = onTop
    ? { taxable: row.taxable || goods, tax: row.tax, cgst: Math.floor(row.tax / 2), sgst: row.tax - Math.floor(row.tax / 2) }
    : gstIncluded(row.total);
  const cgst = row.gst_mode === "cgst" ? included.cgst : 0;
  return {
    title: paid ? "Payment receipt" : row.gst_mode === "none" ? "Invoice" : "Tax invoice",
    status: paid ? "Paid" : "Not collected",
    number: receiptNumber("DR", row.id),
    when: formatStamp(paid ? row.paid_at : row.issued_at),
    logo: "Z",
    showLogo: true,
    sellerName: row.seller_name,
    sellerLines: partyLines({
      name: row.seller_name,
      address: row.seller_address,
      city: row.seller_city,
      state: row.seller_state,
      phone: row.seller_phone,
      gstin: row.seller_gstin,
      email: row.seller_email,
    }),
    buyerName: row.buyer_name,
    buyerLines: partyLines({
      name: row.buyer_name,
      address: row.buyer_address,
      city: row.buyer_city,
      state: row.buyer_state,
      phone: row.buyer_phone,
      gstin: row.buyer_gstin,
    }),
    place: row.buyer_state || row.seller_state || "Not set",
    lines,
    taxable: row.gst_mode === "none" ? row.taxable : included.taxable,
    cgst,
    sgst: row.gst_mode === "cgst" ? included.sgst : 0,
    igst: row.gst_mode === "igst" ? included.tax : 0,
    total: row.total,
    gstMode: row.gst_mode,
    ...(row.gst_mode === "none" ? { taxes: [], taxable: row.total } : {}),
    method: row.method,
    reference: row.reference,
    period: month,
    note: paid ? "" : "The monthly desk fee is on this ledger. A card charge is not connected.",
  };
}

export function deskDocument(id: number, viewer: { kind: "operator" } | { kind: "desk"; role: "admin"; providerId: number }) {
  const row = one<DeskRow>("SELECT * FROM desk_payments WHERE id = ?", id);
  if (!row) return null;
  if (viewer.kind === "desk" && viewer.providerId !== row.provider_id) return null;
  return buildDesk(row);
}

export function listDeskCharges(providerId?: number) {
  return many<DeskCharge>(
    `SELECT d.id, d.provider_id, pr.name AS provider_name, d.period, d.plan_label, d.total, d.paid_at, d.method, d.reference
     FROM desk_payments d
     JOIN providers pr ON pr.id = d.provider_id
     ${providerId ? "WHERE d.provider_id = ?" : ""}
     ORDER BY d.period DESC, pr.name`,
    ...(providerId ? [providerId] : []),
  );
}

function priorOverflow(providerId: number, period: string) {
  const previous = deskPayment(providerId, previousPeriod(period));
  if (!previous?.paid_at || previous.unbilled_carried) return null;
  if (previous.unbilled_overage <= 0 && previous.unbilled_staff <= 0) return null;
  return previous;
}

function writeOpenDeskCharge(
  provider: NonNullable<ReturnType<typeof getProvider>>,
  existing: DeskBillRow | undefined,
  currentOverage: number,
  currentStaff: number,
) {
  const plan = provider.product_plan && isProductPlan(provider.product_plan) ? provider.product_plan : "pro";
  const catalog = CATALOG[plan];
  const period = todayISO().slice(0, 7);
  const brought = priorOverflow(provider.id, period);
  const priorOverage = existing && existing.prior_overage > 0 ? existing.prior_overage : (brought?.unbilled_overage ?? 0);
  const priorStaff = existing && existing.prior_staff_overage > 0 ? existing.prior_staff_overage : (brought?.unbilled_staff ?? 0);
  const priorPeriod = existing?.prior_period ? existing.prior_period : (brought?.period ?? "");
  const gross = catalog.price + currentOverage + priorOverage + currentStaff + priorStaff;
  const seller = getPlatformProfile();
  const charged = seller.gstin ? gstAdded(gross) : { taxable: gross, tax: 0, total: gross };
  const mode = seller.gstin ? gstMode(seller.state, provider.state) : "none";
  const values = [
    catalog.label,
    catalog.price,
    currentOverage,
    priorOverage,
    priorPeriod,
    currentStaff,
    priorStaff,
    charged.taxable,
    charged.tax,
    charged.total,
    mode,
    seller.legal_name,
    seller.gstin,
    seller.address,
    seller.city,
    seller.state,
    seller.phone,
    seller.email,
    provider.name,
    provider.gstin,
    provider.address,
    provider.city,
    provider.state,
    provider.support_phone,
  ];
  let saved = true;
  if (existing) {
    run(
      `UPDATE desk_payments SET
        plan_label = ?, plan_amount = ?, overage_amount = ?, prior_overage = ?, prior_period = ?,
        staff_overage_amount = ?, prior_staff_overage = ?,
        taxable = ?, tax = ?, total = ?, gst_mode = ?,
        seller_name = ?, seller_gstin = ?, seller_address = ?, seller_city = ?, seller_state = ?, seller_phone = ?, seller_email = ?,
        buyer_name = ?, buyer_gstin = ?, buyer_address = ?, buyer_city = ?, buyer_state = ?, buyer_phone = ?
       WHERE id = ? AND paid_at = ''`,
      ...values,
      existing.id,
    );
  } else {
    try {
      run(
        `INSERT INTO desk_payments (
          provider_id, period, plan_label, plan_amount, overage_amount, prior_overage, prior_period,
          staff_overage_amount, prior_staff_overage,
          taxable, tax, total, gst_mode,
          seller_name, seller_gstin, seller_address, seller_city, seller_state, seller_phone, seller_email,
          buyer_name, buyer_gstin, buyer_address, buyer_city, buyer_state, buyer_phone, issued_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        provider.id,
        period,
        ...values,
        nowStamp(),
      );
    } catch {
      saved = false;
    }
  }
  const carriedSubscriber = priorOverage > 0 && !(existing && existing.prior_overage > 0);
  const carriedStaff = priorStaff > 0 && !(existing && existing.prior_staff_overage > 0);
  if (saved && brought && (carriedSubscriber || carriedStaff)) {
    run("UPDATE desk_payments SET unbilled_carried = 1 WHERE id = ? AND unbilled_carried = 0", brought.id);
  }
}

export function syncDeskOverflow(providerId: number) {
  const provider = getProvider(providerId);
  if (!provider || trialStatus(provider.trial_ends).active) return;
  const period = todayISO().slice(0, 7);
  const row = deskPayment(providerId, period);
  if (!row) return;
  const usage = getUsage(providerId);
  if (row.paid_at) {
    if (row.unbilled_carried) return;
    const unbilled = Math.max(0, usage.overageDue - row.overage_amount);
    const unbilledStaff = Math.max(0, usage.staffOverageDue - row.staff_overage_amount);
    if (unbilled === row.unbilled_overage && unbilledStaff === row.unbilled_staff) return;
    run(
      "UPDATE desk_payments SET unbilled_overage = ?, unbilled_staff = ? WHERE id = ? AND paid_at != '' AND unbilled_carried = 0",
      unbilled,
      unbilledStaff,
      row.id,
    );
    return;
  }
  writeOpenDeskCharge(provider, row, usage.overageDue, usage.staffOverageDue);
}

export function carriedOverflow(providerId: number) {
  const row = deskPayment(providerId, todayISO().slice(0, 7));
  if (!row?.paid_at || row.unbilled_carried) return 0;
  return row.unbilled_overage;
}

export function carriedStaffOverflow(providerId: number) {
  const row = deskPayment(providerId, todayISO().slice(0, 7));
  if (!row?.paid_at || row.unbilled_carried) return 0;
  return row.unbilled_staff;
}

export function ensureDeskCharge(providerId: number) {
  const provider = getProvider(providerId);
  if (!provider || trialStatus(provider.trial_ends).active) return;
  const period = todayISO().slice(0, 7);
  const existing = deskPayment(providerId, period);
  if (existing?.paid_at) {
    syncDeskOverflow(providerId);
    return;
  }
  const usage = getUsage(providerId);
  writeOpenDeskCharge(provider, existing, usage.overageDue, usage.staffOverageDue);
}

export function ensureDeskCharges(providerId?: number) {
  if (providerId) {
    ensureDeskCharge(providerId);
    return;
  }
  const providers = many<{ id: number }>("SELECT id FROM providers");
  for (const provider of providers) ensureDeskCharge(provider.id);
}
