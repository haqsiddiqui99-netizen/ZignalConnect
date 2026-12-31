// Money above the bill, kept for later bills. Run by advance.test.mjs, which reads the JSON it prints.
const { getDb, one, run } = await import("../lib/db.ts");
const { addDays, addMonths, nowStamp, todayISO } = await import("../lib/format.ts");
const { applyPayment, cancelPayment, closeBill, openBill } = await import("../lib/balance.ts");
const { closeCovered, closeCoveredBills } = await import("../lib/advance.ts");
const { listDues } = await import("../lib/dues.ts");
const { expectedRevenue } = await import("../lib/expected-revenue.ts");
const { cutUnpaidLines } = await import("../lib/promise-pay.ts");
const { renewalAfterPayment } = await import("../lib/off-days.ts");
const { correctPayment } = await import("../lib/payment-fix.ts");
const { getSubscriber, getUpiClaim } = await import("../lib/queries.ts");
const { incomeDocument } = await import("../lib/receipts.ts");
const { closedInvoiceView } = await import("../lib/tax.ts");
const { settleClaim } = await import("../lib/upi-claim.ts");

const db = getDb();
db.exec("UPDATE providers SET gstin = '27AAAAA0000A1Z5'"); // GST is only shown for a registered ISP.
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const id = one("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id", desk).id;
db.prepare("DELETE FROM payments").run();
db.prepare("UPDATE customers SET status = 'suspended' WHERE id <> ?").run(id);
const today = todayISO();
const person = () => getSubscriber(id, desk);
const row = (paymentId) => one("SELECT * FROM payments WHERE id = ?", paymentId);
const newest = () => one("SELECT * FROM payments WHERE customer_id = ? ORDER BY id DESC LIMIT 1", id);
const start = (due = today, taxed = false) => {
  db.exec("DELETE FROM payments; DELETE FROM cancelled_payments; DELETE FROM upi_claims; DELETE FROM customer_charges; DELETE FROM customer_extra_plans; DELETE FROM customer_discounts");
  run(
    "UPDATE customers SET renew_date = ?, status = 'active', promise_on = '', disconnect_unpaid = 1, cut_for = '', bill_cycle = 'monthly', plan_cycle = 'monthly', plan_amount = 1000, plan_tax_included = 1, plan_tax_percent = 0, invoice_tax_included = ?, invoice_tax_percent = ? WHERE id = ?",
    due, taxed ? 0 : 1, taxed ? 18 : 0, id,
  );
};
const pay = (amount, on = today) => {
  const who = person();
  const { kind, lineItems, advance } = applyPayment(who, amount);
  const end = kind === "full" ? renewalAfterPayment(who, on) : who.renew_date;
  const saved = run(
    "INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items) VALUES (?, ?, 'Cash', 'R', ?, ?, ?, '', ?, ?)",
    id, amount, on === today ? nowStamp() : `${on} 10:00`, on, end, kind, lineItems,
  );
  const paymentId = Number(saved.lastInsertRowid);
  if (kind === "full") closeBill(who, on, end, paymentId, advance);
  return paymentId;
};
const view = () => {
  const { due, partPaid, balance, ahead, covered } = openBill(person());
  return { due, partPaid, balance, ahead, covered };
};
const due = (date) => run("UPDATE customers SET renew_date = ? WHERE id = ?", date, id);
const doc = (paymentId) => incomeDocument(paymentId, { role: "admin", providerId: desk, uid: 0 });
// Each renewal counts from the one before, as the app does it.
const months = [addMonths(today, 1)];
months.push(addMonths(today, 2), addMonths(today, 3));
const out = { today, months };

// Three months at once.
start();
const three = pay(3000);
out.after = view();
out.receipt = doc(three);
out.early = closeCoveredBills();
out.closedOn = [];
for (const month of out.months.slice(0, 2)) {
  out.closedOn.push([closeCoveredBills(month), newest().amount, newest().method, person().renew_date, openBill(person()).balance]);
}
out.none = [closeCoveredBills(out.months[2]), view()];
out.creditReceipt = doc(newest().id);
out.creditInvoice = closedInvoiceView(newest().line_items, 0);
// Cancelling the money opens every bill it paid.
out.cancel = cancelPayment(person(), desk, three, "Cheque bounced", "Priya");
out.afterCancel = [view(), person().renew_date, one("SELECT COUNT(*) AS n FROM payments").n, one("SELECT COUNT(*) AS n FROM cancelled_payments").n];

