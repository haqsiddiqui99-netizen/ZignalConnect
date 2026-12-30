// What an ISP owes Zignal, and plans paid online. Run by desk-billing.test.mjs, first with "old" to make a database from before terms.
const phase = process.argv[2];
process.env.RAZORPAY_KEY_ID = "test-id";
process.env.RAZORPAY_KEY_SECRET = "test-secret";

const { getDb, many, one, run } = await import("../lib/db.ts");
const B = await import("../lib/desk-billing.ts");
const { addDays, addMonths, todayISO } = await import("../lib/format.ts");
const { getProvider } = await import("../lib/queries.ts");
const { deskDocument, listDeskCharges } = await import("../lib/receipts.ts");
const { settleUpgradePayment } = await import("../lib/razorpay.ts");

const db = getDb();
const today = todayISO();
// Every call through lib/db.ts brings the tables up to date, so the old ones are filled with this.
const raw = (sql, ...values) => db.prepare(sql).run(...values);
const rows = (id) => many("SELECT * FROM desk_payments WHERE provider_id = ? ORDER BY id", id);
const desk = (fields = {}) => {
  const id = Number(run("INSERT INTO providers (name, created_at, product_plan, agent_name) VALUES ('Desk', '2026-01-10 10:00', 'ultra', 'Agent')").lastInsertRowid);
  for (const [name, value] of Object.entries(fields)) run(`UPDATE providers SET ${name} = ? WHERE id = ?`, value, id);
  return id;
};
let person = 0;
const addStaff = (id, count) => {
  for (let n = 0; n < count; n += 1) {
    person += 1;
    run("INSERT INTO users (email, password_hash, role, name, created_at, provider_id, is_owner) VALUES (?, 'x', 'admin', 'S', '2026-01-01', ?, 0)", `s${person}@x.test`, id);
  }
};
const order = (id, plan, term, amount, extra = {}) => {
  const values = { provider_id: id, product_plan: plan, subscriber_base: 100, plan_label: `${plan} ${term}`, plan_amount: amount, tax: 0, total: amount, gst_mode: "none", status: "pending", created_at: `${today} 10:00`, billing_term: term, ...extra };
  const names = Object.keys(values);
  return Number(run(`INSERT INTO upgrade_orders (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`, ...Object.values(values)).lastInsertRowid);
};

if (phase === "old") {
  // Puts the tables back as they were before terms, with invoices and an online payment from then.
  const { sql } = one("SELECT sql FROM sqlite_master WHERE name = 'desk_payments'");
  db.exec("DROP TABLE desk_payments");
  db.exec(sql.replace(/,\s*covers_from TEXT[\s\S]*$/, ", UNIQUE(provider_id, period))"));
  db.exec("ALTER TABLE upgrade_orders DROP COLUMN desk_payment_id");
  db.exec("ALTER TABLE upgrade_orders DROP COLUMN invoice");
  const id = Number(raw("INSERT INTO providers (name, created_at, product_plan, billing_term) VALUES ('Old desk', '2026-01-31 10:00', 'ultra', 'yearly')").lastInsertRowid);
  const add = (period, paid) =>
    raw(
      "INSERT INTO desk_payments (provider_id, period, plan_label, plan_amount, overage_amount, taxable, tax, total, gst_mode, seller_name, buyer_name, issued_at, paid_at) VALUES (?, ?, 'Ultra', 3499, 0, 3499, 0, 3499, 'none', 'Z', 'D', ?, ?)",
      id,
      period,
      `${period}-01 09:00`,
      paid,
    );
  add("2026-01", "2026-02-01 10:00");
  add("2026-02", "");
  add("2026-05", "");
  raw(
    "INSERT INTO upgrade_orders (provider_id, product_plan, subscriber_base, plan_label, plan_amount, tax, total, gst_mode, status, created_at, paid_at, billing_term, gateway_payment_id) VALUES (?, 'ultra', 100, 'Ultra · Yearly', 34990, 0, 34990, 'none', 'paid', '2026-04-10 10:00', '2026-04-10 10:05', 'yearly', 'pay_old')",
    id,
  );
  console.log(JSON.stringify({ id, old: !db.prepare("PRAGMA table_info(desk_payments)").all().some((column) => column.name === "covers_from") }));
  db.close();
  process.exit(0);
}

