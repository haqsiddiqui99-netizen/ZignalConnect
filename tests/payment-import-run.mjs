// Payments imported from a spreadsheet. Run by payment-import.test.mjs.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const { getDb, many, one, run } = await import("../lib/db.ts");
const { openBill } = await import("../lib/balance.ts");
const { listDues } = await import("../lib/dues.ts");
const { addDays, nowStamp, todayISO } = await import("../lib/format.ts");
const lib = await import("../lib/payment-import.ts");
const { cutUnpaidLines } = await import("../lib/promise-pay.ts");
const { getSubscriber } = await import("../lib/queries.ts");

const db = getDb();
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
run("UPDATE customers SET user_code = 'person' || id");
const people = many("SELECT c.id, c.user_code AS code FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id LIMIT 2", desk);
const [a, b] = people;
const today = todayISO();
const due = addDays(today, 2);
const person = (who = a) => getSubscriber(who.id, desk);
const start = () => {
  db.exec("DELETE FROM payments; DELETE FROM upi_claims; DELETE FROM import_held; DELETE FROM customer_charges; DELETE FROM customer_extra_plans; DELETE FROM customer_discounts");
  run("UPDATE customers SET renew_date = ?, plan_amount = 1000, plan_tax_included = 1, invoice_tax_included = 1, status = 'active', promise_on = '', bill_cycle = 'monthly', plan_frequency = 'recurring', disconnect_unpaid = 0", due);
};
let line = 1;
const row = (who, amount, date, transactionId = "", source = "UPI") => ({ line: (line += 1), cells: { userId: who.code, amount: String(amount), date, source, transactionId } });
const load = (...rows) => {
  const { batchId, turnedOn, ...counts } = lib.importPaymentRows(desk, "Priya", rows);
  return { ...counts, issues: many("SELECT message FROM import_issues WHERE batch_id = ? AND kind = ''", batchId).map((issue) => issue.message) };
};
const held = () => lib.listHeldPayments(desk);
const paid = (who = a) => many("SELECT amount, method, reference, paid_at, kind FROM payments WHERE customer_id = ? ORDER BY id", who.id);
const byHand = (day, amount = 1000) =>
  run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind) VALUES (?, ?, 'UPI', 'ZIG1', ?, ?, ?, 'GPay', 'full')", a.id, amount, `${day} 18:00`, today, today);
const claim = (who, amount, utr, renew = due) =>
  Number(run("INSERT INTO upi_claims (provider_id, customer_id, amount, utr, line_items, renew_date, status, created_at) VALUES (?, ?, ?, ?, '[]', ?, 'pending', ?)", desk, who.id, amount, utr, renew, nowStamp()).lastInsertRowid);
const claimIs = (id) => ({ ...one("SELECT status, payment_id > 0 AS linked FROM upi_claims WHERE id = ?", id) });
const out = {};

start();
out.clean = [load(row(a, 1000, today, "T1"), row(b, 400, today, "", "Cash")), paid(), paid(b)[0].kind, person().renew_date > due, person(b).renew_date === due];
out.again = load(row(a, 1000, today, "t1"), row(b, 400, today, "", "Cash"));

start();
out.future = [load(row(a, 1000, addDays(today, 1), "T1"), row(a, 1000, "31/12/2062", "T2")), paid().length, held().length];
out.edge = [load(row(a, 1000, addDays(today, -365), "E1")).imported, load(row(b, 1000, addDays(today, -366), "E2")).held, held()[0].reasons];

const hand = (day, listed = today) => {
  start();
  byHand(day);
  return load(row(a, 1000, listed, "B1")).held;
};
out.window = [hand(addDays(today, -2)), hand(addDays(today, -1)), hand(today), hand(today, addDays(today, -3)), ...[-4, -27, -28].map((days) => hand(today, addDays(today, days)))];
start();
byHand(today);
out.repeat = [load(row(a, 1000, today, "B1")), held()[0].reasons, paid().length, person().renew_date === due];
out.repeatAgain = load(row(a, 1000, today, "B1"));
out.stale = lib.recordHeld(desk, held()[0].id, "", "Priya");
out.otherDesk = lib.recordHeld(desk + 999, held()[0].id, held()[0].token, "Priya");
const first = held()[0];
out.record = [lib.recordHeld(desk, first.id, first.token, "Priya").ok, paid().length, person().renew_date > due, held().length, lib.recordHeld(desk, first.id, first.token, "Priya").ok];

start();
byHand(today);
load(row(a, 1000, today, "B1"), row(a, 1000, today, "B2"), row(a, 1000, today, "B3"));
const [one1, two2] = held();
load(row(a, 1000, today, "B4"));
out.skip = [lib.skipHeld(desk, "Priya", { id: one1.id }), lib.skipHeld(desk, "Priya", { id: one1.id }), lib.skipHeld(desk, "Priya", { upTo: two2.id }), held().map((item) => item.reference), paid().length];

start();
load(row(a, 10000, today, "X1"));
out.extra = [held()[0].reasons, openBill(person()).balance];
run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind) VALUES (?, 1000, 'UPI', 'X1', ?, ?, ?, '', 'partial')", a.id, nowStamp(), today, today);
out.usedSince = lib.recordHeld(desk, held()[0].id, held()[0].token, "Priya");

start();
let sent = claim(a, 1000, "512345678901");
out.claim = [load(row(a, 1000, addDays(today, -1), "512345678901")), claimIs(sent), paid().map((item) => item.paid_at.slice(0, 10) === addDays(today, -1)), person().renew_date > due];

start();
sent = claim(a, 1000, "512345678901");
load(row(a, 900, today, "512345678901"));
out.claimAmount = [held()[0].reasons, lib.recordHeld(desk, held()[0].id, held()[0].token, "Priya").ok, claimIs(sent), paid().map((item) => item.amount)];

start();
sent = claim(a, 1000, "512345678901");
load(row(b, 1000, today, "512345678901"), row(a, 1000, today, "", "Cash"));
out.claimOther = [held().map((item) => item.reasons), claimIs(sent)];

start();
sent = claim(a, 1000, "512345678901", addDays(due, -30));
load(row(a, 1000, today, "512345678901"));
out.claimRenewed = [held()[0].reasons, claimIs(sent)];

start();
run("UPDATE customers SET renew_date = ?, disconnect_unpaid = 1, cut_for = '' WHERE id IN (?, ?)", addDays(today, -3), a.id, b.id);
run("UPDATE providers SET line_kind = ''");
load(row(a, 10000, today, "X1"));
out.due = listDues(desk, "Lumen").filter((item) => [a.id, b.id].includes(item.id)).map((item) => [item.id === a.id, item.hold === "import"]).sort();
await cutUnpaidLines(Date.parse(`${today}T12:00:00+05:30`));
out.cut = [person().status, person(b).status];

start();
run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind) VALUES (?, 700, 'UPI', 'F1', '2062-12-31 00:00', '', '', 'Imported by Priya', 'partial')", b.id);
byHand(today);
run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind) VALUES (?, 1000, 'UPI', '512300000001', ?, '', '', 'Imported by Priya', 'full')", a.id, `${addDays(today, -1)} 00:00`);
claim(a, 1000, "512300000001");
db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
const script = () => execFileSync(process.execPath, ["--no-warnings", fileURLToPath(new URL("../scripts/import-check.mjs", import.meta.url)), "data/lumen.db"], { encoding: "utf8", env: { ...process.env, NODE_OPTIONS: "" } });
out.script = script();
start();
out.scriptClean = script();
console.log(JSON.stringify(out));
