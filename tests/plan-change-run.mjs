// The open bill after a plan change. Run by plan-change.test.mjs.
const { getDb, one, run } = await import("../lib/db.ts");
const { applyPayment, cancelPayment, closeBill, openBill } = await import("../lib/balance.ts");
const { cyclesBetween } = await import("../lib/bill-cycle.ts");
const { mainPlanAmount, mainPlanLines } = await import("../lib/charges.ts");
const { expectedRevenue } = await import("../lib/expected-revenue.ts");
const { renewalAfterPayment } = await import("../lib/off-days.ts");
const { planChange } = await import("../lib/plan-change.ts");
const { getSubscriber } = await import("../lib/queries.ts");

const db = getDb();
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const id = one("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id", desk).id;
const [A, B] = db.prepare("SELECT id, name FROM plans WHERE provider_id = ? ORDER BY id").all(desk);
run("UPDATE customers SET status = 'write_off'");
const person = () => getSubscriber(id, desk);
const start = (installed, due, { amount = 500, cycle = "monthly", tax = 0 } = {}) => {
  db.exec("DELETE FROM payments; DELETE FROM customer_charges; DELETE FROM customer_extra_plans; DELETE FROM customer_discounts");
  run("UPDATE customers SET renew_date = '2020-01-15', installation_date = '2020-01-15' WHERE id = ?", id);
  run(
    `UPDATE customers SET plan_id = ?, plan_label = '', installation_date = ?, renew_date = ?, status = 'active', promise_on = '', off_since = '', off_days = 0, bill_cycle = ?, plan_cycle = ?, plan_amount = ?,
     plan_tax_included = ?, plan_tax_percent = ?, invoice_tax_included = 1, plan_frequency = 'recurring', bill_from = '', plan_parts = '' WHERE id = ?`,
    A.id, installed, due, cycle, cycle, amount, tax ? 0 : 1, tax, id,
  );
};
/** Saves a change as the desk does: the plan and date first, then the parts. */
const change = (today, { plan = B, amount = 1000, cycle, activated, fix = false } = {}) => {
  const who = person();
  const next = { planId: plan.id, name: plan.name, amount, cycle: cycle ?? who.bill_cycle, taxIncluded: who.plan_tax_included !== 0, taxPercent: who.plan_tax_percent, activated: activated ?? who.installation_date };
  const result = planChange(who, next, today, fix);
  run("UPDATE customers SET plan_id = ?, plan_amount = ?, plan_cycle = ?, bill_cycle = ?, installation_date = ?, renew_date = ? WHERE id = ?", next.planId, amount, next.cycle, next.cycle, next.activated, result.renews, id);
  run("UPDATE customers SET bill_from = ?, plan_parts = ? WHERE id = ?", result.billFrom, result.planParts, id);
  // The preview shows what is really saved.
  const [preview, saved] = [mainPlanLines(result.after), mainPlanLines(person())].map((lines) => JSON.stringify(lines));
  if (preview !== saved) throw new Error(`Preview ${preview} is not ${saved}`);
  return result;
};
const bill = () => {
  const open = openBill(person());
  return [open.due, person().renew_date, ...open.lines.map((line) => `${line.description.replace(A.name, "A").replace(B.name, "B")} = ${line.amount}`)];
};
const pay = (on) => {
  const who = person();
  const { lineItems, advance } = applyPayment(who, openBill(who).balance);
  const end = renewalAfterPayment(who, on);
  const paymentId = Number(run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items) VALUES (?, ?, 'Cash', 'R', ?, ?, ?, '', 'full', ?)", id, openBill(who).balance, `${on} 12:00`, who.renew_date, end, lineItems).lastInsertRowid);
  closeBill(who, on, end, paymentId, advance);
  return paymentId;
};
const out = {};
const today = "2026-12-31";

start("2026-01-04", "2026-12-04");
change(today);
out.ended = [bill()];
pay(today);
out.ended.push(bill());
pay("2027-01-04");
out.ended.push(bill());

