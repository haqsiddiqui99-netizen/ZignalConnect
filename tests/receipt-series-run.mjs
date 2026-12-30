// Receipt numbers for each ISP and year, and bills without GST. Run by receipt-series.test.mjs.
const { getDb, one, run } = await import("../lib/db.ts");
const { applyPayment, cancelPayment, closeBill, openBill } = await import("../lib/balance.ts");
const { billTaxNote } = await import("../lib/charges.ts");
const { addDays, todayISO } = await import("../lib/format.ts");
const { countTaxAdded, getSubscriber, listSubscribers } = await import("../lib/queries.ts");
const { incomeDocument } = await import("../lib/receipts.ts");
const { closedInvoiceView, showsGst } = await import("../lib/tax.ts");

const db = getDb();
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const people = db.prepare("SELECT c.id, u.id AS uid FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id").all(desk);
const other = Number(run("INSERT INTO providers (name, created_at) VALUES ('Other Net', '2026-01-01 10:00')").lastInsertRowid);
const [a, b, c] = people.map((row) => row.id);
run("UPDATE users SET provider_id = ? WHERE id = ?", other, people[1].uid);
db.exec("DELETE FROM payments; DELETE FROM receipt_counters");
const today = todayISO();
run("UPDATE customers SET renew_date = ?, plan_amount = 1000, plan_tax_included = 1, invoice_tax_included = 1, status = 'active'", today);
const out = {};
const viewer = (provider) => ({ role: "admin", providerId: provider, uid: 0 });
const add = (id, at, amount = 100, kind = "partial", items = "") =>
  Number(run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items) VALUES (?, ?, 'Cash', 'R', ?, ?, ?, '', ?, ?)", id, amount, at, today, addDays(today, 30), kind, items).lastInsertRowid);
const no = (id) => one("SELECT receipt_no AS no FROM payments WHERE id = ?", id).no;

// Series
const first = add(a, "2027-03-31 23:59");
const theirs = add(b, "2027-03-31 23:59");
const second = add(c, "2027-03-31 23:59");
const april = add(a, "2027-04-01 00:00");
const late = add(a, "2027-01-15 10:00");
out.numbers = [first, theirs, second, april, late].map(no);
out.century = no(add(b, "2099-12-31 10:00"));
out.idKept = late === one("SELECT MAX(id) AS id FROM payments").id - 1;
out.printed = incomeDocument(late, viewer(desk)).number;
out.cancelled = cancelPayment(getSubscriber(a, desk), desk, late, "Mistake", "Priya").ok;
out.cancelledNumber = [incomeDocument(late, viewer(desk)).number, incomeDocument(late, viewer(desk)).status];
out.afterCancel = no(add(a, "2027-01-16 10:00"));
db.exec("BEGIN");
add(a, "2027-01-17 10:00");
db.exec("ROLLBACK");
out.afterRollback = no(add(a, "2027-01-18 10:00"));
const old = add(a, "2027-01-18 10:00");
run("UPDATE payments SET receipt_no = '', seller_gstin = NULL WHERE id = ?", old);
out.old = [incomeDocument(old, viewer(desk)).number === `SR-${String(old).padStart(5, "0")}`, incomeDocument(old, viewer(desk)).taxes === undefined];

// No GSTIN
db.exec("DELETE FROM payments");
const bill = () => openBill(getSubscriber(a, desk));
const settle = (amount) => {
  const person = getSubscriber(a, desk);
  const paid = applyPayment(person, amount);
  const id = add(a, "2027-01-20 10:00", amount, paid.kind, paid.lineItems);
  if (paid.kind === "full") closeBill(person, today, addDays(today, 30), id, paid.advance);
  return id;
};
const show = ({ due, lines, tax }) => ({ due, last: lines.at(-1).description, taxes: tax.taxes.length, grand: tax.grand, note: billTaxNote(tax) });
run("UPDATE providers SET gstin = '' WHERE id = ?", desk);
out.plain = show(bill());
run("UPDATE customers SET invoice_tax_included = 0, invoice_tax_percent = 18 WHERE id = ?", a);
out.added = show(bill());
out.counted = [countTaxAdded(desk), listSubscribers(desk, { billing: "taxed" }).total, countTaxAdded(other)];
const part = settle(180);
const full = settle(1000);
const doc = (id) => (({ taxes, taxable, total, lines, sellerLines }) => ({ taxes, taxable, total, sum: lines.reduce((n, line) => n + line.amount, 0), gst: /gst \d/i.test(JSON.stringify(lines)), seller: sellerLines.at(-1) }))(incomeDocument(id, viewer(desk)));
out.partReceipt = doc(part);
out.fullReceipt = doc(full);
const row = one("SELECT line_items, amount, seller_gstin FROM payments WHERE id = ?", full);
out.closed = closedInvoiceView(row.line_items, row.amount, showsGst(row.seller_gstin)).tax;
// Registering later does not put GST on the earlier receipt.
run("UPDATE providers SET gstin = '27AAAAA0000A1Z5' WHERE id = ?", desk);
run("UPDATE payments SET receipt_snapshot = ''");
out.later = doc(full);
run("UPDATE customers SET renew_date = ? WHERE id = ?", today, a);
out.registered = show(bill());
out.registeredReceipt = doc(settle(1180));
out.valid = ["", "NA", "27AAAAA0000A1Z5", null].map(showsGst);
console.log(JSON.stringify(out));
db.close();
