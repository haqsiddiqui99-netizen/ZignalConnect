// The fee for extra subscribers when some of them stop counting. Run by fee-peak.test.mjs.
const { getDb, many, one, run } = await import("../lib/db.ts");
const { ensureDeskCharge, syncDeskOverflow } = await import("../lib/desk-billing.ts");
const { customerLimit } = await import("../lib/entitlements.ts");
const { addDays, addMonths, todayISO } = await import("../lib/format.ts");
const { giveUpFinalBill, markLeft, undoLeft } = await import("../lib/leaving.ts");
const { getSubscriber, getUsage } = await import("../lib/queries.ts");

const db = getDb();
db.exec("PRAGMA synchronous = OFF");
const today = todayISO();
const plan = one("SELECT id FROM plans ORDER BY id").id;
let person = 0;
const add = (desk, count) => {
  const ids = [];
  db.exec("BEGIN");
  for (let n = 0; n < count; n += 1) {
    person += 1;
    const user = run("INSERT INTO users (provider_id, role, email, name, password_hash, created_at) VALUES (?, 'customer', ?, 'X', 'x', '2025-01-01 10:00')", desk, `p${person}@x.test`).lastInsertRowid;
    ids.push(Number(run("INSERT INTO customers (user_id, mobile, address, city, status, plan_id, renew_date, installation_date) VALUES (?, '9', 'a', 'b', 'active', ?, ?, '2025-01-01')", user, plan, addDays(today, 10)).lastInsertRowid));
  }
  db.exec("COMMIT");
  return ids;
};
/** A desk with `over` subscribers above its plan. */
const start = (over, trial = "") => {
  const desk = Number(run("INSERT INTO providers (name, created_at, product_plan, trial_ends) VALUES ('Desk', '2025-01-10 10:00', 'pro', ?)", trial).lastInsertRowid);
  return { desk, ids: add(desk, customerLimit("pro") + over) };
};
const leave = (desk, ids) => ids.forEach((id) => markLeft(getSubscriber(id, desk), desk, today, "T", today));
const fee = (desk, day = today) => {
  ensureDeskCharge(desk, day);
  const row = one("SELECT overage_amount, unbilled_overage FROM desk_payments WHERE provider_id = ? AND period = ?", desk, day.slice(0, 7));
  return [row.overage_amount, row.unbilled_overage];
};
const out = {};

// An open invoice. Next month has only the people who are still there.
const open = start(5);
out.open = [fee(open.desk)];
leave(open.desk, open.ids.slice(0, 5));
out.open.push(fee(open.desk), getUsage(open.desk).customers - customerLimit("pro"), fee(open.desk, addMonths(today, 1)));
open.ids.slice(0, 5).forEach((id) => undoLeft(getSubscriber(id, open.desk), "T", today));
out.open.push(fee(open.desk));

// Marked before the invoice of this month is made at all.
const early = start(5);
leave(early.desk, early.ids.slice(0, 5));
out.early = fee(early.desk);

// Added after the invoice was paid, so the fee waits for the next one.
const paid = start(0);
fee(paid.desk);
run("UPDATE desk_payments SET paid_at = ? WHERE provider_id = ?", `${today} 09:00`, paid.desk);
const late = add(paid.desk, 5);
leave(paid.desk, late);
syncDeskOverflow(paid.desk, today);
out.paid = fee(paid.desk);

// Written off in the subscriber form, one by one or all at once.
const off = start(5);
run("UPDATE customers SET status = 'write_off' WHERE user_id IN (SELECT id FROM users WHERE provider_id = ?)", off.desk);
out.writeOff = [getUsage(off.desk).customers, fee(off.desk)[0]];

// One leaves and another joins: never more than one extra at a time.
const swap = start(1);
for (let n = 0; n < 3; n += 1) {
  leave(swap.desk, [swap.ids[n]]);
  add(swap.desk, 1);
}
// Giving up on a final bill, for somebody who had already left, changes nothing.
giveUpFinalBill(getSubscriber(swap.ids[0], swap.desk), "T");
out.swap = fee(swap.desk);

// A trial is free, so only those still there when it ends count.
const trial = start(5, addDays(today, 3));
leave(trial.desk, trial.ids.slice(0, 5));
run("UPDATE providers SET trial_ends = ? WHERE id = ?", addDays(today, -1), trial.desk);
out.trial = fee(trial.desk);
out.others = many("SELECT id FROM providers WHERE peak_month <> ''").length;
console.log(JSON.stringify(out));