start("2026-01-04", "2027-01-04");
change(today);
out.up = bill();
start("2026-01-04", "2027-01-04", { amount: 1000 });
change(today, { amount: 500 });
out.down = bill();

// Paid ahead: the open bill starts later.
start("2026-01-04", "2027-02-04");
change(today);
out.ahead = bill();
start("2026-01-04", "2027-01-04");
change("2027-01-04");
out.onDueDay = bill();

start("2026-01-04", "2027-01-04");
change(today, { fix: true });
out.fix = bill();
start("2026-01-04", "2027-01-04");
change("2026-12-20", { amount: 9999 });
change(today, { amount: 1000, fix: true });
out.fixAfter = bill();
start("2026-01-04", "2027-01-04");
change(today, { amount: 9999 });
change(today, { amount: 1000 });
out.twice = bill();
change(today, { plan: A, amount: 500 });
out.back = [...bill(), person().plan_parts];

start("2026-01-04", "2027-01-04", { amount: 3100 });
change("2026-12-14", { amount: 6200 });
change("2026-12-24", { plan: A, amount: 9300 });
out.three = bill();

// The new plan has its own activation date.
start("2026-01-04", "2027-01-04");
change(today, { activated: today });
out.restart = bill();
start("2026-01-04", "2027-01-04");
change(today, { plan: A, amount: 500, activated: "2026-01-20" });
out.dateOnly = bill();

// Another cycle.
start("2026-01-04", "2027-01-04");
change(today, { amount: 12000, cycle: "annual" });
out.annual = [bill()];
pay("2027-01-04");
out.annual.push(bill());
start("2026-05-04", "2027-01-04");
change(today, { amount: 12000, cycle: "annual" });
out.annualLater = bill();
change(today, { plan: A, amount: 500, cycle: "monthly" });
out.annualBack = [...bill(), person().bill_from];
start("2026-02-04", "2027-02-04", { amount: 12000, cycle: "annual" });
change(today, { cycle: "monthly" });
out.monthly = [bill()];
pay("2027-01-04");
out.monthly.push(bill());
start("2026-01-04", "2026-10-04");
change(today, { amount: 3000, cycle: "quarterly" });
out.arrears = [bill()];
pay(today);
out.arrears.push(bill());

// Cancelling opens the same bill again.
start("2026-01-04", "2027-01-04");
change(today);
const wrong = pay("2027-01-04");
change("2027-01-10", { plan: A, amount: 700 });
cancelPayment(person(), desk, wrong, "Bounced", "Priya");
out.cancelled = bill();

// Extras, tax and discounts.
start("2026-01-04", "2027-01-04", { tax: 18 });
run("INSERT INTO customer_discounts (customer_id, name, applies_to, mode, frequency, value) VALUES (?, 'Ten', 'plan', 'percent', 'recurring', 10)", id);
change(today);
out.taxed = bill();
start("2026-12-31", "2027-02-28", { amount: 2800 });
change("2027-02-10", { amount: 5600 });
out.monthEnd = [bill()];
pay("2027-02-28");
out.monthEnd.push(bill());

start("2026-01-04", "2027-01-04");
change(today);
out.expected = [expectedRevenue(desk, today).monthly, expectedRevenue(desk, "2026-12-31").nextMonth];
// The catalogue price changes for a subscriber without a price of their own.
start("2026-01-04", "2027-01-04", { amount: 0 });
out.followed = mainPlanAmount(person()) === person().price;

out.cycles = [cyclesBetween("2026-11-04", "2026-12-04", "monthly"), cyclesBetween("2027-01-31", "2027-03-31", "monthly", 31), cyclesBetween("2027-02-28", "2027-03-31", "monthly", 31), cyclesBetween("2027-01-31", "2027-02-28", "monthly", 31, true), cyclesBetween("2027-01-04", "2027-01-04", "monthly"), cyclesBetween("2027-01-01", "2027-01-18", "weekly")];
console.log(JSON.stringify(out));
