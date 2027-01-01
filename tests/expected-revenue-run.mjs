// What each kind of subscriber adds to the revenue figures. Run by expected-revenue.test.mjs.
const { getDb, one, run } = await import("../lib/db.ts");
const { expectedRevenue } = await import("../lib/expected-revenue.ts");
const { dashboard, providerRevenue } = await import("../lib/queries.ts");

const db = getDb();
const today = "2026-06-15";
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const id = one("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id", desk).id;
const planId = one("SELECT plan_id FROM customers WHERE id = ?", id).plan_id;
/** One active subscriber on ₹1,000 a month, due on the 20th, with the given changes. */
const reset = (changes = {}) => {
  db.exec("DELETE FROM payments; DELETE FROM customer_charges; DELETE FROM customer_extra_plans; DELETE FROM customer_discounts; UPDATE customers SET status = 'suspended'");
  const values = { status: "active", plan_amount: 1000, plan_cycle: "monthly", plan_frequency: "recurring", plan_billed: 0, plan_tax_included: 1, invoice_tax_included: 1, invoice_tax_percent: 0, renew_date: "2026-06-20", ...changes };
  run(`UPDATE customers SET ${Object.keys(values).map((key) => `${key} = ?`).join(", ")} WHERE id = ?`, ...Object.values(values), id);
};
const charge = (frequency, cycle, amount, renews = "") =>
  run("INSERT INTO customer_charges (customer_id, kind, label, frequency, bill_cycle, amount, billed, renews_on) VALUES (?, 'router', 'Router', ?, ?, ?, 0, ?)", id, frequency, cycle, amount, renews);
const extra = (cycle, amount, renews) =>
  run("INSERT INTO customer_extra_plans (customer_id, plan_id, bill_cycle, amount, renews_on) VALUES (?, ?, ?, ?, ?)", id, planId, cycle, amount, renews);
const discount = (frequency, mode, value) =>
  run("INSERT INTO customer_discounts (customer_id, name, applies_to, mode, frequency, value) VALUES (?, 'Loyal', 'invoice', ?, ?, ?)", id, mode, frequency, value);
const out = {};
const look = (name) => {
  const { monthly, nextMonth } = expectedRevenue(desk, today);
  out[name] = [monthly, nextMonth];
};

reset();
look("plain");
reset({ status: "disconnected" });
look("off");
reset({ plan_amount: 0 });
out.price = one("SELECT price FROM plans WHERE id = ?", planId).price;
look("catalogue");
reset({ plan_cycle: "annual", plan_amount: 12000, renew_date: "2026-07-10" });
look("annualDue");
reset({ plan_cycle: "annual", plan_amount: 12000, renew_date: "2026-09-10" });
look("annualLater");
reset({ plan_cycle: "quarterly", plan_amount: 3000, renew_date: "2026-04-20" });
look("quarterlyLate");
reset({ plan_cycle: "weekly", plan_amount: 300, renew_date: "2026-06-20" });
look("weekly");
reset({ plan_frequency: "once" });
charge("recurring", "", 200);
look("oncePlan");
reset();
charge("once", "", 5000);
charge("recurring", "", 100);
discount("once", "amount", 400);
discount("recurring", "percent", 10);
look("oneTime");
reset();
extra("quarterly", 600, "2026-07-20");
look("quarterlyExtra");
reset();
extra("annual", 1200, "2026-12-20");
look("annualExtra");
reset({ plan_cycle: "quarterly", plan_amount: 3000, renew_date: "2026-07-20" });
extra("monthly", 100, "2026-07-20");
look("monthlyExtra");
reset({ invoice_tax_included: 0, invoice_tax_percent: 18 });
look("taxed");
reset({ renew_date: "2026-07-20" });
run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind) VALUES (?, 400, 'Cash', 'P', '2026-06-14 10:00', '2026-06-14', '2026-07-20', '', 'partial')", id);
look("partPaid");

reset({ plan_amount: 5000 });
out.screens = [dashboard(desk).booked, providerRevenue(desk).series.at(-1).label];

// A big desk, with extra plans on every line.
const base = one("SELECT * FROM customers WHERE id = ?", id);
const columns = Object.keys(base).filter((key) => key !== "id");
db.exec("BEGIN");
const user = one("SELECT * FROM users WHERE id = ?", base.user_id);
const userColumns = Object.keys(user).filter((key) => key !== "id");
for (let n = 0; n < 5000; n += 1) {
  const uid = Number(run(`INSERT INTO users (${userColumns.join(", ")}) VALUES (${userColumns.map(() => "?").join(", ")})`, ...userColumns.map((key) => (key === "email" ? `p${n}@example.test` : user[key]))).lastInsertRowid);
  const row = { ...base, user_id: uid, user_code: `BIG${n}`, line_name: "" };
  const cid = Number(run(`INSERT INTO customers (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, ...columns.map((key) => row[key])).lastInsertRowid);
  run("INSERT INTO customer_extra_plans (customer_id, plan_id, bill_cycle, amount, renews_on) VALUES (?, ?, 'quarterly', 600, '2026-07-20')", cid, planId);
}
db.exec("COMMIT");
// Processor time, so other programs on a busy computer do not count.
const started = process.cpuUsage();
out.big = expectedRevenue(desk, today).monthly;
const used = process.cpuUsage(started);
out.ms = Math.round((used.user + used.system) / 1000);
console.log(JSON.stringify(out));
