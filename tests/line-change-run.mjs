// The open bill after an extra plan or a recurring charge is changed or removed. Run by line-change.test.mjs.
const { getDb, one, run } = await import("../lib/db.ts");
const { applyPayment, cancelPayment, closeBill, openBill } = await import("../lib/balance.ts");
const { billClock, lineAsPlan, linePlanLines } = await import("../lib/charges.ts");
const { asLeft } = await import("../lib/leaving.ts");
const { changeLine, removeLine } = await import("../lib/line-change.ts");
const { renewalAfterPayment } = await import("../lib/off-days.ts");
const { getSubscriber, listCustomerCharges, listCustomerExtraPlans } = await import("../lib/queries.ts");

const db = getDb();
db.exec("PRAGMA synchronous = OFF");
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const id = one("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id", desk).id;
const [A, B] = db.prepare("SELECT id, name FROM plans WHERE provider_id = ? ORDER BY id").all(desk);
const person = () => getSubscriber(id, desk);
const EXTRA = "customer_extra_plans";
const CHARGE = "customer_charges";
const lineOf = (table) => (table === EXTRA ? listCustomerExtraPlans(id) : listCustomerCharges(id).filter((item) => item.frequency !== "once"))[0];

const start = (due, { installed = "2025-01-04", cycle = "monthly" } = {}) => {
  db.exec("DELETE FROM payments; DELETE FROM customer_charges; DELETE FROM customer_extra_plans; DELETE FROM customer_discounts");
  run("UPDATE customers SET renew_date = '2020-01-15', installation_date = '2020-01-15' WHERE id = ?", id);
  run(
    `UPDATE customers SET plan_id = ?, plan_label = '', installation_date = ?, renew_date = ?, status = 'active', promise_on = '', off_since = '', off_days = 0, bill_cycle = ?, plan_cycle = ?, plan_amount = 500,
     plan_tax_included = 1, plan_tax_percent = 0, invoice_tax_included = 1, plan_frequency = 'recurring', bill_from = '', plan_parts = '' WHERE id = ?`,
    A.id, installed, due, cycle, cycle, id,
  );
};
const add = (table, amount, renews, { cycle = "monthly", activated = "2025-01-04", kind = "router" } = {}) =>
  table === EXTRA
    ? run("INSERT INTO customer_extra_plans (customer_id, plan_id, bill_cycle, amount, tax_included, tax_percent, label, activated_on, renews_on) VALUES (?, ?, ?, ?, 1, 0, 'IPTV', ?, ?)", id, B.id, cycle, amount, activated, renews)
    : run("INSERT INTO customer_charges (customer_id, kind, label, frequency, bill_cycle, amount, tax_included, tax_percent, activated_on, renews_on) VALUES (?, ?, 'Static IP', 'recurring', ?, ?, 1, 0, ?, ?)", id, kind, cycle, amount, activated, renews);
const change = (table, today, amount, { fix = false, cycle, activated } = {}) => {
  const line = lineOf(table);
  const next = { planId: line.plan_id ?? 0, name: line.plan_name ?? line.label, amount, cycle: cycle ?? line.bill_cycle, taxIncluded: true, taxPercent: 0, activated: activated ?? line.activated_on };
  const result = changeLine(person(), table, line, next, fix, today);
  // The preview shows what is really saved.
  const [preview, saved] = [result.after, lineAsPlan(person(), lineOf(table))].map((plan) => JSON.stringify([linePlanLines(plan, 2), plan.renew_date, plan.bill_day]));
  if (preview !== saved) throw new Error(`Preview ${preview} is not ${saved}`);
};
const bill = (who = person()) => {
  const open = openBill(who);
  // The main plan is the same on every bill here.
  return [open.due, ...open.lines.slice(1).map((line) => `${line.description} = ${line.amount}`)];
};
const pay = (on) => {
  const who = person();
  const due = openBill(who).balance;
  const { lineItems, advance } = applyPayment(who, due);
  const end = renewalAfterPayment(who, on);
  const paymentId = Number(run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items) VALUES (?, ?, 'Cash', 'R', ?, ?, ?, '', 'full', ?)", id, due, `${on} 12:00`, who.renew_date, end, lineItems).lastInsertRowid);
  closeBill(who, on, end, paymentId, advance);
  return paymentId;
};
const out = {};
const today = "2026-12-31";

// The bill to 4 December has ended. The new price is only on the next one.
for (const table of [EXTRA, CHARGE]) {
  start("2026-12-04");
  add(table, 310, "2026-12-04");
  change(table, today, 620);
  const seen = [bill()];
  const paymentId = pay(today);
  seen.push(bill());
  // Cancelling the payment opens the same bill again.
  cancelPayment(person(), desk, paymentId, "test", "T");
  seen.push(bill());
  pay(today);
  pay("2027-01-04");
  seen.push(bill());
  out[table] = seen;
}

start("2027-01-04");
add(EXTRA, 310, "2027-01-04");
change(EXTRA, today, 620, { fix: true });
out.fix = bill();

// Up and back on the same day is no change.
start("2027-01-04");
add(CHARGE, 310, "2027-01-04");
change(CHARGE, today, 620);
change(CHARGE, today, 310);
out.back = bill();

// Three monthly periods on a quarterly bill, changed in the last one.
start("2027-01-04", { cycle: "quarterly" });
add(EXTRA, 310, "2026-11-04");
change(EXTRA, today, 620);
out.quarter = bill();

// Monthly to quarterly after the bill ended: nothing is lost and nothing is charged twice.
start("2026-12-04");
add(CHARGE, 310, "2026-12-04");
change(CHARGE, today, 900, { cycle: "quarterly" });
out.cycle = [bill()];
pay(today);
out.cycle.push(bill(), lineOf(CHARGE).renews_on);

// A final bill counts the days at each price.
start("2027-01-04");
add(EXTRA, 310, "2027-01-04");
change(EXTRA, "2026-12-14", 620);
out.left = bill(asLeft(person(), "2026-12-24"));

// A due date on the 31st, changed in a short month, keeps its day.
start("2027-02-28", { installed: "2025-01-31" });
add(EXTRA, 280, "2027-02-28", { activated: "2025-01-31" });
change(EXTRA, "2027-02-14", 560);
out.day31 = [bill()];
pay("2027-02-28");
out.day31.push(lineOf(EXTRA).renews_on);

// Taking a line off.
const remove = (table, how, { due = "2026-12-04", renews = due, before } = {}) => {
  start(due);
  add(table, 310, renews);
  before?.();
  const kept = removeLine(person(), table, lineOf(table), how, today);
  return [kept, ...bill()];
};
out.remove = {
  full: remove(CHARGE, "full"),
  prorate: remove(CHARGE, "prorate"),
  none: remove(CHARGE, "none"),
  extra: remove(EXTRA, "prorate"),
  running: remove(EXTRA, "prorate", { due: "2027-01-04" }),
  paid: remove(CHARGE, "full", { due: "2027-02-04" }),
  changed: remove(CHARGE, "full", { due: "2027-01-04", before: () => change(CHARGE, "2026-12-14", 620) }),
  // Cut off on the due date and still off, so nothing after it was used.
  off: remove(CHARGE, "full", { before: () => run("UPDATE customers SET status = 'disconnected', off_since = '2026-12-04' WHERE id = ?", id) }),
};
out.kind = one("SELECT kind FROM customer_charges WHERE customer_id = ?", id).kind;
out.clock = billClock(person()).renews;
console.log(JSON.stringify(out));
