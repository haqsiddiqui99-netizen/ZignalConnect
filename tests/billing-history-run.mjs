// Changes a sample subscriber's billing in the current folder. Run by billing-history.test.mjs, which reads the JSON it prints.
const { getDb, run } = await import("../lib/db.ts");
const { billingSnapshot, listBillingChanges, subscribersOnPlan, trackBilling } = await import("../lib/billing-history.ts");

const db = getDb();
const [a, b] = db.prepare("SELECT id, plan_id FROM customers ORDER BY id LIMIT 2").all();
run("UPDATE customers SET plan_amount = 799, plan_label = '', plan_cycle = 'monthly', plan_tax_included = 1 WHERE id = ?", a.id);
const latest = (id = a.id) => {
  const [change] = listBillingChanges(id, 1);
  return change && { by: change.changed_by, item: change.item, name: change.name, action: change.action, fields: change.fields };
};
const total = () => db.prepare("SELECT COUNT(*) AS n FROM billing_changes").get().n;
const out = { empty: listBillingChanges(a.id, 10) };

trackBilling(a.id, "Priya", () => run("UPDATE customers SET plan_amount = 658 WHERE id = ?", a.id));
out.price = latest();
out.stamp = listBillingChanges(a.id, 1)[0].created_at;
trackBilling(a.id, "Priya", () => run("UPDATE customers SET plan_amount = 658 WHERE id = ?", a.id));
out.afterSame = total();

let charge;
trackBilling(a.id, "Priya", () => {
  charge = run("INSERT INTO customer_charges (customer_id, kind, label, frequency, amount) VALUES (?, 'router', 'Router', 'once', 500)", a.id).lastInsertRowid;
});
out.added = latest();
trackBilling(a.id, "Priya", () => run("UPDATE customer_charges SET billed = 1 WHERE id = ?", charge));
out.billedIsNotAChange = total();
trackBilling(a.id, "Priya", () => run("DELETE FROM customer_charges WHERE id = ?", charge));
out.removed = latest();

// A failed change leaves neither the change nor its history, inside a transaction or not.
const before = total();
for (const outer of [false, true]) {
  if (outer) db.exec("BEGIN");
  try {
    trackBilling(a.id, "Priya", () => {
      run("UPDATE customers SET plan_amount = 1 WHERE id = ?", a.id);
      throw new Error("stop");
    });
  } catch {}
  if (outer) db.exec("COMMIT");
}
out.failed = { rows: total() - before, amount: billingSnapshot(a.id).get("plan").fields.Amount };

// A catalogue price reaches people billed the catalogue price, not those with their own price.
run("UPDATE customers SET plan_id = ?, plan_amount = 0, plan_label = '' WHERE id = ?", a.plan_id, b.id);
const own = listBillingChanges(a.id, 100).length;
const on = subscribersOnPlan(a.plan_id);
trackBilling(on, "Priya (catalogue)", () => run("UPDATE plans SET price = 1234 WHERE id = ?", a.plan_id));
out.catalogue = { includes: on.includes(b.id), change: latest(b.id), ownPrice: listBillingChanges(a.id, 100).length - own };

const { renewalAfterEdit } = await import("../lib/bill-cycle.ts");
const now = { activated: "2026-04-28", cycle: "monthly", renews: "2026-12-22" };
out.renewal = {
  priceOnly: renewalAfterEdit(now, "2026-04-28", "monthly"),
  newDate: renewalAfterEdit(now, "2026-12-01", "monthly"),
  newCycle: renewalAfterEdit(now, "2026-04-28", "annual"),
  newPlan: renewalAfterEdit({ activated: "", cycle: "", renews: "" }, "2026-04-28", "monthly"),
};
console.log(JSON.stringify(out));