const out = {};
const oldId = Number(process.argv[3]);
out.moved = rows(oldId).map((r) => [r.period, r.total, r.paid_at !== "", r.covers_from, r.covers_to, r.order_id > 0]);
out.movedTwice = listDeskCharges(oldId).filter((r) => r.twice).map((r) => r.period);
out.movedNext = B.nextDeskFeeDate(getProvider(oldId), "2026-06-01");
out.movedText = deskDocument(rows(oldId)[0].id, { kind: "operator" }).lines[0].description;
B.ensureDeskCharge(oldId, "2026-05-20");
out.movedKept = rows(oldId).length;
const double = rows(oldId).find((r) => r.period === "2026-05").id;
out.dropped = B.dropDoubleFee(double).left;
out.droppedGone = listDeskCharges(oldId).every((r) => r.id !== double);
out.notDouble = B.dropDoubleFee(rows(oldId).find((r) => r.period === "2026-02").id);

// The fault: a year paid online after the trial, with an invoice open.
const start = addDays(today, -6);
const yearly = desk({ trial_ends: start });
B.ensureDeskCharge(yearly);
out.monthly = rows(yearly).map((r) => [r.total, r.covers_from === start, r.covers_to === addMonths(start, 1)]);
out.late = B.lateDeskFee(yearly) === start;
const paidOrder = order(yearly, "ultra", "yearly", 34990);
const real = globalThis.fetch;
globalThis.fetch = async (url) => Response.json({ id: String(url).split("/").at(-1), order_id: null, amount: 3499000, currency: "INR", status: "captured", notes: { upgrade_order_id: String(paidOrder) } });
out.settled = (await settleUpgradePayment("pay_1")).ok;
out.again = (await settleUpgradePayment("pay_1")).already;
globalThis.fetch = real;
B.ensureDeskCharge(yearly);
out.yearly = rows(yearly).map((r) => [r.total, r.paid_at !== "", r.reference, r.covers_from === start, r.covers_to === addMonths(start, 12)]);
out.yearlyNext = B.nextDeskFeeDate(getProvider(yearly)) === addMonths(start, 12);
out.yearlyDesk = [getProvider(yearly).billing_term, getProvider(yearly).trial_ends, B.lateDeskFee(yearly), B.deskTerm(getProvider(yearly)).renewable];
out.commission = many("SELECT commission FROM agent_commissions WHERE provider_id = ?", yearly).map((r) => r.commission);
out.receipt = (({ status, lines, total }) => [status, lines.length, total])(deskDocument(rows(yearly)[0].id, { kind: "desk", role: "admin", providerId: yearly }));
// Months inside the year: nothing, except extra staff.
const inside = addMonths(today, 2);
B.ensureDeskCharge(yearly, inside);
out.insideNothing = rows(yearly).length;
addStaff(yearly, 200);
B.ensureDeskCharge(yearly, inside);
out.insideExtras = rows(yearly).slice(1).map((r) => [r.plan_amount, r.total === r.staff_overage_amount && r.total > 0, r.covers_to]);
// The year ends.
B.ensureDeskCharge(yearly, addMonths(start, 12));
out.secondYear = rows(yearly).filter((r) => r.covers_to).slice(1).map((r) => [r.plan_amount, r.covers_from === addMonths(start, 12), r.covers_to === addMonths(start, 24)]);

