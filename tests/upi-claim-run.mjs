// A UPI payment confirmed after the bill changed. Run by upi-claim.test.mjs.
const { getDb, one, run } = await import("../lib/db.ts");
const { cancelPayment, openBill } = await import("../lib/balance.ts");
const { addDays, nowStamp, todayISO } = await import("../lib/format.ts");
const { getSubscriber, getUpiClaim } = await import("../lib/queries.ts");
const { incomeDocument } = await import("../lib/receipts.ts");
const { claimCheck, settleClaim } = await import("../lib/upi-claim.ts");

const db = getDb();
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const id = one("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id", desk).id;
const due = addDays(todayISO(), -1);
const person = () => getSubscriber(id, desk);
const start = () => {
  db.exec("DELETE FROM payments; DELETE FROM upi_claims; DELETE FROM customer_charges; DELETE FROM customer_extra_plans; DELETE FROM customer_discounts");
  run("UPDATE customers SET renew_date = ?, plan_amount = 1000, plan_tax_included = 1, invoice_tax_included = 1 WHERE id = ?", due, id);
};
/** What sendUpiPayment stores: the balance less the promo. */
const claim = (promo = 0) => {
  const bill = openBill(person());
  const lines = promo ? [...bill.lines, { description: "DIWALI promo", amount: -promo }] : bill.lines;
  const saved = run(
    "INSERT INTO upi_claims (provider_id, customer_id, amount, utr, line_items, promo_name, renew_date, status, created_at) VALUES (?, ?, ?, '123456789012', ?, ?, ?, 'pending', ?)",
    desk, id, bill.balance - promo, JSON.stringify(lines), promo ? "DIWALI" : "", person().renew_date, nowStamp(),
  );
  return Number(saved.lastInsertRowid);
};
const router = (amount = 1500) =>
  run("INSERT INTO customer_charges (customer_id, kind, label, frequency, bill_cycle, amount, billed) VALUES (?, 'router', 'Router', 'once', '', ?, 0)", id, amount);
const cash = (amount) =>
  Number(
    run(
      "INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind) VALUES (?, ?, 'Cash', 'C', ?, ?, ?, '', 'partial')",
      id, amount, nowStamp(), due, due,
    ).lastInsertRowid,
  );
const confirm = (claimId) => {
  const { gap } = claimCheck(person(), getUpiClaim(claimId, desk));
  const done = settleClaim(person(), getUpiClaim(claimId, desk), "Priya");
  const doc = incomeDocument(done.paymentId, { role: "admin", providerId: desk, uid: 0 });
  return {
    gap,
    kind: done.kind,
    left: done.left,
    moved: person().renew_date !== due,
    routerBilled: one("SELECT billed FROM customer_charges WHERE customer_id = ?", id)?.billed ?? null,
    total: doc.total,
    note: one("SELECT note FROM payments WHERE id = ?", done.paymentId).note,
    status: getUpiClaim(claimId, desk).status,
    linked: getUpiClaim(claimId, desk).payment_id === done.paymentId,
  };
};
const out = {};

start();
out.same = confirm(claim());

start();
let sent = claim();
router();
out.grew = confirm(sent);
out.rest = (({ balance, partPaid }) => ({ balance, partPaid }))(openBill(person()));

start();
sent = claim(100);
out.promo = confirm(sent);
start();
sent = claim(100);
router();
out.promoGrew = confirm(sent);
const payment = one("SELECT id FROM payments WHERE customer_id = ?", id).id;
out.cancelled = cancelPayment(person(), desk, payment, "Test", "Priya").ok;

// Tax added at the end of the bill also taxes a discount.
start();
run("UPDATE customers SET invoice_tax_included = 0, invoice_tax_percent = 18 WHERE id = ?", id);
sent = claim(100);
router();
out.taxed = confirm(sent);
run("UPDATE customers SET invoice_tax_percent = 0, invoice_tax_included = 1 WHERE id = ?", id);

start();
sent = claim();
cash(400);
out.lower = confirm(sent);
start();
sent = claim();
cash(1000);
out.alreadyPaid = confirm(sent);

start();
cash(400);
out.afterPart = confirm(claim());

start();
sent = claim();
run("UPDATE customers SET renew_date = ? WHERE id = ?", addDays(due, 30), id);
out.renewed = claimCheck(person(), getUpiClaim(sent, desk)).renewed;
console.log(JSON.stringify(out));
