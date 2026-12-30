// Promises to pay that were missed, with a router that is off and then on. Run by missed-promise.test.mjs.
import { fakeRouter } from "./fake-boxes.mjs";
const { getDb, one, run } = await import("../lib/db.ts");
const { listBillingChanges, recordLineCut } = await import("../lib/billing-history.ts");
const { listDues } = await import("../lib/dues.ts");
const { addDays, nowStamp, todayISO } = await import("../lib/format.ts");
const { failedCut } = await import("../lib/line-sync.ts");
const { cutUnpaidLines, settleExpiredPromises } = await import("../lib/promise-pay.ts");
const { getSubscriber } = await import("../lib/queries.ts");

const db = getDb();
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const ids = db.prepare("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id").all(desk).map((row) => row.id);
const today = todayISO();
const at = (clock) => Date.parse(`${today}T${clock}:00+05:30`);
const person = (id) => getSubscriber(id, desk);
const look = (id) => (({ status, promise_on }) => [status, promise_on !== ""])(person(id));
const hourly = async (clock) => {
  settleExpiredPromises();
  return cutUnpaidLines(at(clock));
};
const reset = () => {
  db.exec("DELETE FROM payments; DELETE FROM upi_claims; DELETE FROM billing_changes");
  run("UPDATE customers SET status = 'write_off', renew_date = ?, plan_amount = 1000, disconnect_unpaid = 0, promise_on = '', promise_was_down = 0, cut_for = '', cut_error = '', cut_error_for = ''", addDays(today, -5));
};
/** An active line whose promise ended yesterday. */
const missed = (id, { off = 1, down = 0 } = {}) =>
  run("UPDATE customers SET status = 'active', promise_on = ?, disconnect_unpaid = ?, promise_was_down = ?, line_name = ? WHERE id = ?", addDays(today, -1), off, down, `line${id}`, id);
const router = await fakeRouter(null);
const plug = (port) => run("UPDATE providers SET line_kind = 'mikrotik', line_host = '127.0.0.1', line_port = ?, line_user = 'x', line_secret = 'right', line_tls = 0 WHERE id = ?", port, desk);
const out = {};
const [a, b, c, d, e, f, g] = ids;

// The router is off.
reset();
missed(a);
plug(9);
out.night = [await hourly("08:59"), look(a), await hourly("20:00"), look(a)];
out.off = [await hourly("10:00"), look(a), failedCut(person(a)), listBillingChanges(a, 5).length];
out.row = listDues(desk, "Lumen").find((row) => row.id === a);
run("INSERT INTO upi_claims (provider_id, customer_id, amount, utr, renew_date, created_at) VALUES (?, ?, 1000, '1', '', '')", desk, a);
out.claimed = [await hourly("10:00"), look(a), listDues(desk, "Lumen").find((row) => row.id === a).cutFailed];
run("DELETE FROM upi_claims");
// It answers an hour later.
plug(router.port);
out.on = [await hourly("11:00"), look(a), failedCut(person(a)), listBillingChanges(a, 1)[0].fields[1].to];
out.told = router.heard.includes("=disabled=yes");
out.again = await hourly("12:00");
run("UPDATE customers SET status = 'active' WHERE id = ?", a);
out.turnedOn = [await hourly("13:00"), look(a)];

// Who is cut, and who is not.
reset();
missed(a, { off: 0 });
missed(b, { off: 0, down: 1 });
missed(c);
run("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind) VALUES (?, 100000, 'Cash', 'P', ?, ?, ?, '', 'partial')", c, nowStamp(), today, today);
missed(d);
run("UPDATE customers SET promise_on = ? WHERE id = ?", today, d);
missed(e);
run("UPDATE customers SET status = 'suspended' WHERE id = ?", e);
missed(f);
run("UPDATE customers SET renew_date = ? WHERE id = ?", addDays(today, 10), f);
missed(g);
run("INSERT INTO upi_claims (provider_id, customer_id, amount, utr, renew_date, created_at) VALUES (?, ?, 1000, '1', '', '')", desk, g);
out.whoCut = await hourly("10:00");
out.who = Object.fromEntries(Object.entries({ notAsked: a, wasDown: b, covered: c, lastDay: d, paused: e, moved: f, claimed: g }).map(([name, id]) => [name, look(id)]));

// A new promise is saved while the router is answering.
reset();
missed(a);
router.heard.length = 0;
const running = hourly("10:00");
run("UPDATE customers SET promise_on = ? WHERE id = ?", addDays(today, 3), a);
out.renewed = [await running, look(a), router.heard.filter((word) => word.startsWith("=disabled="))];

// With a dead router, the fourth line and on are not tried but still say why.
reset();
for (const id of [a, b, c, d, e]) missed(id);
plug(9);
out.many = [await hourly("10:00"), [a, b, c, d, e].filter((id) => /was not tried/.test(failedCut(person(id)))).length, [a, b, c, d, e].every((id) => failedCut(person(id)) !== "")];
router.close();

// For the check script: a line cut by the old version, one the desk turned back on, and one cut by this version.
reset();
for (const id of [a, b]) recordLineCut(person(id), "Promise missed");
recordLineCut(person(c), "Promise to pay missed");
run("UPDATE customers SET status = 'disconnected' WHERE id IN (?, ?)", a, c);
run("UPDATE customers SET line_name = 'old-cut' WHERE id = ?", a);
console.log(JSON.stringify(out));
db.close();
