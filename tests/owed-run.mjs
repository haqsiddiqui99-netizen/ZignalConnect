// Everything a subscriber owes when several bills are due. Run by owed.test.mjs.
const { getDb, many, one, run } = await import("../lib/db.ts");
const { closeDue } = await import("../lib/advance.ts");
const { applyPayment, cancelPayment, closeBill, keepPeriod } = await import("../lib/balance.ts");
const { listDues } = await import("../lib/dues.ts");
const { addDays, addMonths, nowStamp, todayISO } = await import("../lib/format.ts");
const { asLeft } = await import("../lib/leaving.ts");
const { renewalAfterPayment } = await import("../lib/off-days.ts");
const { owedBy } = await import("../lib/owed.ts");
const { importPaymentRows } = await import("../lib/payment-import.ts");
const { getSubscriber, getUpiClaim, listCustomerCharges } = await import("../lib/queries.ts");
const { dueDates, presetReminder, whatsAppReminderValues } = await import("../lib/reminder-text.ts");
const { claimCheck, settleClaim } = await import("../lib/upi-claim.ts");

const db = getDb();
// Only this script uses this database. Keeping it locked saves most of the time.
db.exec("PRAGMA locking_mode = EXCLUSIVE; PRAGMA synchronous = OFF; UPDATE providers SET gstin = '27AAAAA0000A1Z5'");
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const id = one("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id", desk).id;
const plan = one("SELECT plan_id AS id FROM customers WHERE id = ?", id).id;
run("UPDATE customers SET status = 'write_off' WHERE id <> ?", id);
const today = todayISO();
const person = () => getSubscriber(id, desk);
const start = (renews, more = {}) => {
  db.exec("DELETE FROM payments; DELETE FROM cancelled_payments; DELETE FROM upi_claims; DELETE FROM customer_charges; DELETE FROM customer_extra_plans; DELETE FROM customer_discounts");
  run("UPDATE customers SET renew_date = '2020-01-15' WHERE id = ?", id);
  const row = {
    renew_date: renews, installation_date: "2024-01-10", status: "active", promise_on: "", disconnect_unpaid: 0, cut_for: "", bill_cycle: "monthly", plan_cycle: "monthly", plan_amount: 500, plan_frequency: "recurring",
    plan_tax_included: 1, plan_tax_percent: 0, invoice_tax_included: 1, invoice_tax_percent: 0, off_since: "", off_days: 0, bill_from: "", plan_parts: "", left_on: "", left_used: "", left_paid: 0, reminders: 1, mobile: "9876543210", user_code: "owed1", ...more,
  };
  run(`UPDATE customers SET ${Object.keys(row).map((key) => `${key} = ?`).join(", ")} WHERE id = ?`, ...Object.values(row), id);
};
const save = (amount) => {
  const who = person();
  const { kind, lineItems, advance } = applyPayment(who, amount);
  const end = kind === "full" ? renewalAfterPayment(who, today) : who.renew_date;
  const paymentId = Number(run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items) VALUES (?, ?, 'Cash', 'R', ?, ?, ?, '', ?, ?)", id, amount, nowStamp(), today, end, kind, lineItems).lastInsertRowid);
  if (kind === "full") closeBill(who, today, end, paymentId, advance);
  else keepPeriod(paymentId, who);
  return paymentId;
};
const pay = (amount) => {
  const paymentId = save(amount);
  closeDue(id, desk, "Closed by Priya");
  return paymentId;
};
const view = () => {
  const { bills, due, received, balance, next } = owedBy(person());
  return { dates: bills.map((bill) => bill.dueOn), due, received, balance, next };
};
// Four monthly bills are due, whatever today is.
const day = `${addMonths(`${today.slice(0, 7)}-15`, -4).slice(0, 7)}-28`;
const out = { today, due: [0, 1, 2, 3, 4].map((count) => addMonths(day, count)) };

start(day);
out.owed = view();
const row = listDues(desk, "Lumen", id)[0];
out.row = [row.bill, row.balance, row.dates.length, row.dueOn, row.title, row.body];
const first = pay(out.owed.balance);
out.paid = [view(), many("SELECT amount, kind, advance FROM payments ORDER BY id").map((item) => [item.amount, item.kind, item.advance]), person().status];
out.cancelled = [cancelPayment(person(), desk, first, "Bounced", "Priya").ok, view().balance, one("SELECT COUNT(*) AS n FROM payments").n];
pay(1200);
out.some = view();

// One bill, or none due yet: nothing changes.
start(addDays(today, 5));
out.one = [view().dates.length, view().balance, listDues(desk, "Lumen", id)[0].body.includes("Your payment of ₹500")];
start(day);
out.left = owedBy(asLeft(person(), today)).bills.length;
// Off since the first bill: the days off are not billed, so there is no second bill.
start(day, { status: "disconnected", off_since: addDays(day, 1) });
out.off = view().dates.length;

