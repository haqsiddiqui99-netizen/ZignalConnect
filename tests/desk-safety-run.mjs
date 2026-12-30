// Automatic disconnects, cancelled payments, part-payment tax and the admin's sign-in code. Run by desk-safety.test.mjs.
import { createHmac } from "node:crypto";
const { getDb, run, one } = await import("../lib/db.ts");
const { applyPayment, cancelPayment, closeBill, openBill } = await import("../lib/balance.ts");
const { listBillingChanges } = await import("../lib/billing-history.ts");
const { addDays, nowStamp, todayISO } = await import("../lib/format.ts");
const { checkOperatorCode, confirmOperatorSecret, operatorCodeOn, pendingOperatorSecret } = await import("../lib/operator-code.ts");
const { cutUnpaidLines } = await import("../lib/promise-pay.ts");
const { renewalAfterPayment } = await import("../lib/off-days.ts");
const { getSubscriber } = await import("../lib/queries.ts");
const { incomeDocument } = await import("../lib/receipts.ts");
const { matchTotp, newTotpSecret, recoveryCodes } = await import("../lib/totp.ts");

const db = getDb();
db.exec("UPDATE providers SET gstin = '27AAAAA0000A1Z5'"); // GST is only shown for a registered ISP.
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const ids = db.prepare("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id").all(desk).map((row) => row.id);
const today = todayISO();
const at = (clock, day = today) => Date.parse(`${day}T${clock}:00+05:30`);
const status = (id) => getSubscriber(id, desk).status;
db.exec("DELETE FROM payments");
const reset = () =>
  run("UPDATE customers SET status = 'active', renew_date = ?, plan_amount = 1000, disconnect_unpaid = 1, promise_on = '', cut_for = ''", addDays(today, -1));
const out = {};

// Disconnect on non-pay
const [plain, off, dueToday, promised, claimed, paused, partly, paid] = ids;
reset();
run("UPDATE customers SET disconnect_unpaid = 0 WHERE id = ?", off);
run("UPDATE customers SET renew_date = ? WHERE id = ?", today, dueToday);
run("UPDATE customers SET promise_on = ? WHERE id = ?", addDays(today, 3), promised);
run("INSERT INTO upi_claims (provider_id, customer_id, amount, utr, renew_date, created_at) VALUES (?, ?, 1000, '1', '', '')", desk, claimed);
run("UPDATE customers SET status = 'suspended' WHERE id = ?", paused);
const part = (id, amount, items = "") =>
  Number(
    run(
      "INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items) VALUES (?, ?, 'Cash', ?, ?, ?, ?, '', 'partial', ?)",
      id, amount, `P${amount}`, nowStamp(), today, today, items,
    ).lastInsertRowid,
  );
part(partly, 400);
part(paid, 1000);
out.night = await cutUnpaidLines(at("08:59"));
out.evening = await cutUnpaidLines(at("20:00"));
out.morning = await cutUnpaidLines(at("09:00"));
out.states = Object.fromEntries(Object.entries({ plain, off, dueToday, promised, claimed, paused, partly, paid }).map(([name, id]) => [name, status(id)]));
out.cutHistory = listBillingChanges(plain, 1)[0];
run("UPDATE customers SET status = 'active' WHERE id = ?", plain);
await cutUnpaidLines(at("10:00"));
out.backOn = status(plain);
run("UPDATE customers SET renew_date = ? WHERE id = ?", today, plain);
await cutUnpaidLines(at("10:00", addDays(today, 1)));
out.nextBill = status(plain);
// A router that does not answer leaves the line as it is.
reset();
run("UPDATE customers SET disconnect_unpaid = 0 WHERE id <> ?", plain);
run("UPDATE customers SET line_name = 'arjun' WHERE id = ?", plain);
run("UPDATE providers SET line_kind = 'mikrotik', line_host = '127.0.0.1', line_port = 9, line_user = 'x', line_secret = 'x' WHERE id = ?", desk);
out.routerDown = { ...(await cutUnpaidLines(at("10:00"))), status: status(plain) };
run("UPDATE providers SET line_kind = '' WHERE id = ?", desk);

