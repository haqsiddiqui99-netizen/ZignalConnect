// Subscribers who closed their connection. Run by leaving.test.mjs.
const { getDb, one, run } = await import("../lib/db.ts");
const { closeCoveredBills } = await import("../lib/advance.ts");
const { applyPayment, cancelPayment, closeBill, keepPeriod, openBill } = await import("../lib/balance.ts");
const { openPayments } = await import("../lib/desk-close.ts");
const { listDues } = await import("../lib/dues.ts");
const { customerLimit } = await import("../lib/entitlements.ts");
const { expectedRevenue } = await import("../lib/expected-revenue.ts");
const L = await import("../lib/leaving.ts");
const { renewalAfterPayment } = await import("../lib/off-days.ts");
const { dashboard, getSubscriber, getUsage, listSubscribers, offerAudience, readAudience, subscriberStatusCounts } = await import("../lib/queries.ts");

const db = getDb();
// This file is thrown away, so there is no need to wait for the disk after every change.
db.exec("PRAGMA synchronous = OFF");
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const id = one("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id", desk).id;
const [A, B] = db.prepare("SELECT id, name FROM plans WHERE provider_id = ? ORDER BY id").all(desk);
run("UPDATE customers SET status = 'write_off'");
const today = "2026-12-31";
const person = () => getSubscriber(id, desk);
const start = (due, more = {}) => {
  db.exec("DELETE FROM payments; DELETE FROM customer_charges; DELETE FROM customer_extra_plans; DELETE FROM customer_discounts");
  run("UPDATE customers SET renew_date = '2020-01-15' WHERE id = ?", id);
  const all = {
    plan_id: A.id, plan_label: "", installation_date: "2026-01-04", renew_date: due, status: "active", promise_on: "", off_since: "", off_days: 0, bill_cycle: "monthly", plan_cycle: "monthly",
    plan_amount: 500, plan_tax_included: 1, plan_tax_percent: 0, invoice_tax_included: 1, plan_frequency: "recurring", plan_billed: 0, plan_parts: "", left_on: "", left_used: "", left_paid: 0, left_was: "", ...more,
  };
  for (const [name, value] of Object.entries(all)) run(`UPDATE customers SET ${name} = ? WHERE id = ?`, value, id);
  run("UPDATE customers SET bill_from = '' WHERE id = ?", id);
};
const extra = (renews, amount = 300, cycle = "monthly") =>
  run("INSERT INTO customer_extra_plans (customer_id, plan_id, bill_cycle, amount, tax_included, tax_percent, label, activated_on, renews_on) VALUES (?, ?, ?, ?, 1, 0, 'B', '2026-01-04', ?)", id, B.id, cycle, amount, renews);
const charge = (label, frequency, amount, cycle = "", renews = "") =>
  run("INSERT INTO customer_charges (customer_id, kind, label, frequency, bill_cycle, amount, tax_included, tax_percent, activated_on, renews_on) VALUES (?, 'other', ?, ?, ?, ?, 1, 0, '2026-01-04', ?)", id, label, frequency, cycle, amount, renews);
const discount = (value, mode = "amount") => run("INSERT INTO customer_discounts (customer_id, name, applies_to, mode, frequency, value) VALUES (?, 'Offer', 'invoice', ?, 'recurring', ?)", id, mode, value);
const bill = (who = person()) => {
  const open = openBill(who);
  return [open.balance, ...open.lines.map((line) => `${line.description.replace(A.name, "A").replace(B.name, "B")} = ${line.amount}`)];
};
const pay = (amount = openBill(person()).balance, on = today) => {
  const who = person();
  const { kind, lineItems, advance } = applyPayment(who, amount);
  const end = kind === "full" ? renewalAfterPayment(who, on) : who.renew_date;
  const paymentId = Number(run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items) VALUES (?, ?, 'Cash', 'R', ?, ?, ?, '', ?, ?)", id, amount, `${on} 12:00`, who.renew_date, end, kind, lineItems).lastInsertRowid);
  if (kind === "full") closeBill(who, on, end, paymentId, advance);
  else keepPeriod(paymentId, who);
  return paymentId;
};
const leave = (on = today) => {
  const preview = bill(L.asLeft(person(), on));
  L.markLeft(person(), desk, on, "Test", today);
  return preview;
};
const state = () => {
  const { status, renew_date, off_since, off_days, bill_day, bill_from, plan_parts, left_on, left_used, left_paid, left_was } = person();
  return { status, renew_date, off_since, off_days, bill_day, bill_from, plan_parts, left_on, left_used, left_paid, left_was };
};
const dues = () => listDues(desk, "Lumen", id).map((row) => [row.balance, row.dueOn, row.title, row.cutsOff]);
const out = {};

// The final bill.
start("2027-01-04");
out.early = [leave("2026-12-14"), bill()];
start("2026-12-04");
out.late = [leave(), bill()];
start("2026-12-04", { status: "disconnected", off_since: "2026-12-10" });
out.wasOff = [L.leavingWindow(person(), today), leave()];
start("2026-12-04", { off_days: 5 });
out.offBefore = leave();
start("2026-09-04");
out.months = leave();
start("2027-01-04");
out.dueDay = bill(L.asLeft({ ...person() }, "2027-01-04"));
start("2027-02-04");
out.paidAhead = [L.leavingWindow(person(), today), leave(), bill()];
start("2027-01-04", { plan_parts: JSON.stringify([{ to: "2026-12-14", planId: B.id, name: B.name, amount: 1000, cycle: "monthly", taxIncluded: true, taxPercent: 0 }]) });
out.changed = leave("2026-12-24");
start("2026-12-04", { plan_frequency: "once" });
out.once = leave();

