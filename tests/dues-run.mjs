// Runs the dues list against sample data in the current folder. Run by dues.test.mjs, which reads the JSON it prints.
const { getDb } = await import("../lib/db.ts");
const { addDays, todayISO, nowStamp } = await import("../lib/format.ts");
const { listDues, filterDues, emailableDues, recordDueReminder, recordReminder } = await import("../lib/dues.ts");

const db = getDb();
const desk = db.prepare("SELECT id FROM providers WHERE name = 'Lumen Fibre'").get().id;
const people = db.prepare("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id").all(desk).map((row) => row.id);
const today = todayISO();
const names = ["overdue", "today", "soon", "later", "paused", "promised", "part", "claim"];
const ids = Object.fromEntries(names.map((name, i) => [name, people[i]]));
const set = (id, renew, extra = "") => db.prepare(`UPDATE customers SET renew_date = ?, status = 'active', promise_on = ''${extra} WHERE id = ?`).run(renew, id);
db.exec("DELETE FROM reminders");
db.exec("DELETE FROM payments");
set(ids.overdue, addDays(today, -3), ", mobile = '+91 98490-12276'");
set(ids.today, today, ", mobile = '12345'");
set(ids.soon, addDays(today, 7), ", reminders = 0");
set(ids.later, addDays(today, 8));
set(ids.paused, addDays(today, -5));
db.prepare("UPDATE customers SET status = 'suspended' WHERE id = ?").run(ids.paused);
set(ids.promised, addDays(today, -2));
db.prepare("UPDATE customers SET promise_on = ? WHERE id = ?").run(addDays(today, 2), ids.promised);
set(ids.part, addDays(today, -1));
const pay = db.prepare("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind) VALUES (?, ?, 'Cash', ?, ?, ?, ?, '', ?)");
const day = addDays(today, -1);
pay.run(ids.part, 50, "T1", nowStamp(), day, day, "partial");
pay.run(ids.part, 649, "T2", nowStamp(), day, day, "full");
pay.run(ids.part, 100, "T3", nowStamp(), day, day, "partial");
set(ids.claim, addDays(today, -1));
db.prepare("INSERT INTO upi_claims (provider_id, customer_id, amount, utr, renew_date, status, created_at) VALUES (?, ?, 100, '123456789012', ?, 'pending', ?)").run(desk, ids.claim, today, nowStamp());

const rows = listDues(desk, "Lumen & Co");
const find = (list, id) => list.find((row) => row.id === id);
recordDueReminder(find(rows, ids.overdue), "whatsapp");
recordDueReminder(find(rows, ids.overdue), "whatsapp");
recordDueReminder(find(rows, ids.today), "email");
// Typed messages are about anything, so they must not count as asking for payment.
const typed = { title: "Visit booked", body: "We will be there at 5 pm." };
recordReminder(ids.part, typed, "email", true);
recordReminder(ids.part, typed, "whatsapp", true);
recordReminder(ids.part, typed, "whatsapp", true);
const after = listDues(desk, "Lumen & Co");
const nameOf = (row) => names.find((name) => ids[name] === row.id);
console.log(
  JSON.stringify({
    rows: Object.fromEntries(rows.map((row) => [nameOf(row), row])),
    order: rows.map(nameOf),
    otherDesk: listDues(desk + 1000, "X").length,
    crossDesk: listDues(desk + 1000, "X", ids.overdue).length,
    single: listDues(desk, "X", ids.today).map(nameOf),
    views: Object.fromEntries(["overdue", "today", "soon"].map((view) => [view, filterDues(rows, { view }).map(nameOf)])),
    emailable: emailableDues(after).map(nameOf),
    todo: filterDues(after, { view: "all", todo: true }).map(nameOf),
    whatsappNotes: db.prepare("SELECT COUNT(*) AS n FROM reminders WHERE channel = 'whatsapp' AND stage <> 'custom'").get().n,
    typedNotes: db.prepare("SELECT COUNT(*) AS n FROM reminders WHERE stage = 'custom'").get().n,
    partAfter: after.find((row) => row.id === ids.part),
  }),
);
