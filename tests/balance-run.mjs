// Part payments against one sample subscriber. Run by balance.test.mjs, which reads the JSON it prints.
const { getDb } = await import("../lib/db.ts");
const { addDays, todayISO, nowStamp } = await import("../lib/format.ts");
const { applyPayment, openBill } = await import("../lib/balance.ts");
const { getSubscriber } = await import("../lib/queries.ts");
const { closedInvoiceView } = await import("../lib/tax.ts");
const { cutUnpaidLines, settleExpiredPromises } = await import("../lib/promise-pay.ts");

const db = getDb();
const desk = db.prepare("SELECT id FROM providers WHERE name = 'Lumen Fibre'").get().id;
const [id, otherId] = db.prepare("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id").all(desk).map((row) => row.id);
const today = todayISO();
db.exec("DELETE FROM payments");
db.prepare("UPDATE customers SET renew_date = ?, plan_amount = 1000, status = 'active'").run(addDays(today, -2));
const person = () => getSubscriber(id, desk);
const pay = (who, amount, kind) =>
  db
    .prepare("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind) VALUES (?, ?, 'Cash', 'T', ?, ?, ?, '', ?)")
    .run(who, amount, nowStamp(), today, today, kind);
const view = () => {
  const { due, partPaid, balance, covered } = openBill(person());
  return { due, partPaid, balance, covered };
};
const out = {};
out.untouched = view();
out.exact = applyPayment(person(), 1000).kind;
out.short = applyPayment(person(), 400);
pay(id, 400, "partial");
pay(otherId, 999, "partial");
out.afterFirst = view();
out.stillShort = applyPayment(person(), 599).kind;
db.prepare("UPDATE customers SET renew_date = ? WHERE id = ?").run(addDays(today, 5), id);
out.afterDateEdit = view();
const closing = applyPayment(person(), 600);
out.closing = { ...closing, lines: JSON.parse(closing.lineItems) };
out.closedView = closedInvoiceView(closing.lineItems, 600);
out.over = JSON.parse(applyPayment(person(), 650).lineItems);
db.prepare("UPDATE customers SET invoice_tax_included = 0, invoice_tax_percent = 18 WHERE id = ?").run(id);
out.taxed = view();
const taxed = applyPayment(person(), 780);
out.taxedView = { kind: taxed.kind, ...closedInvoiceView(taxed.lineItems, 780) };
db.prepare("UPDATE customers SET invoice_tax_included = 1, invoice_tax_percent = 0 WHERE id = ?").run(id);
pay(id, 600, "partial");
out.covered = view();
db.prepare("UPDATE customers SET promise_on = ?, disconnect_unpaid = 1 WHERE id = ?").run(addDays(today, -1), id);
db.prepare("UPDATE customers SET promise_on = ?, disconnect_unpaid = 1 WHERE id = ?").run(addDays(today, -1), otherId);
settleExpiredPromises();
await cutUnpaidLines(Date.parse(`${today}T10:00:00+05:30`));
out.coveredStatus = person().status;
out.owingStatus = getSubscriber(otherId, desk).status;
pay(id, 1, "full");
out.nextBill = view();
console.log(JSON.stringify(out));
