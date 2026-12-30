// The due date after a late payment. Run by off-days.test.mjs, which moves the clock with FAKE_DAY.
const { getDb, one, run } = await import("../lib/db.ts");
const { applyPayment, cancelPayment, closeBill } = await import("../lib/balance.ts");
const { closeCoveredBills } = await import("../lib/advance.ts");
const { nextDue, renewalAfterInstallation } = await import("../lib/bill-cycle.ts");
const { importPaymentRows } = await import("../lib/payment-import.ts");
const { nextDueText, noteAddedOff, noteLineStatus, offDays, renewalAfterPayment } = await import("../lib/off-days.ts");
const { cutUnpaidLines } = await import("../lib/promise-pay.ts");
const { getSubscriber, getUpiClaim } = await import("../lib/queries.ts");
const { settleClaim } = await import("../lib/upi-claim.ts");

const db = getDb();
const RealDate = Date;
let day = "2026-01-01";
/** Noon in India on `day`, for everything that asks for the time. */
globalThis.Date = class extends RealDate {
  constructor(...args) {
    if (args.length) super(...args);
    else super(RealDate.parse(`${day}T12:00:00+05:30`));
  }
  static now() {
    return RealDate.parse(`${day}T12:00:00+05:30`);
  }
};
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const id = one("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id", desk).id;
run("UPDATE providers SET line_kind = '', closed_at = ''");
run("UPDATE customers SET status = 'write_off', user_code = 'person' || id");
const person = () => getSubscriber(id, desk);
const start = (due = "2026-01-01", { cut = 0, cycle = "monthly" } = {}) => {
  day = due;
  db.exec("DELETE FROM payments; DELETE FROM upi_claims; DELETE FROM import_held; DELETE FROM customer_charges; DELETE FROM customer_extra_plans; DELETE FROM customer_discounts");
  run("UPDATE customers SET renew_date = ?, status = 'active', promise_on = '', promise_was_down = 0, disconnect_unpaid = ?, cut_for = '', off_since = '', off_days = 0, bill_cycle = ?, plan_cycle = ?, plan_amount = 1000, plan_tax_included = 1, invoice_tax_included = 1, plan_frequency = 'recurring' WHERE id = ?", due, cut, cycle, cycle, id);
};
const status = (value, on) => {
  day = on;
  run("UPDATE customers SET status = ? WHERE id = ?", value, id);
  noteLineStatus(id);
};
const pay = (on, amount = 1000) => {
  day = on;
  const who = person();
  const { kind, lineItems, advance } = applyPayment(who, amount);
  const end = renewalAfterPayment(who);
  const paymentId = Number(run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items) VALUES (?, ?, 'Cash', 'R', ?, ?, ?, '', ?, ?)", id, amount, `${on} 12:00`, who.renew_date, end, kind, lineItems).lastInsertRowid);
  closeBill(who, on, end, paymentId, advance);
  return paymentId;
};
const next = () => person().renew_date;
const out = {};

start();
pay("2026-01-11");
out.on = next();

start();
status("disconnected", "2026-01-01");
out.text = nextDueText({ ...person() }, "2026-01-11");
pay("2026-01-11");
out.off = [next(), person().status, person().off_since, person().off_days];

start();
status("disconnected", "2026-01-06");
pay("2026-01-11");
out.partOff = next();

start("2026-01-01", { cut: 1 });
day = "2026-01-02";
await cutUnpaidLines();
out.autoCut = [person().status, person().off_since];
pay("2026-01-12");
out.autoCutPaid = next();

// Off for four days, back on with a promise, paid later.
start();
status("disconnected", "2026-01-03");
status("active", "2026-01-07");
status("active", "2026-01-08");
pay("2026-01-15");
out.promise = next();

// Off twice on one bill.
start();
status("suspended", "2026-01-02");
status("active", "2026-01-04");
status("disconnected", "2026-01-10");
pay("2026-01-13");
out.twice = next();

// Paused before the bill was due: those days are on the bill already paid.
start("2026-02-01");
status("suspended", "2026-01-20");
out.beforeDue = [offDays(person(), "2026-01-28"), offDays(person(), "2026-02-01"), offDays(person(), "2026-02-05")];

start("2026-02-01");
pay("2026-01-28");
out.early = next();

start("2026-01-01");
const months = [];
for (let count = 0; count < 12; count += 1) {
  months.push(next().slice(8));
  pay(nextDue(next(), "weekly"));
}
out.year = [new Set(months).size, next()];

start("2026-01-01");
pay("2026-03-10");
out.behind = [next(), nextDueText(person(), "2026-03-10")];
pay("2026-03-10", 2000);
out.caughtUp = [closeCoveredBills(), next()];

start("2026-01-01", { cycle: "quarterly" });
run("INSERT INTO customer_charges (customer_id, kind, label, frequency, bill_cycle, amount, renews_on) VALUES (?, 'service', 'Rent', 'recurring', 'quarterly', 100, '2026-01-01')", id);
status("disconnected", "2026-01-01");
pay("2026-01-11", 1100);
out.lines = [next(), one("SELECT renews_on AS at FROM customer_charges WHERE customer_id = ?", id).at];

// Cancelling opens the bill again, and paying it again gives the same date.
start();
status("disconnected", "2026-01-01");
const wrong = pay("2026-01-11");
out.cancelled = [cancelPayment(person(), desk, wrong, "Bounced", "Priya").ok, next(), person().off_days];
pay("2026-01-11");
out.again = next();

start();
status("disconnected", "2026-01-01");
day = "2026-01-11";
const claim = Number(run("INSERT INTO upi_claims (provider_id, customer_id, amount, utr, line_items, renew_date, status, created_at) VALUES (?, ?, 1000, '123456789012', '[]', '2026-01-01', 'pending', '2026-01-05 10:00')", desk, id).lastInsertRowid);
settleClaim(person(), getUpiClaim(claim, desk), "Priya");
out.upi = [next(), one("SELECT period_start AS at FROM payments").at];

// The bank had the money on the 3rd, but the line came back on the 11th.
const file = () => importPaymentRows(desk, "Priya", [{ line: 2, cells: { userId: `person${id}`, amount: "1000", date: "2026-01-03", source: "UPI", transactionId: "B1" } }]).imported;
start();
day = "2026-01-11";
out.imported = [file(), next()];
start();
status("disconnected", "2026-01-04");
day = "2026-01-11";
out.importedOff = [file(), next()];

run("UPDATE customers SET status = 'disconnected', renew_date = '2026-01-01', off_since = '', off_days = 0 WHERE id = ?", id);
noteAddedOff(id);
out.added = [person().off_since, offDays(person(), "2026-01-11")];

out.install = ["2021-03-05", "2026-12-20", "2026-12-31", "2026-11-30", "2027-02-01"].map((date) => renewalAfterInstallation(date, "monthly", "2026-12-31"));
out.installWeekly = renewalAfterInstallation("2026-01-01", "weekly", "2026-01-16");
console.log(JSON.stringify(out));