// Cancelling payments
reset();
db.exec("DELETE FROM payments; DELETE FROM customer_charges; DELETE FROM customer_extra_plans; DELETE FROM customer_discounts");
const id = plain;
const due = addDays(today, -1);
run("INSERT INTO customer_charges (customer_id, kind, label, frequency, bill_cycle, amount, billed) VALUES (?, 'router', 'Router', 'once', '', 200, 0)", id);
run("INSERT INTO customer_charges (customer_id, kind, label, frequency, bill_cycle, amount, billed) VALUES (?, 'router', 'Old router', 'once', '', 50, 1)", id);
run("INSERT INTO customer_charges (customer_id, kind, label, frequency, bill_cycle, amount, renews_on) VALUES (?, 'service', 'Care', 'recurring', 'monthly', 100, ?)", id, due);
run("INSERT INTO customer_discounts (customer_id, name, applies_to, mode, frequency, value) VALUES (?, 'Once', 'invoice', 'amount', 'once', 30)", id);
run("INSERT INTO customer_extra_plans (customer_id, plan_id, bill_cycle, amount, label, activated_on, renews_on) VALUES (?, (SELECT MIN(id) FROM plans), 'monthly', 300, 'IP', ?, ?)", id, due, due);
const person = () => getSubscriber(id, desk);
const state = () => ({
  bill: (({ due: total, balance, partPaid }) => ({ total, balance, partPaid }))(openBill(person())),
  renews: person().renew_date,
  charges: db.prepare("SELECT label, billed, renews_on FROM customer_charges WHERE customer_id = ? ORDER BY id").all(id),
  extras: db.prepare("SELECT renews_on FROM customer_extra_plans WHERE customer_id = ?").all(id),
  discounts: db.prepare("SELECT billed FROM customer_discounts WHERE customer_id = ?").all(id),
});
const pay = (amount) => {
  const who = person();
  const { kind, lineItems, advance } = applyPayment(who, amount);
  const end = kind === "full" ? renewalAfterPayment(who, today) : who.renew_date;
  const saved = run(
    "INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items) VALUES (?, ?, 'Cash', ?, ?, ?, ?, '', ?, ?)",
    id, amount, `R${amount}`, nowStamp(), today, end, kind, lineItems,
  );
  const paymentId = Number(saved.lastInsertRowid);
  if (kind === "full") closeBill(who, today, end, paymentId, advance);
  return paymentId;
};
const cancel = (paymentId) => cancelPayment(person(), desk, paymentId, "Entered twice", "Priya");
out.before = state();
const first = pay(570);
const closing = pay(1000);
out.closed = state();
const early = pay(10);
out.oldRefused = cancel(first);
out.reopened = cancel(closing);
out.afterCancel = state();
cancel(early);
out.partCancelled = cancel(first);
out.restored = state();
out.receipt = incomeDocument(closing, { role: "admin", providerId: desk, uid: 0 });
out.otherDesk = incomeDocument(closing, { role: "admin", providerId: desk + 1, uid: 0 });
out.paymentHistory = listBillingChanges(id, 10, "payments").map((row) => [row.name, row.action, row.changed_by]);
const again = pay(1570);
out.newId = again > closing;
run("UPDATE customers SET renew_date = ? WHERE id = ?", addDays(today, 90), id);
out.movedRefused = cancel(again);
run("UPDATE payments SET undo = '' WHERE id = ?", again);
out.noUndoRefused = cancel(again);

// Tax on a part payment
db.exec("DELETE FROM payments; DELETE FROM customer_charges; DELETE FROM customer_extra_plans; DELETE FROM customer_discounts");
reset();
run("UPDATE customers SET plan_tax_included = 0, plan_tax_percent = 12, invoice_tax_included = 1 WHERE id = ?", id);
const view = (paymentId) => {
  const { lines, taxes, taxable, total } = incomeDocument(paymentId, { role: "admin", providerId: desk, uid: 0 });
  return { line: lines[0].amount, taxes, taxable, total };
};
const some = pay(560);
out.part = view(some);
run("UPDATE payments SET amount = 280, receipt_snapshot = '' WHERE id = ?", some);
out.partCorrected = view(some);
out.partBefore = view(part(id, 118));

// Sign-in code. The secret and codes are the RFC 6238 examples.
const rfc = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
out.rfc = [[59, "287082"], [1111111109, "081804"], [20000000000, "353130"]].map(([seconds, code]) => matchTotp(rfc, code, 0, seconds * 1000) > 0);
out.rfcLate = matchTotp(rfc, "287082", 0, 150_000);
const operator = one("SELECT id FROM platform_admins").id;
out.offAtFirst = operatorCodeOn(operator);
const secret = pendingOperatorSecret(operator);
out.sameSecret = secret === pendingOperatorSecret(operator) && secret !== newTotpSecret();
const codeNow = () => {
  const bits = [...secret].map((letter) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(letter).toString(2).padStart(5, "0")).join("");
  const counter = Buffer.alloc(8);
  counter.writeUInt32BE(Math.floor(Date.now() / 30000), 4);
  const mac = createHmac("sha1", Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)))).update(counter).digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, "0");
};
const code = codeNow();
out.wrong = confirmOperatorSecret(operator, code === "000000" ? "000001" : "000000");
out.confirmed = confirmOperatorSecret(operator, code);
out.on = operatorCodeOn(operator);
out.usedAgain = checkOperatorCode(operator, code);
const [spare] = recoveryCodes(secret);
out.recovery = [checkOperatorCode(operator, spare), checkOperatorCode(operator, spare), checkOperatorCode(operator, "00000-00000")];
out.sealed = !JSON.stringify(one("SELECT * FROM platform_admins")).includes(secret);
console.log(JSON.stringify(out));