// Nobody is reminded or cut while the money covers the bill.
start(addDays(today, -40));
pay(2000, addDays(today, -40));
due(addDays(today, -2));
out.dues = listDues(desk, "Lumen", id).map((item) => [item.hold, item.balance]);
const noon = new Date(`${today}T12:00:00+05:30`).getTime();
out.cut = [(await cutUnpaidLines(noon)).cut, person().status];
closeCoveredBills();
out.onTime = person().renew_date === addMonths(addDays(today, -2), 1);

// The server was off for three months.
start(addMonths(today, -3));
pay(4000, addMonths(today, -3));
out.catchUp = [closeCoveredBills(), person().renew_date > today, view().partPaid];

// Some of the bill.
start();
pay(1400);
out.some = view();
const rest = pay(600);
out.rest = [row(rest).kind, row(rest).advance, view().partPaid];

// A part payment, then more than the rest.
start();
pay(400);
const more = pay(900);
out.mixed = [row(more).advance, doc(more).lines.map((line) => [line.description, line.amount])];

// GST on top.
start(today, true);
const taxed = pay(2360);
out.taxed = { doc: doc(taxed), invoice: closedInvoiceView(row(taxed).line_items, 2360), view: view() };
closeCoveredBills(out.months[0]);
out.taxedNext = { doc: doc(newest().id), invoice: closedInvoiceView(newest().line_items, 0) };

// Correcting the amount.
start();
const wrong = pay(3000);
const fix = (amount, rest = "") => correctPayment(person(), wrong, { amount, method: "Cash", note: "" }, rest, "Priya");
out.fixed = [[1000], [800], [800, "waived"], [1500], [3000]].map((args) => [fix(...args).ok, row(wrong).advance, JSON.parse(row(wrong).line_items).reduce((sum, line) => sum + line.amount, 0)]);
closeCoveredBills(out.months[0]);
out.fixUsed = fix(1000).ok;
// A newer real payment closed a bill, so the old one stays.
pay(1000);
out.older = cancelPayment(person(), desk, wrong, "Too late", "Priya").ok;
out.olderKept = one("SELECT COUNT(*) AS n FROM payments").n;

// A UPI payment for more than the bill.
start();
const sent = run(
  "INSERT INTO upi_claims (provider_id, customer_id, amount, utr, line_items, promo_name, renew_date, status, created_at) VALUES (?, ?, 1500, '123456789012', ?, '', ?, 'pending', ?)",
  desk, id, JSON.stringify(openBill(person()).lines), person().renew_date, nowStamp(),
);
settleClaim(person(), getUpiClaim(Number(sent.lastInsertRowid), desk), "Priya");
out.upi = view().partPaid;

// Waiting for a UPI check, or a line that is off: not closed by itself.
start();
pay(2000);
due(today);
run("INSERT INTO upi_claims (provider_id, customer_id, amount, utr, line_items, promo_name, renew_date, status, created_at) VALUES (?, ?, 5, '123456789013', '[]', '', ?, 'pending', ?)", desk, id, today, nowStamp());
out.waiting = closeCoveredBills();
db.exec("DELETE FROM upi_claims");
run("UPDATE customers SET status = 'suspended', renew_date = ? WHERE id = ?", addMonths(today, -2), id);
out.paused = closeCoveredBills();
out.pausedByHand = closeCovered(person(), "Closed by Priya").periodEnd === addMonths(today, 1);

// Expected revenue takes the advance off each coming bill.
start();
const next = () => expectedRevenue(desk).nextMonth;
pay(1000);
const plain = next();
start();
pay(1700);
out.expected = plain - next();

// Payments from before this change keep their extra as it was.
start();
const old = pay(1500);
run("UPDATE payments SET advance = 0, line_items = REPLACE(line_items, 'Paid in advance for later bills', 'Additional amount') WHERE id = ?", old);
out.old = view().partPaid;
console.log(JSON.stringify(out));
