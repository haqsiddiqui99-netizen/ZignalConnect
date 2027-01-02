// One payment for several bills. Run by several-bills.test.mjs, which reads the JSON it prints.
const { getDb, many, one, run } = await import("../lib/db.ts");
const { closeCoveredBills, closeDue } = await import("../lib/advance.ts");
const { applyPayment, cancelPayment, closeBill, keepPeriod } = await import("../lib/balance.ts");
const { addMonths, makeRef, todayISO } = await import("../lib/format.ts");
const { renewalAfterPayment } = await import("../lib/off-days.ts");
const { owedBy } = await import("../lib/owed.ts");
const { correctPayment } = await import("../lib/payment-fix.ts");
const { receivedStamp } = await import("../lib/payment-date.ts");
const { getSubscriber } = await import("../lib/queries.ts");
const { incomeDocument } = await import("../lib/receipts.ts");

const db = getDb();
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const id = one("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id", desk).id;
run("UPDATE customers SET status = 'write_off' WHERE id <> ?", id);
run("UPDATE providers SET gstin = '27AAAAA0000A1Z5' WHERE id = ?", desk);
const today = todayISO();
const person = () => getSubscriber(id, desk);
const start = (due, taxed = false) => {
  db.exec("DELETE FROM payments; DELETE FROM cancelled_payments; DELETE FROM upi_claims; DELETE FROM customer_charges; DELETE FROM customer_extra_plans; DELETE FROM customer_discounts; DELETE FROM receipt_counters");
  run(
    `UPDATE customers SET installation_date = '2025-01-01', renew_date = ?, bill_day = ?, bill_from = '', status = 'active', promise_on = '', plan_amount = 1000, plan_cycle = 'monthly', bill_cycle = 'monthly', plan_frequency = 'recurring',
     plan_tax_included = 1, plan_tax_percent = 0, invoice_tax_included = ?, invoice_tax_percent = ?, off_since = '', off_days = 0 WHERE id = ?`,
    due, Number(due.slice(8)), taxed ? 0 : 1, taxed ? 18 : 0, id,
  );
};
/** As the desk records it. */
const pay = (amount) => {
  const who = person();
  const { kind, lineItems, advance } = applyPayment(who, amount);
  const end = kind === "full" ? renewalAfterPayment(who, today) : who.renew_date;
  const paymentId = Number(
    run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items) VALUES (?, ?, 'Cash', ?, ?, ?, ?, '', ?, ?)",
      id, amount, makeRef(), receivedStamp(today), who.renew_date > today ? today : who.renew_date, end, kind, lineItems).lastInsertRowid);
  if (kind === "full") closeBill(who, today, end, paymentId, advance);
  else keepPeriod(paymentId, who);
  closeDue(id, desk, "Closed by Priya", today);
  return paymentId;
};
const doc = (paymentId) => incomeDocument(paymentId, { role: "admin", providerId: desk, uid: 0 });
const short = (paymentId) => {
  const { title, number, total, lines, taxes, taxable, reference } = doc(paymentId);
  return { title, number, total, amounts: lines.map((line) => line.amount), last: lines.at(-1).description, adds: lines.reduce((sum, line) => sum + line.amount, 0) === total, taxes: taxes ?? null, taxable, reference };
};
const advances = () => many("SELECT id, receipt_no, paid_from FROM payments WHERE method = 'Advance' ORDER BY id").map((row) => ({ ...row }));
const twoBack = addMonths(`${today.slice(0, 7)}-01`, -2);
const out = {};

// Three bills behind, all paid at once.
start(twoBack);
out.owed = owedBy(person()).balance;
const all = pay(3000);
out.all = short(all);
out.period = doc(all).period;
out.names = new Set(doc(all).lines.map((line) => line.description)).size;
out.linked = advances().map((row) => [row.receipt_no, row.paid_from === String(all)]);
out.bill = short(advances()[0].id);
out.due = person().renew_date === addMonths(twoBack, 3);
// The next money gets the next number.
out.nextNumber = doc(pay(1000)).number;

// Enough for one and a half: the rest goes toward a bill that is already due.
start(twoBack);
out.half = short(pay(1500));
out.halfThen = short(pay(1500));

// Two bills and one month ahead.
start(addMonths(twoBack, 1));
const ahead = pay(3000);
out.ahead = short(ahead);
closeCoveredBills(addMonths(twoBack, 3));
out.aheadLater = [short(ahead).amounts, short(advances().at(-1).id).reference];

// A part payment first, then the rest of all three.
start(twoBack);
pay(400);
out.afterPart = short(pay(2600));

// GST on top of each bill.
start(twoBack, true);
out.taxed = short(pay(3540));
out.taxedBill = short(advances()[0].id);

// Money from two payments.
start(addMonths(today, 1));
const first = pay(1600);
const second = pay(300);
run("UPDATE customers SET plan_amount = 800 WHERE id = ?", id);
run("UPDATE customers SET renew_date = ? WHERE id = ?", today, id);
closeDue(id, desk, "Closed automatically", today);
out.two = [advances().at(-1).paid_from === `${first},${second}`, short(advances().at(-1).id).reference];

// Cancelling keeps the receipt as it was given, and opens all three bills.
start(twoBack);
const bounced = pay(3000);
out.cancel = [cancelPayment(person(), desk, bounced, "Cheque bounced", "Priya").ok, doc(bounced).status, doc(bounced).lines.map((line) => line.amount), person().renew_date === twoBack, owedBy(person()).balance];
start(twoBack);
const noted = pay(3000);
correctPayment(person(), noted, { amount: 3000, method: "UPI", note: "GPay" }, "", "Priya");
out.corrected = [short(noted).amounts, doc(noted).method];

// From before: nothing changes on a receipt, and a bill closed now still says where its money is.
start(today);
const old = pay(3000);
run("UPDATE payments SET paid_from = NULL, receipt_snapshot = '' WHERE id = ?", old);
run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items, receipt_no) VALUES (?, 0, 'Advance', 'X', ?, ?, ?, '', 'full', ?, 'SR/26-27/00099')",
  id, receivedStamp(today), today, person().renew_date, JSON.stringify([{ description: "Home", amount: 1000 }, { description: "Part payments received earlier", amount: -1000 }]));
const oldBill = one("SELECT MAX(id) AS id FROM payments").id;
run("UPDATE payments SET advance = 1000 WHERE id = ?", oldBill);
out.old = [short(old).last, short(oldBill).title, short(oldBill).number, short(oldBill).total];
closeCoveredBills(person().renew_date);
out.oldNext = [advances().at(-1).paid_from === String(old), short(advances().at(-1).id).title];
console.log(JSON.stringify(out));
db.close();
