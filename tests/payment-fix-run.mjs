// Correcting the amount of a recorded payment. Run by payment-fix.test.mjs.
const { getDb, many, one, run } = await import("../lib/db.ts");
const { applyPayment, cancelPayment, closeBill, keepPeriod, openBill } = await import("../lib/balance.ts");
const { addDays, addMonths, todayISO } = await import("../lib/format.ts");
const { markLeft } = await import("../lib/leaving.ts");
const { renewalAfterPayment } = await import("../lib/off-days.ts");
const { correctPayment, correctionFor } = await import("../lib/payment-fix.ts");
const { cutUnpaidLines } = await import("../lib/promise-pay.ts");
const { getSubscriber, listCustomerCharges } = await import("../lib/queries.ts");
const { incomeDocument } = await import("../lib/receipts.ts");
const { closedInvoiceView } = await import("../lib/tax.ts");

const db = getDb();
db.exec("PRAGMA synchronous = OFF; UPDATE providers SET gstin = '27AAAAA0000A1Z5'");
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const id = one("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id", desk).id;
run("UPDATE customers SET status = 'write_off' WHERE id <> ?", id);
const today = todayISO();
// Not at the end of a month, so that dates come back the same.
const due = `${addMonths(today, -1).slice(0, 7)}-10`;
const person = () => getSubscriber(id, desk);
const row = (paymentId) => one("SELECT * FROM payments WHERE id = ?", paymentId);
const start = ({ taxed = false, renews = due } = {}) => {
  db.exec("DELETE FROM payments; DELETE FROM cancelled_payments; DELETE FROM customer_charges; DELETE FROM customer_extra_plans; DELETE FROM customer_discounts");
  run("UPDATE customers SET renew_date = '2020-01-15' WHERE id = ?", id);
  run(
    `UPDATE customers SET renew_date = ?, installation_date = '2025-01-10', status = 'active', promise_on = '', disconnect_unpaid = 1, cut_for = '', bill_cycle = 'monthly', plan_cycle = 'monthly', plan_amount = 500,
     plan_frequency = 'recurring', plan_tax_included = 1, plan_tax_percent = 0, invoice_tax_included = ?, invoice_tax_percent = ?, off_since = '', off_days = 0, bill_from = '', plan_parts = '', left_on = '', left_used = '', left_paid = 0 WHERE id = ?`,
    renews, taxed ? 0 : 1, taxed ? 18 : 0, id,
  );
};
const pay = (amount) => {
  const who = person();
  const { kind, lineItems, advance } = applyPayment(who, amount);
  const end = kind === "full" ? renewalAfterPayment(who, today) : who.renew_date;
  const paymentId = Number(run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items) VALUES (?, ?, 'Cash', 'R', ?, ?, ?, '', ?, ?)", id, amount, `${today} 10:00`, today, end, kind, lineItems).lastInsertRowid);
  if (kind === "full") closeBill(who, today, end, paymentId, advance);
  else keepPeriod(paymentId, who);
  return paymentId;
};
const fix = (paymentId, amount, rest = "") => correctPayment(person(), paymentId, { amount, method: "Cash", note: "" }, rest, "Priya");
const view = () => {
  const { due: bill, partPaid, balance } = openBill(person());
  return [person().renew_date, bill, partPaid, balance];
};
/** What the receipt adds up to, and the invoice behind it. */
const receipt = (paymentId) => {
  const { line_items, amount } = row(paymentId);
  const doc = incomeDocument(paymentId, { role: "admin", providerId: desk, uid: 0 });
  return [amount, closedInvoiceView(line_items, amount).tax.grand, doc.lines.map((line) => line.amount).reduce((a, b) => a + b, 0)];
};
const next = addMonths(due, 1);
const out = { due, next, later: addMonths(due, 2) };

// 500 recorded, 50 received.
start();
run("INSERT INTO customer_charges (customer_id, kind, label, frequency, amount, activated_on) VALUES (?, 'router', 'Router', 'once', 100, ?)", id, due);
const wrong = pay(600);
out.closed = view();
out.asks = fix(wrong, 50);
out.untouched = view();
out.form = correctionFor(person(), wrong);
out.reopen = [fix(wrong, 50, "due").ok, view(), row(wrong).kind, listCustomerCharges(id)[0].billed];
await cutUnpaidLines(Date.parse(`${today}T12:00:00+05:30`));
out.cut = [person().status];
// Without that mark the hourly check would have turned the line off.
run("UPDATE customers SET cut_for = '' WHERE id = ?", id);
await cutUnpaidLines(Date.parse(`${today}T12:00:00+05:30`));
out.cut.push(person().status);
const part = JSON.parse(row(wrong).line_items)[0];
out.part = [part.amount, row(wrong).period_end === due];
pay(550);
out.paidAgain = view();

// Waived, and then raised again.
start();
const kind = pay(500);
out.waived = [fix(kind, 300, "waived").ok, view(), receipt(kind)];
out.raised = [fix(kind, 500).ok, view(), receipt(kind)];
out.over = [fix(kind, 700).ok, row(kind).advance, view()];

// Tax on top: 500 + 18% = 590.
start({ taxed: true });
const taxed = pay(590);
fix(taxed, 295, "due");
out.taxed = [view(), JSON.parse(row(taxed).line_items)[0].taxes];
start({ taxed: true });
const taxedWaived = pay(590);
fix(taxedWaived, 295, "waived");
out.taxedWaived = closedInvoiceView(row(taxedWaived).line_items, 295).tax;

// An older payment: its bill cannot open again, so the rest goes on the open one, also with tax added there.
for (const tax of [false, true]) {
  start({ taxed: tax });
  const full = tax ? 590 : 500;
  const old = pay(full);
  pay(full);
  const result = [fix(old, 90, "due").ok, view(), receipt(old).slice(0, 2)];
  const again = [fix(old, 190, "due").ok, view(), listCustomerCharges(id).length];
  const back = [fix(old, full).ok, view(), listCustomerCharges(id).length];
  const more = fix(old, full + 100);
  fix(old, 90, "due");
  pay(openBill(person()).balance);
  out[tax ? "olderTaxed" : "older"] = { result, again, back, more: more.ok, billed: fix(old, full).ok };
}

// A part payment on a bill that is closed.
start();
const small = pay(200);
pay(300);
out.partClosed = [fix(small, 50).ok, fix(small, 50, "due").ok, view()];
// Its bill opens again, and asks for the rest itself.
const last = one("SELECT MAX(id) AS id FROM payments").id;
out.partOpen = [cancelPayment(person(), desk, last, "Bounced", "Priya").ok, view(), listCustomerCharges(id).length];
// On an open bill the amount simply counts.
out.partFree = [fix(small, 20).ok, view(), receipt(small)[0]];

// Money that came later counts toward the bill that opens again.
start();
const first = pay(500);
pay(100);
out.laterMoney = [correctionFor(person(), first).later, fix(first, 50, "due").ok, view()];

// A final bill.
start({ renews: addDays(today, 10) });
markLeft(person(), desk, today, "Priya", today);
const final = openBill(person()).due;
const settled = pay(final);
out.final = [fix(settled, 1, "due").ok, final - openBill(person()).balance, person().left_paid, person().status];
out.history = many("SELECT fields FROM billing_changes WHERE customer_id = ? AND fields LIKE '%Rest of the bill%'", id).length > 5;
console.log(JSON.stringify(out));
