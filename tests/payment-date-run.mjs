// The day a payment was received. Run by payment-date.test.mjs, with the clock on 2 January 2027.
const RealDate = Date;
const noon = RealDate.parse("2027-01-02T12:00:00+05:30");
globalThis.Date = class extends RealDate {
  constructor(...args) {
    if (args.length) super(...args);
    else super(noon);
  }
  static now() {
    return noon;
  }
};
const { getDb, many, one, run } = await import("../lib/db.ts");
const { applyPayment, closeBill, keepPeriod } = await import("../lib/balance.ts");
const { doublePayment } = await import("../lib/double-payment.ts");
const { formatStamp, makeRef, todayISO } = await import("../lib/format.ts");
const { renewalAfterPayment } = await import("../lib/off-days.ts");
const { isOld, receivedProblem, receivedStamp } = await import("../lib/payment-date.ts");
const { correctPayment } = await import("../lib/payment-fix.ts");
const { importPaymentRows, listHeldPayments, referenceProblem } = await import("../lib/payment-import.ts");
const { collectionReport, getSubscriber, subscriberCredit } = await import("../lib/queries.ts");
const { incomeDocument } = await import("../lib/receipts.ts");

const db = getDb();
const today = todayISO();
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const id = one("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id", desk).id;
const person = () => getSubscriber(id, desk);
const out = {};
const start = (due = "2026-12-28") => {
  db.exec("DELETE FROM payments; DELETE FROM import_held; DELETE FROM upi_claims; DELETE FROM customer_discounts; DELETE FROM customer_charges; DELETE FROM customer_extra_plans; DELETE FROM billing_changes");
  run("UPDATE customers SET user_code = 'amehta1', installation_date = '2026-06-01', renew_date = ?, bill_day = ?, bill_from = '', status = 'active', plan_amount = 999, plan_cycle = 'monthly', bill_cycle = 'monthly', off_since = '', off_days = 0 WHERE id = ?", due, Number(due.slice(8)), id);
};
/** As recordPayment saves it. */
const pay = (receivedOn = today, reference = makeRef(), amount = 999) => {
  const who = person();
  const { kind, lineItems, advance } = applyPayment(who, amount);
  const end = kind === "full" ? renewalAfterPayment(who, today) : who.renew_date;
  const paymentId = Number(
    run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items) VALUES (?, ?, 'UPI', ?, ?, ?, ?, 'Recorded by Priya', ?, ?)",
      id, amount, reference, receivedStamp(receivedOn, today), who.renew_date > receivedOn ? receivedOn : who.renew_date, end, kind, lineItems).lastInsertRowid);
  if (kind === "full") closeBill(who, today, end, paymentId, advance);
  else keepPeriod(paymentId, who);
  return paymentId;
};
const bank = (date, transactionId = "412345678901") => {
  const { imported, held, skipped } = importPaymentRows(desk, "Priya", [{ line: 2, cells: { userId: "amehta1", amount: "999", date, source: "UPI", transactionId } }]);
  return [imported, held, skipped, person().renew_date];
};
const figures = (paymentId) => [
  incomeDocument(paymentId, { role: "admin", providerId: desk, uid: 0 }).when,
  collectionReport(desk).total,
  Number(subscriberCredit(person()).value[0]),
  person().renew_date,
];

out.problems = ["2027-01-03", "2026-02-30", "", "2027-01-02", "2026-12-28"].map((day) => receivedProblem(day) !== "");
out.old = [isOld("2026-01-01"), isOld("2026-01-03")];
out.stamps = [receivedStamp(today), receivedStamp("2026-12-28"), formatStamp("2026-12-28 00:00")];

// The day goes on the receipt, in the report and in the rating, and the next due date is the same.
start();
out.typedToday = figures(pay());
start();
out.realDay = figures(pay("2026-12-28"));

// The bank list has the same money. It is never recorded a second time without asking.
start();
pay();
out.bankLate = [bank("2026-12-28"), /already has a payment of ₹999/.test(listHeldPayments(desk)[0].reasons[0])];
start();
pay("2026-12-28");
out.bankReal = bank("2026-12-28");
start();
pay("2026-12-28", "412345678901");
out.bankReference = bank("2026-12-28");
// Last month's payment, and one the bank list dated itself, are not the same money.
start();
pay();
out.lastMonth = doublePayment(person(), 999, "", "2026-12-02");
start();
pay("2027-01-01", "998877665544");
out.dated = doublePayment(person(), 999, "", "2026-12-20");

// A hand entry after the bank list is asked about on its real day.
start();
bank("2026-12-28");
out.handAfter = Boolean(doublePayment(person(), 999, "", "2026-12-28"));

// References.
out.reference = [referenceProblem(desk, "412345678901"), referenceProblem(desk, "1".repeat(65)), referenceProblem(desk, "555555555555")];
run("INSERT INTO upi_claims (provider_id, customer_id, amount, utr, line_items, promo_name, renew_date, status, created_at) VALUES (?, ?, 999, '555555555555', '[]', '', ?, 'pending', '2027-01-01 09:00')", desk, id, today);
out.reported = referenceProblem(desk, "555555555555");

// The owner corrects the day.
start();
const wrong = pay();
const number = one("SELECT receipt_no FROM payments WHERE id = ?", wrong).receipt_no;
const fix = (paymentId, receivedOn) => {
  const row = one("SELECT amount, method, note FROM payments WHERE id = ?", paymentId);
  return correctPayment(person(), paymentId, { ...row, receivedOn }, "", "Priya");
};
out.fixed = [fix(wrong, "2026-12-28").ok, figures(wrong), one("SELECT receipt_no FROM payments WHERE id = ?", wrong).receipt_no === number];
out.history = many("SELECT * FROM billing_changes WHERE customer_id = ?", id).map((row) => JSON.stringify(row)).filter((row) => row.includes("Received on")).length;
out.same = fix(wrong, "2026-12-28").notice;
out.otherYear = fix(wrong, "2026-03-30");
// Paid before the due date, and then corrected to a later day that is still before it.
start("2027-01-20");
const early = pay("2026-12-20");
fix(early, "2026-12-30");
out.early = [one("SELECT period_start FROM payments WHERE id = ?", early).period_start, Number(subscriberCredit(person()).value[0])];
start();
const part = pay(today, makeRef(), 400);
fix(part, "2026-12-27");
out.part = { ...one("SELECT paid_at, period_start, kind, amount FROM payments WHERE id = ?", part) };
console.log(JSON.stringify(out));
