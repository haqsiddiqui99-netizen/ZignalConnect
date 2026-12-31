// The real bill day and the period on a bill. Run by bill-day.test.mjs.
const { getDb, one, run } = await import("../lib/db.ts");
const { applyPayment, cancelPayment, closeBill, keepPeriod, openBill } = await import("../lib/balance.ts");
const { billDay, firstRenewal, nextDue } = await import("../lib/bill-cycle.ts");
const { expectedRevenue } = await import("../lib/expected-revenue.ts");
const { renewalAfterPayment } = await import("../lib/off-days.ts");
const { getSubscriber } = await import("../lib/queries.ts");
const { incomeDocument } = await import("../lib/receipts.ts");

const db = getDb();
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const ids = db.prepare("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id").all(desk).map((row) => row.id);
const id = ids[0];
run("UPDATE customers SET status = 'write_off'");
const person = () => getSubscriber(id, desk);
const start = (installed, due, cycle = "monthly") => {
  db.exec("DELETE FROM payments; DELETE FROM customer_charges; DELETE FROM customer_extra_plans; DELETE FROM customer_discounts");
  run("UPDATE customers SET renew_date = '2020-01-15', installation_date = '2020-01-15' WHERE id = ?", id);
  run("UPDATE customers SET installation_date = ?, renew_date = ?, status = 'active', promise_on = '', off_since = '', off_days = 0, bill_cycle = ?, plan_cycle = ?, plan_amount = 1000, plan_tax_included = 1, invoice_tax_included = 1, plan_frequency = 'recurring' WHERE id = ?", installed, due, cycle, cycle, id);
};
const extra = (cycle, activated, renews, amount = 100) =>
  Number(run("INSERT INTO customer_extra_plans (customer_id, plan_id, bill_cycle, amount, label, activated_on, renews_on) VALUES (?, (SELECT MIN(id) FROM plans), ?, ?, 'Extra', ?, ?)", id, cycle, amount, activated, renews).lastInsertRowid);
const charge = (frequency, cycle, activated, renews, label) =>
  Number(run("INSERT INTO customer_charges (customer_id, kind, label, frequency, bill_cycle, amount, activated_on, renews_on) VALUES (?, 'router', ?, ?, ?, 50, ?, ?)", id, label, frequency, cycle, activated, renews).lastInsertRowid);
const pay = (on, amount) => {
  const who = person();
  const { kind, lineItems, advance } = applyPayment(who, amount ?? openBill(who).balance);
  const end = kind === "full" ? renewalAfterPayment(who, on) : who.renew_date;
  const paymentId = Number(run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items) VALUES (?, ?, 'Cash', 'R', ?, ?, ?, '', ?, ?)", id, amount ?? 1, `${on} 12:00`, who.renew_date, end, kind, lineItems).lastInsertRowid);
  if (kind === "full") closeBill(who, on, end, paymentId, advance);
  else keepPeriod(paymentId, who);
  return paymentId;
};
const due = () => person().renew_date;
const months = (count) => Array.from({ length: count }, () => (pay(due()), due().slice(5)));
const lines = () => openBill(person()).lines.map((line) => line.description);
const out = {};

start("2026-12-31", "2027-01-31");
out.day31 = months(6);
start("2027-01-30", "2027-02-28");
out.day30 = [person().bill_day, ...months(2)];
start("2027-11-29", "2027-12-29");
out.leap = months(4);
start("2026-08-31", "2026-11-30", "quarterly");
out.quarterly = months(3);
start("2027-01-28", "2027-02-28");
out.day28 = [person().bill_day, ...months(2)];

// Extras of the 31st stay with the plan, and are billed once a month.
start("2026-12-31", "2027-01-31");
const extraId = extra("monthly", "2026-12-31", "2027-01-31");
const chargeId = charge("recurring", "monthly", "2026-12-31", "", "Rent");
out.together = Array.from({ length: 5 }, () => {
  const bill = openBill(person()).due;
  pay(due());
  return [bill, due(), one("SELECT renews_on AS at FROM customer_extra_plans WHERE id = ?", extraId).at, one("SELECT renews_on AS at FROM customer_charges WHERE id = ?", chargeId).at].join(" ");
});

// Days off still move the day, and it stays there through February.
start("2026-12-01", "2027-01-01");
run("UPDATE customers SET status = 'disconnected', off_since = renew_date WHERE id = ?", id);
pay("2027-01-31");
out.off = [due(), person().bill_day, ...months(2)];
start("2026-12-29", "2027-01-29");
run("UPDATE customers SET status = 'disconnected', off_since = renew_date WHERE id = ?", id);
const wrong = pay("2027-01-30");
out.offOne = [due(), person().bill_day];
cancelPayment(person(), desk, wrong, "Bounced", "Priya");
out.cancelled = [due(), person().bill_day];

start("2026-12-31", "2027-01-31");
const once = pay("2027-01-31");
cancelPayment(person(), desk, once, "Bounced", "Priya");
pay("2027-01-31");
pay("2027-02-28");
out.again = due();

// Staff move the date by hand.
start("2026-12-31", "2027-02-28");
run("UPDATE customers SET renew_date = '2027-03-10' WHERE id = ?", id);
out.byHand = [person().bill_day, ...months(1)];
out.oldInstall = firstRenewal("2025-12-31", "monthly", { renews: "2027-02-28", cycle: "monthly", day: billDay("2027-02-28", "2025-12-31") });
out.plain = [nextDue("2027-02-28", "monthly"), nextDue("2027-02-28", "monthly", 0, 31), nextDue("2027-02-28", "monthly", 3, 31)];

start("2024-05-04", "2027-01-04");
extra("monthly", "2026-12-20", "2027-01-04");
charge("recurring", "", "2024-05-04", "", "Router");
charge("once", "", "2026-12-20", "", "Visit");
out.lines = lines();
const receipt = (paymentId) => {
  const doc = incomeDocument(paymentId, { role: "admin", providerId: desk, uid: 0 });
  return [doc.period, doc.lines[0].description];
};
out.part = receipt(pay("2027-01-02", 200));
out.receipt = receipt(pay("2027-01-04"));
out.next = lines();
start("2024-01-31", "2027-02-28", "quarterly");
extra("monthly", "2024-01-31", "2026-12-31");
out.quarter = [openBill(person()).due, ...lines()];
start("2024-01-31", "2027-02-28", "annual");
out.annual = lines();
// Recorded before the period was kept.
const old = Number(run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items) VALUES (?, 1000, 'Cash', 'Old', '2026-12-04 10:00', '2026-12-04', '2027-01-04', '', 'full', '')", id).lastInsertRowid);
out.old = receipt(old);

start("2026-12-31", "2027-03-31");
out.expected = expectedRevenue(desk, "2027-03-20").nextMonth;
console.log(JSON.stringify(out));
