// Lines the router did not turn on or off when their status changed. Run by line-sync.test.mjs.
import { fakeRouter } from "./fake-boxes.mjs";
const { getDb, one, run } = await import("../lib/db.ts");
const { addDays, todayISO } = await import("../lib/format.ts");
const { failedCut, lineStuck, listStuckLines, retryLines, setLine } = await import("../lib/line-sync.ts");
const { cutUnpaidLines } = await import("../lib/promise-pay.ts");
const { getSubscriber } = await import("../lib/queries.ts");

const db = getDb();
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const ids = db.prepare("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id").all(desk).map((row) => row.id);
const today = todayISO();
const person = (id) => getSubscriber(id, desk);
const set = (id, status) => run("UPDATE customers SET status = ? WHERE id = ?", status, id);
const plug = (port) => run("UPDATE providers SET line_kind = ?, line_host = '127.0.0.1', line_port = ?, line_user = 'x', line_secret = 'right', line_tls = 0 WHERE id = ?", port ? "mikrotik" : "", port, desk);
const reset = () => {
  db.exec("DELETE FROM payments; DELETE FROM upi_claims");
  run("UPDATE customers SET status = 'active', renew_date = ?, disconnect_unpaid = 0, promise_on = '', cut_for = '', cut_error = '', line_error = '', line_name = 'line' || id", addDays(today, 20));
};
const router = await fakeRouter(null);
const heard = () => router.heard.splice(0).filter((word) => word.startsWith("=disabled="));
const out = {};
const [a, b, c, d, e] = ids;

// A payment turns the line on while the router is off.
reset();
plug(9);
const missed = await setLine(desk, person(a), true);
out.missed = [missed.state, person(a).line_error === missed.detail, listStuckLines(desk).map((row) => row.id === a)];
out.stillOff = await retryLines();
plug(router.port);
out.retried = [await retryLines(), person(a).line_error, heard().at(-1), listStuckLines(desk).length];
out.nothingLeft = [await retryLines(), heard().length];

// Turned off by hand.
plug(9);
set(b, "disconnected");
await setLine(desk, person(b), false);
plug(router.port);
out.offByHand = [await retryLines({ providerId: desk, customerId: a }), await retryLines({ providerId: desk + 1 }), await retryLines({ providerId: desk, customerId: b }), heard().at(-1), lineStuck(person(b))];

// The status changes while the router is answering.
reset();
run("UPDATE customers SET line_error = 'x' WHERE id = ?", a);
const running = retryLines();
set(a, "disconnected");
await running;
out.changed = [heard().filter((word) => word.startsWith("=disabled=")), person(a).line_error];

// A line that is about to be cut is not turned on first, and cutting it settles both.
reset();
run("UPDATE customers SET line_error = 'x', disconnect_unpaid = 1, renew_date = ? WHERE id = ?", addDays(today, -2), a);
out.aboutToCut = [await retryLines(), heard().length, listStuckLines(desk).length];
await cutUnpaidLines(Date.parse(`${today}T10:00:00+05:30`));
out.cut = [person(a).status, person(a).line_error, failedCut(person(a)), heard().at(-1)];

// A dead router is not tried for every line.
reset();
run("UPDATE customers SET line_error = 'x' WHERE id IN (?, ?, ?, ?, ?)", a, b, c, d, e);
plug(9);
const many = await retryLines();
out.many = [many.done, many.failed, [a, b, c, d, e].filter((id) => person(id).line_error !== "x").length];

// Without a network box there is nothing to follow.
plug(0);
out.noBox = [listStuckLines(desk).length, (await retryLines()).failed, person(a).line_error];
// A closed ISP is left alone.
run("UPDATE customers SET line_error = 'x' WHERE id = ?", a);
plug(router.port);
run("UPDATE providers SET closed_at = '2026-01-01' WHERE id = ?", desk);
out.closed = [await retryLines(), heard().length];
router.close();
console.log(JSON.stringify(out));
db.close();