// Terms billed at the term's price, one invoice each.
const quarterly = desk({ trial_ends: start, billing_term: "quarterly" });
B.ensureDeskCharge(quarterly);
B.ensureDeskCharge(quarterly);
out.quarterly = rows(quarterly).map((r) => [r.total, r.covers_to === addMonths(start, 3)]);
B.payDeskInvoice(rows(quarterly)[0].id, "UPI", "UTR1");
out.paidTrialOver = getProvider(quarterly).trial_ends;
out.payTwice = B.payDeskInvoice(rows(quarterly)[0].id, "UPI", "UTR2");
// Unpaid months keep adding up.
const unpaid = desk({ trial_ends: "2026-03-10" });
for (const day of ["2026-03-11", "2026-04-05", "2026-04-10", "2026-05-12"]) B.ensureDeskCharge(unpaid, day);
out.unpaid = rows(unpaid).map((r) => [r.covers_from, r.covers_to]);
out.unpaidNext = B.nextDeskFeeDate(getProvider(unpaid), "2026-05-12");

// Paid during the trial: the term starts when the trial ends.
const trial = desk({ trial_ends: addDays(today, 10) });
B.markUpgradePaid(order(trial, "ultra", "monthly", 3499), "p");
B.ensureDeskCharge(trial);
out.trial = rows(trial).map((r) => [r.covers_from === addDays(today, 10), r.paid_at !== ""]);
// Renewed early: the next term follows the paid one.
B.markUpgradePaid(order(trial, "ultra", "monthly", 3499), "p");
out.renewed = rows(trial)[1].covers_from === rows(trial)[0].covers_to;

// Moves to another plan with half a term left. 15 of 30 days of 2000 is 1000, worth a quarter of a month at 4000.
const move = desk({ product_plan: "pro" });
B.markUpgradePaid(order(move, "pro", "monthly", 2000), "p");
run("UPDATE desk_payments SET covers_from = ?, covers_to = ? WHERE provider_id = ?", addDays(today, -15), addDays(today, 15), move);
B.markUpgradePaid(order(move, "ultra", "monthly", 4000), "p");
const moved = rows(move).at(-1);
const base = addMonths(today, 1);
const monthDays = Math.round((Date.parse(base) - Date.parse(today)) / 86_400_000);
out.move = [moved.covers_from === today, moved.covers_to === addDays(base, Math.floor(monthDays / 4)), getProvider(move).product_plan];
out.moveNext = B.nextDeskFeeDate(getProvider(move)) === moved.covers_to;

// An open invoice with extras: the plan is paid, the extras stay owed.
const extras = desk({ trial_ends: start });
addStaff(extras, 200);
B.ensureDeskCharge(extras);
const owed = rows(extras)[0].staff_overage_amount;
B.markUpgradePaid(order(extras, "ultra", "monthly", 3499, { promo_code: "FREE", promo_off: 3499 }), "");
out.extras = rows(extras).map((r) => [r.plan_amount, r.total === (r.order_id ? 0 : owed), r.paid_at !== "", r.method]);

// One invoice paid online. It grows meanwhile, and the extra waits for the next one.
const invoice = desk({ trial_ends: start });
B.ensureDeskCharge(invoice);
const pay = B.openInvoiceOrder(rows(invoice)[0].id, invoice);
const get = (id) => one("SELECT * FROM upgrade_orders WHERE id = ?", id);
out.problemNone = B.orderProblem(get(pay));
addStaff(invoice, 200);
B.syncDeskOverflow(invoice);
out.problemGrown = /has changed/.test(B.orderProblem(get(pay)));
B.markUpgradePaid(pay, "pay_9");
B.syncDeskOverflow(invoice);
out.invoicePaid = rows(invoice).map((r) => [r.total, r.reference, r.unbilled_staff > 0]);
out.problemPaid = /already closed/.test(B.orderProblem(get(pay)));
out.otherDesk = B.openInvoiceOrder(rows(unpaid)[0].id, invoice);
const closed = desk({ closed_at: "2026-02-01", trial_ends: "2026-01-20" });
B.ensureDeskCharges();
out.closed = rows(closed).length;
console.log(JSON.stringify(out));
db.close();
