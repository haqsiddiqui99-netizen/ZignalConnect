// When a payment looks like one already recorded. Run by double-payment.test.mjs.
const { getDb, one, run } = await import("../lib/db.ts");
const { cancelPayment } = await import("../lib/balance.ts");
const { doublePayment } = await import("../lib/double-payment.ts");
const { addDays, todayISO } = await import("../lib/format.ts");
const { getSubscriber } = await import("../lib/queries.ts");

const db = getDb();
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const [id, other] = db.prepare("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id").all(desk).map((row) => row.id);
const today = todayISO();
db.exec("DELETE FROM payments; DELETE FROM upi_claims");
const person = () => getSubscriber(id, desk);
const pay = (who, amount, day, time = "10:30") =>
  Number(run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind) VALUES (?, ?, 'Cash', 'R', ?, ?, ?, 'Recorded by Priya', 'partial')", who, amount, `${day} ${time}`, today, today).lastInsertRowid);
const out = {};
pay(other, 500, today);
pay(id, 500, addDays(today, -2));
out.none = doublePayment(person(), 500);
pay(id, 500, today);
out.same = doublePayment(person(), 500);
out.again = doublePayment(person(), 500);
out.otherAmount = doublePayment(person(), 400);
pay(id, 500, today);
out.third = doublePayment(person(), 500);
db.exec("DELETE FROM payments");
const only = pay(id, 500, today);
out.cancelled = [cancelPayment(person(), desk, only, "Mistake", "Priya").ok, doublePayment(person(), 500)];
pay(id, 700, addDays(today, -1), "00:00");
out.yesterday = doublePayment(person(), 700);
db.exec("DELETE FROM payments");
out.samePage = doublePayment(person(), 500, person().renew_date);
out.moved = doublePayment(person(), 500, "2020-01-01");
run("INSERT INTO upi_claims (provider_id, customer_id, amount, utr, line_items, promo_name, renew_date, status, created_at) VALUES (?, ?, 999, '123456789012', '[]', '', ?, 'pending', ?)", desk, id, today, `${today} 09:00`);
out.claim = doublePayment(person(), 500);
run("UPDATE upi_claims SET status = 'rejected'");
out.rejected = doublePayment(person(), 500);
console.log(JSON.stringify(out));