// Extra plans, charges and discounts.
start("2027-01-04");
extra("2027-01-04");
extra("2027-03-04", 900, "quarterly");
charge("Router", "once", 700);
charge("Rent", "recurring", 310);
charge("Static IP", "recurring", 62, "monthly", "2027-01-04");
discount(62);
out.lines = leave("2026-12-14");
start("2027-01-04");
discount(10, "percent");
out.percent = leave("2026-12-14");

// Taking it back.
start("2027-01-31", { installation_date: "2026-01-31" });
const before = JSON.stringify(state());
leave();
out.marked = state();
L.undoLeft(person(), "Test", today);
out.undone = JSON.stringify(state()) === before;
start("2026-12-04", { status: "suspended", off_since: "2026-12-10" });
const paused = JSON.stringify(state());
leave();
L.undoLeft(person(), "Test", today);
out.undonePaused = JSON.stringify(state()) === paused;

// Paying the final bill, cancelling that payment, and coming back.
start("2026-12-04");
extra("2026-12-04");
leave();
out.dues = [dues(), expectedRevenue(desk, today).monthly, openPayments(desk, today).length];
out.backUnpaid = L.bringBack(person(), "Test", today);
const part = pay(200);
out.part = bill()[0];
const full = pay();
const paid = state();
out.paid = [bill(), paid.status, paid.renew_date, paid.left_paid, dues(), openPayments(desk, today).length];
out.period = one("SELECT billed_from, billed_to FROM payments WHERE id = ?", full);
out.undoPaid = L.undoLeft(person(), "Test", today);
cancelPayment(person(), desk, full, "Bounced", "Test");
out.cancelled = [bill()[0], state().status, state().left_paid, state().left_used];
pay();
charge("Router not returned", "once", 900);
out.router = [bill(), dues()];
const router = pay();
out.routerPaid = bill()[0];
cancelPayment(person(), desk, router, "Wrong", "Test");
out.routerBack = [bill(), state().left_paid];
pay();
out.back = [L.bringBack(person(), "Test", today), state(), bill()];
out.cancelAfterBack = cancelPayment(person(), desk, one("SELECT MAX(id) AS id FROM payments").id, "Late", "Test");
pay(undefined, "2027-01-31");
out.nextBill = [state().renew_date, bill()];

// Money paid before leaving.
start("2027-01-04");
pay(200);
leave("2026-12-14");
out.covered = [bill()[0], person().left_paid, openBill(person()).ahead, one("SELECT amount FROM payments ORDER BY id DESC LIMIT 1").amount];
closeCoveredBills("2027-01-04");
out.stays = [person().status, person().renew_date];

// Giving up on the final bill.
start("2026-12-04");
leave();
out.gaveUp = [L.giveUpFinalBill(person(), "Test"), dues(), openPayments(desk, today).length, L.giveUpFinalBill(person(), "Test")];
L.undoLeft(person(), "Test", today);
out.afterGiveUp = person().status;

// Counting. Everybody else on this desk is written off.
start("2026-12-04");
const count = () => {
  const usage = getUsage(desk);
  const desks = dashboard(desk);
  const statuses = subscriberStatusCounts(desk);
  const all = listSubscribers(desk, {});
  return {
    customers: usage.customers, overdue: desks.overdue, renewals: desks.renewals.length, left: statuses.left, active: statuses.active, off: statuses.disconnected,
    inAll: all.rows.some((row) => row.id === id), inLeft: listSubscribers(desk, { status: "left" }).total, found: listSubscribers(desk, { q: person().name }).total, inOverdue: listSubscribers(desk, { billing: "overdue" }).total,
  };
};
out.counts = [count()];
const everyone = readAudience((name) => (name === "audience" ? ["all"] : []));
const offers = () => offerAudience(desk, everyone).some((row) => row.id === id);
out.offers = [offers()];
leave();
out.counts.push(count());
out.offers.push(offers());

// The fee: 500 are included, and 20 of the 510 have left.
run("UPDATE providers SET product_plan = 'pro' WHERE id = ?", desk);
const need = customerLimit("pro") + 9;
db.exec("BEGIN");
for (let n = 0; n < need + 1; n += 1) {
  const user = run("INSERT INTO users (provider_id, role, email, name, password_hash, created_at) VALUES (?, 'customer', ?, 'X', 'x', '2026-01-01 10:00')", desk, `x${n}@example.test`).lastInsertRowid;
  run("INSERT INTO customers (user_id, mobile, address, city, status, plan_id, renew_date, installation_date) VALUES (?, '9', 'a', 'b', 'active', ?, '2027-01-04', '2026-01-04')", user, A.id);
}
db.exec("COMMIT");
out.fee = [[getUsage(desk).customers, getUsage(desk).overageDue]];
run("UPDATE customers SET left_on = '2026-12-20', left_used = '2026-12-20', status = 'disconnected' WHERE id IN (SELECT id FROM customers WHERE mobile = '9' LIMIT 20)");
out.fee.push([getUsage(desk).customers, getUsage(desk).overageDue]);
console.log(JSON.stringify(out));