// UPI for everything.
start(day);
const claimFor = (amount) => {
  const claim = Number(run("INSERT INTO upi_claims (provider_id, customer_id, amount, utr, line_items, promo_name, renew_date, status, created_at) VALUES (?, ?, ?, ?, '', '', ?, 'pending', ?)", desk, id, amount, String(400000000000 + amount), person().renew_date, nowStamp()).lastInsertRowid);
  return getUpiClaim(claim, desk);
};
let claim = claimFor(2000);
const check = claimCheck(person(), claim);
const settled = settleClaim(person(), claim, "Priya");
out.upi = [check.gap, settled.kind, settled.left, view().balance, view().dates.length];
start(day);
claim = claimFor(500);
out.upiOne = [claimCheck(person(), claim).gap, settleClaim(person(), claim, "Priya").left];

// A bank list with the whole amount is not held back as "extra".
start(day);
const file = (amount) => importPaymentRows(desk, "Priya", [{ line: 2, cells: { userId: person().user_code, amount: String(amount), date: today, source: "UPI", transactionId: `B${amount}` } }], today);
const done = file(2000);
out.file = [done.imported, done.held, done.skipped, view().balance];

// The list worked out ahead is what closing each bill really gives, for many kinds of account.
let seed = 7;
const pick = (list) => list[((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 16) % list.length];
const cycles = ["weekly", "biweekly", "monthly", "monthly", "quarterly"];
let checked = 0;
let several = 0;
const wrong = [];
db.exec("BEGIN");
for (let round = 0; round < 45; round += 1) {
  const cycle = pick(cycles);
  const renews = addDays(today, -pick([3, 20, 33, 45, 62, 95, 130, 200]));
  const off = pick([0, 0, 1]);
  start(renews, {
    bill_cycle: cycle, plan_cycle: cycle, plan_amount: pick([300, 499, 1000]), plan_frequency: pick(["recurring", "recurring", "recurring", "once"]), plan_billed: 0,
    invoice_tax_included: pick([0, 1]), invoice_tax_percent: pick([0, 18]),
    ...(off ? { status: "disconnected", off_since: addDays(today, -pick([1, 10, 15])) } : { off_days: pick([0, 0, 2]) }),
  });
  if (pick([0, 1])) run("INSERT INTO customer_charges (customer_id, kind, label, frequency, bill_cycle, amount, activated_on, renews_on) VALUES (?, 'other', 'Static IP', 'recurring', ?, 200, '2024-02-01', ?)", id, pick(cycles), addDays(renews, pick([0, 5, 40])));
  if (pick([0, 1])) run("INSERT INTO customer_charges (customer_id, kind, label, frequency, amount, activated_on) VALUES (?, 'router', 'Router', 'once', 700, ?)", id, renews);
  if (pick([0, 1])) run("INSERT INTO customer_extra_plans (customer_id, plan_id, bill_cycle, amount, activated_on, renews_on) VALUES (?, ?, ?, 250, '2024-02-01', ?)", id, plan, pick(cycles), addDays(renews, pick([0, 9])));
  if (pick([0, 1])) run("INSERT INTO customer_discounts (customer_id, name, applies_to, mode, frequency, value) VALUES (?, 'D', 'invoice', ?, ?, 10)", id, pick(["amount", "percent"]), pick(["once", "recurring"]));
  const ahead = owedBy(person());
  const real = [];
  while (real.length < 100) {
    const now = owedBy(person());
    if (real.length > 0 && person().renew_date > today) break;
    real.push([person().renew_date, now.open.due]);
    if (now.open.due <= 0) break;
    save(now.open.due);
  }
  if (real.at(-1)[1] <= 0) continue;
  checked += 1;
  if (real.length > 1) several += 1;
  const said = JSON.stringify([ahead.bills.map((bill) => [bill.dueOn, bill.due]), ahead.next]);
  if (said !== JSON.stringify([real, person().renew_date])) wrong.push([round, said, JSON.stringify([real, person().renew_date])]);
}
db.exec("ROLLBACK");
out.same = [checked > 25, several > 15, wrong.slice(0, 3)];

out.words = [
  dueDates(["2026-09-10"]),
  dueDates(["2026-09-10", "2026-10-10", "2026-11-10"]),
  dueDates(Array.from({ length: 8 }, (_, count) => addMonths("2026-01-10", count))),
  presetReminder("overdue", { plan: "Home", renewDate: "2026-09-10", balance: 1000, dates: ["2026-09-10", "2026-10-10"] }).body,
  whatsAppReminderValues({ name: "A", isp: "B", balance: 2000, plan: "Home", dueOn: today, bills: 4 })[2],
  whatsAppReminderValues({ name: "A", isp: "B", balance: 500, plan: "Home", dueOn: today, bills: 1 })[2],
];
console.log(JSON.stringify(out));
