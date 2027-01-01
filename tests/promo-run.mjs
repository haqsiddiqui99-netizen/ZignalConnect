// A promo code typed by a subscriber. Run by promo.test.mjs.
const { getDb, one, run } = await import("../lib/db.ts");
const { cancelPayment, openBill } = await import("../lib/balance.ts");
const { addDays, nowStamp, todayISO } = await import("../lib/format.ts");
const { checkPromo } = await import("../lib/promo.ts");
const { getSubscriber, getUpiClaim, listDiscountCatalogue } = await import("../lib/queries.ts");
const { claimCheck, settleClaim } = await import("../lib/upi-claim.ts");

const db = getDb();
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const id = one("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id", desk).id;
const due = addDays(todayISO(), -1);
const person = () => getSubscriber(id, desk);
const other = one("SELECT id FROM plans WHERE provider_id = ? AND id <> ?", desk, person().plan_id).id;
const start = () => {
  db.exec("DELETE FROM payments; DELETE FROM upi_claims; DELETE FROM customer_charges; DELETE FROM customer_extra_plans; DELETE FROM customer_discounts; DELETE FROM discount_catalogue");
  run("UPDATE customers SET renew_date = ?, plan_amount = 1000, plan_tax_included = 1, invoice_tax_included = 1, invoice_tax_percent = 0 WHERE id = ?", due, id);
};
const add = (name, applies, mode, value, online = 1) =>
  Number(run("INSERT INTO discount_catalogue (provider_id, name, applies_to, frequency, mode, value, online) VALUES (?, ?, ?, 'once', ?, ?, ?)", desk, name, applies, mode, value, online).lastInsertRowid);
const check = (code) => checkPromo(person(), desk, code, openBill(person()));
const said = (code) => {
  const found = check(code);
  return found.ok ? found.off : found.error;
};
const send = (code, utr) => {
  const promo = check(code);
  const bill = openBill(person());
  const lines = [...bill.lines, { description: `${promo.name} promo`, amount: -promo.off }];
  return Number(
    run(
      "INSERT INTO upi_claims (provider_id, customer_id, amount, utr, line_items, promo_name, promo_id, renew_date, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)",
      desk, id, bill.balance - promo.off, utr, JSON.stringify(lines), promo.name, promo.id, person().renew_date, nowStamp(),
    ).lastInsertRowid,
  );
};
const out = {};

start();
run("INSERT INTO discount_catalogue (provider_id, name, applies_to, mode, value) VALUES (?, 'Old one', 'invoice', 'percent', 50)", desk);
out.startsOff = listDiscountCatalogue(desk)[0].online;
add("Staff", "invoice", "percent", 50, 0);
add("Half", "invoice", "percent", 50);
add("Mine", `plan:${person().plan_id}`, "amount", 100);
add("Other", `plan:${other}`, "percent", 40);
add("Router", "router", "percent", 100);
out.plain = Object.fromEntries(["Old one", "Staff", "Nothing", "Half", " hALF ", "Mine", "Other", "Router"].map((code) => [code, said(code)]));
run("INSERT INTO customer_charges (customer_id, kind, label, frequency, bill_cycle, amount, billed) VALUES (?, 'router', 'Router', 'once', '', 300, 0)", id);
out.withRouter = [said("Router"), said("Half"), said("Mine")];
run("INSERT INTO customer_extra_plans (customer_id, plan_id, bill_cycle, amount, tax_included, tax_percent, label, renews_on) VALUES (?, ?, 'monthly', 500, 1, 0, 'IPTV', ?)", id, other, due);
out.withPlan = said("Other");

// Tax added at the end: a fixed amount takes off what it says, a percent takes it off the whole bill.
start();
run("UPDATE customers SET invoice_tax_included = 0, invoice_tax_percent = 18 WHERE id = ?", id);
add("Fixed", "invoice", "amount", 100);
add("Half", "invoice", "percent", 50);
out.taxed = [openBill(person()).due, said("Fixed"), said("Half")];

// Never more than what is left to pay.
start();
add("Half", "invoice", "percent", 50);
run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind) VALUES (?, 800, 'Cash', 'C', ?, ?, ?, '', 'partial')", id, nowStamp(), due, due);
out.partPaid = said("Half");

// Once for each subscriber, over sending, confirming, the next bill, renaming, rejecting and cancelling.
start();
const half = add("Half", "invoice", "percent", 50);
let claim = send("Half", "100000000001");
out.waiting = said("Half");
const { owed, promo, gap } = claimCheck(person(), getUpiClaim(claim, desk));
out.screen = { owed, promo, gap };
run("UPDATE upi_claims SET status = 'rejected' WHERE id = ?", claim);
out.rejected = said("Half");
claim = send("Half", "100000000002");
const paid = settleClaim(person(), getUpiClaim(claim, desk), "Priya");
out.closed = [paid.kind, person().renew_date > due];
out.nextBill = said("Half");
run("UPDATE discount_catalogue SET name = 'Diwali' WHERE id = ?", half);
out.renamed = said("Diwali");
run("UPDATE discount_catalogue SET name = 'Half' WHERE id = ?", half);
out.cancelled = [cancelPayment(person(), desk, paid.paymentId, "Test", "Priya").ok, said("Half")];
run("UPDATE upi_claims SET promo_id = 0, status = 'confirmed' WHERE id = ?", claim);
out.fromBefore = said("half");

// One that closed the whole bill by itself is on the payment.
start();
const all = add("Free", "invoice", "percent", 100);
out.whole = said("Free");
run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, promo_id) VALUES (?, 0, 'Promo', 'P', ?, ?, ?, '', 'full', ?)", id, nowStamp(), due, due, all);
out.wholeAgain = said("Free");

// Staff already gave it to this account.
start();
add("Half", "invoice", "percent", 50);
run("INSERT INTO customer_discounts (customer_id, name, applies_to, mode, frequency, value) VALUES (?, 'HALF', 'invoice', 'percent', 'once', 50)", id);
out.onAccount = said("Half");
run("UPDATE customer_discounts SET billed = 1");
out.hadIt = said("Half");
console.log(JSON.stringify(out));
