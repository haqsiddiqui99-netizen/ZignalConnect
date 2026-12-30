// Bills with tax on their plans, charges and invoice. Run by line-tax.test.mjs, which reads the JSON it prints.
const { getDb, run } = await import("../lib/db.ts");
const { applyPayment, openBill } = await import("../lib/balance.ts");
const { subscriberBill } = await import("../lib/charges.ts");
const { listDues } = await import("../lib/dues.ts");
const { nowStamp, todayISO } = await import("../lib/format.ts");
const { getSubscriber } = await import("../lib/queries.ts");
const { closedInvoiceView } = await import("../lib/tax.ts");

const own = (rate) => ({ planTaxIncluded: rate === 0, planTaxPercent: rate });
const bill = (extra = {}) =>
  subscriberBill({ planLine: "Fibre", planAmount: 1000, planId: 1, ...own(0), charges: [], invoiceTaxIncluded: true, invoiceTaxPercent: 18, ...extra });
const charge = (amount, rate) => ({ label: "Router", kind: "router", frequency: "once", billed: 0, amount, tax_included: rate ? 0 : 1, tax_percent: rate });
const off = (appliesTo, value) => [{ name: "Offer", appliesTo, mode: "percent", value, frequency: "recurring" }];

const plan = { ...own(18) };
const mixed = { ...own(18), extraPlans: [{ planLine: "Static IP", planAmount: 500, planId: 2, ...own(12) }], charges: [charge(118, 0)] };
const both = { ...own(5), charges: [charge(100, 0)], invoiceTaxIncluded: false };
const twelve = { invoiceTaxIncluded: false, invoiceTaxPercent: 12 };
const out = {
  plan: bill(plan),
  included: bill({ planAmount: 1180 }),
  mixed: bill(mixed),
  both: bill(both),
  planDiscount: bill({ ...plan, discounts: off("plan", 10) }),
  invoiceDiscount: bill({ ...plan, discounts: off("invoice", 10) }),
  // 900 of 1,500 has its own tax, so its share of the discount, 90, comes off before that tax.
  sharedDiscount: bill({ planAmount: 900, ...own(18), charges: [charge(600, 0)], discounts: off("invoice", 10) }),
  rupees: { plan: bill({ planAmount: 999, ...own(18) }).due, invoice: bill({ planAmount: 999, invoiceTaxIncluded: false }).due },
  closing: {},
};
for (const [name, input] of Object.entries({ plan, mixed, both, twelve })) {
  const { due, tax } = bill(input);
  const { lines } = bill({ ...input, paid: due });
  out.closing[name] = { paid: due, lines, tax, closed: closedInvoiceView(JSON.stringify(lines), due) };
}
out.promo = closedInvoiceView(JSON.stringify([...out.plan.lines, { description: "Diwali promo", amount: -100 }]), 1080);
out.old = {
  added: closedInvoiceView(JSON.stringify([{ description: "Fibre", amount: 1000 }]), 1180),
  inside: closedInvoiceView(JSON.stringify([{ description: "Fibre", amount: 1180 }]), 1180),
};

const db = getDb();
db.exec("UPDATE providers SET gstin = '27AAAAA0000A1Z5'"); // GST is only shown for a registered ISP.
const { id, desk } = db.prepare("SELECT c.id, u.provider_id AS desk FROM customers c JOIN users u ON u.id = c.user_id ORDER BY c.id LIMIT 1").get();
const today = todayISO();
db.exec("DELETE FROM payments");
run("UPDATE customers SET plan_amount = 1000, plan_tax_included = 0, plan_tax_percent = 18, invoice_tax_included = 1, renew_date = ?, status = 'active' WHERE id = ?", today, id);
out.listed = listDues(desk, "X", id)[0].balance;
run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind) VALUES (?, 400, 'Cash', 'P', ?, ?, ?, '', 'partial')", id, nowStamp(), today, today);
const person = getSubscriber(id, desk);
const { kind, lineItems } = applyPayment(person, openBill(person).balance);
out.part = { kind, lines: JSON.parse(lineItems), closed: closedInvoiceView(lineItems, 780) };
// Receipts: the closing payment above, then a whole bill at 12%.
const { incomeDocument } = await import("../lib/receipts.ts");
const receipt = (amount, items) => {
  const row = run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items) VALUES (?, ?, 'Cash', ?, ?, ?, ?, '', 'full', ?)", id, amount, `F${amount}`, nowStamp(), today, today, items);
  const { lines, taxes, taxable, total } = incomeDocument(Number(row.lastInsertRowid), { role: "admin", providerId: desk, uid: 0 });
  return { lines, taxes, taxable, total };
};
out.receipts = {
  balance: receipt(780, lineItems),
  mixed: receipt(1858, JSON.stringify(out.closing.mixed.lines)),
  old: receipt(1000, JSON.stringify([{ description: "Fibre", amount: 1000 }])),
};
console.log(JSON.stringify(out));
