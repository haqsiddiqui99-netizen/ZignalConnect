// Past UPI payments, made the way the app did before the fix, in data/lumen.db. Run by upi-check.test.mjs.
const { getDb, one, run } = await import("../lib/db.ts");
const { closeBill, openBill } = await import("../lib/balance.ts");
const { trackBilling } = await import("../lib/billing-history.ts");
const { addDays, nowStamp, todayISO } = await import("../lib/format.ts");
const { getSubscriber, getUpiClaim } = await import("../lib/queries.ts");
const { settleClaim } = await import("../lib/upi-claim.ts");

const db = getDb();
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const ids = db.prepare("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id").all(desk).map((row) => row.id);
const today = todayISO();
db.exec("DELETE FROM payments; DELETE FROM customer_charges; DELETE FROM customer_extra_plans; DELETE FROM customer_discounts; DELETE FROM billing_changes");
run("UPDATE customers SET renew_date = ?, plan_amount = 1000, plan_tax_included = 1, invoice_tax_included = 1", today);
const person = (id) => getSubscriber(id, desk);
const charge = (id, label, amount) =>
  trackBilling(id, "Priya", () => run("INSERT INTO customer_charges (customer_id, kind, label, frequency, bill_cycle, amount, billed, tax_included, tax_percent) VALUES (?, 'other', ?, 'once', '', ?, 0, 0, 18)", id, label, amount));
const send = (id, utr) => {
  const bill = openBill(person(id));
  return Number(run("INSERT INTO upi_claims (provider_id, customer_id, amount, utr, line_items, promo_name, renew_date, status, created_at) VALUES (?, ?, ?, ?, ?, '', ?, 'pending', ?)", desk, id, bill.balance, utr, JSON.stringify(bill.lines), today, nowStamp()).lastInsertRowid);
};
const oldConfirm = (id, claimId, { undo = true, history = true } = {}) => {
  const claim = getUpiClaim(claimId, desk);
  const end = addDays(today, 30);
  const saved = Number(run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items) VALUES (?, ?, 'UPI', ?, ?, ?, ?, '', 'full', ?)", id, claim.amount, claim.utr, nowStamp(), today, end, claim.line_items).lastInsertRowid);
  closeBill(person(id), today, end, saved, 0);
  run("UPDATE upi_claims SET status = 'confirmed', decided_at = ?, decided_by = 'Priya', payment_id = ? WHERE id = ?", nowStamp(), saved, claimId);
  if (!undo) run("UPDATE payments SET undo = '' WHERE id = ?", saved);
  if (!history) run("DELETE FROM billing_changes WHERE customer_id = ?", id);
};

const [fine, recent, middle, oldest, price, cash, fixed, twice] = ids;
charge(fine, "Setup", 100);
oldConfirm(fine, send(fine, "100000000001"));
let sent = send(recent, "100000000002");
charge(recent, "Router", 1000);
oldConfirm(recent, sent, { history: false });
sent = send(middle, "100000000003");
charge(middle, "Cable", 200);
oldConfirm(middle, sent, { undo: false });
sent = send(oldest, "100000000004");
charge(oldest, "Visit", 300);
oldConfirm(oldest, sent, { undo: false, history: false });
sent = send(price, "100000000005");
trackBilling(price, "Priya", () => run("UPDATE customers SET plan_amount = 1500 WHERE id = ?", price));
oldConfirm(price, sent);
sent = send(cash, "100000000006");
run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind) VALUES (?, 400, 'Cash', 'C', ?, ?, ?, '', 'partial')", cash, nowStamp(), today, today);
oldConfirm(cash, sent);
sent = send(fixed, "100000000007");
trackBilling(fixed, "Priya", () => run("UPDATE customers SET plan_amount = 900 WHERE id = ?", fixed));
settleClaim(person(fixed), getUpiClaim(sent, desk), "Priya");
charge(twice, "Router", 500);
sent = send(twice, "100000000008");
charge(twice, "Router", 700);
oldConfirm(twice, sent);
db.close();
