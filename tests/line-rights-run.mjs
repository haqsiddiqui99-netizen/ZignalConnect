// Boxes that hang up, logins without rights, and RADIUS subscribers who are still online. Run by line-rights.test.mjs.
import { disconnectPort, scriptedRouter, smallRadius } from "./fake-network.mjs";
const { getDb, one, run } = await import("../lib/db.ts");
const { addDays, todayISO } = await import("../lib/format.ts");
const { lineBox, pushLine, testLogin } = await import("../lib/line-link.ts");
const { listStuckLines, retryLines, setLine } = await import("../lib/line-sync.ts");
const { cutUnpaidLines } = await import("../lib/promise-pay.ts");
const { getProvider, getSubscriber } = await import("../lib/queries.ts");

const out = {};
const box = (kind, port, more = {}) => ({ kind, host: "127.0.0.1", port, user: "x", secret: "right", database: "radius", coaSecret: "", encrypted: false, cert: "", ...more });
/** What a job says, and whether it took less than 12 seconds. */
const timed = async (job) => {
  const from = Date.now();
  let timer;
  const said = await Promise.race([job, new Promise((done) => (timer = setTimeout(() => done("still waiting"), 20_000)))]);
  clearTimeout(timer);
  return [said, Date.now() - from < 12_000];
};

// A router that hangs up without an error: at once, or after the login.
const rude = await scriptedRouter((words, say, socket) => socket.end());
const later = await scriptedRouter((words, say, socket) => (words[0] === "/login" ? say("!done") : socket.end()));
const radius = await smallRadius();
radius.silent = true;
[out.rude, out.later, out.rudeTest, out.silent] = await Promise.all([
  timed(pushLine(box("mikrotik", rude.port), "arjun", false)),
  timed(pushLine(box("mikrotik", later.port), "arjun", false)),
  timed(testLogin(box("mikrotik", rude.port))),
  timed(pushLine(box("radius", radius.port), "arjun", false)),
]);
radius.silent = false;

// Rights. "No such item" is what a login with rights hears.
const strict = (refused) =>
  scriptedRouter((words, say) => {
    if (refused.some((name) => words[0].startsWith(name))) say("!trap", "=message=not enough permissions (9)");
    else if (words[0].endsWith("/set") || words[0].endsWith("/remove")) say("!trap", "=category=0", "=message=no such item");
    else if (words[0].endsWith("/print")) say("!empty");
    say("!done");
  });
const able = await strict([]);
const reader = await strict(["/ppp/secret/set", "/ppp/active/remove"]);
const blind = await strict(["/ppp/secret/print"]);
out.rights = [];
for (const [router, only] of [[able], [reader], [blind], [blind, true], [reader, true]]) out.rights.push((await testLogin(box("mikrotik", router.port), only)) === "");
out.harmless = able.heard.filter((line) => line.includes("/set") || line.includes("/remove")).every((line) => line.includes("=.id=*FFFFFFF"));
out.sqlRights = [await testLogin(box("radius", radius.port))];
radius.mayWrite = false;
out.sqlRights.push(await testLogin(box("radius", radius.port)));

// Usernames RADIUS has, and does not have.
const sql = box("radius", radius.port);
const state = async (name, up, more) => (await pushLine({ ...sql, ...more }, name, up)).state;
radius.radcheck = [["arjun", "Cleartext-Password", ":=", "p"], ["old", "Auth-Type", ":=", "Reject"]];
radius.groups = ["grouped"];
out.unknown = [await pushLine(sql, "arjum", false), await state("arjum", true), await state("old", false), radius.radcheck.length];
out.known = [await state("arjun", false), await state("arjun", false), radius.radcheck.filter((row) => row[3] === "Reject").length, await state("grouped", false)];
out.on = [await state("arjun", true), radius.radcheck.filter((row) => row[0] === "arjun").length];

// Somebody who is online.
radius.sessions = [["arjun", "127.0.0.77", "81a"]];
out.online = await pushLine(sql, "arjun", false);
let online = true;
const nas = await scriptedRouter((words, say) => {
  if (words[0] === "/ppp/active/print" && online) say("!re", "=.id=*8");
  if (words[0] === "/ip/address/print") for (const address of ["10.0.0.1/24", "127.0.0.77/32"]) say("!re", `=address=${address}`);
  if (words[0] === "/ppp/active/remove") online = false;
  say("!done");
});
const router = box("mikrotik", nas.port);
out.dropped = [await state("arjun", false, { router }), online, nas.heard.some((line) => line.includes("/ppp/secret"))];
out.oldRecord = await pushLine({ ...sql, router }, "arjun", false);
radius.sessions = [["arjun", "10.9.9.9", "81a"]];
out.elsewhere = await pushLine({ ...sql, router }, "arjun", false);
out.routerDown = await pushLine({ ...sql, router: box("mikrotik", rude.port) }, "arjun", false);

// The disconnect secret. Error 503 means the router does not have that session.
radius.sessions = [["arjun", "127.0.0.77", "81a"]];
const port = await disconnectPort("127.0.0.77", "s3");
out.secret = [];
for (const [cause, coaSecret] of [[0, "s3"], [503, "s3"], [406, "s3"]]) {
  port.cause = cause;
  out.secret.push(await state("arjun", false, { coaSecret }));
}
port.close();

// On the desk: it is shown, tried again, and settled once the session is over.
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const id = one("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id", desk).id;
const today = todayISO();
getDb().exec("DELETE FROM payments; DELETE FROM upi_claims; UPDATE customers SET line_error = '', disconnect_unpaid = 0, promise_on = ''");
run("UPDATE providers SET line_kind = 'radius', line_host = '127.0.0.1', line_port = ?, line_user = 'x', line_secret = 'right', line_db = 'radius', line_tls = 0 WHERE id = ?", radius.port, desk);
run("UPDATE customers SET line_name = 'arjun', status = 'active', cut_for = '', disconnect_unpaid = 1, renew_date = ? WHERE id = ?", addDays(today, -2), id);
const person = () => getSubscriber(id, desk);
const cut = await cutUnpaidLines(Date.parse(`${today}T12:00:00+05:30`));
out.cut = [cut.cut, person().status, listStuckLines(desk).length, (await retryLines()).failed];
radius.sessions = [];
out.over = [(await retryLines()).done, person().line_error, listStuckLines(desk).length];
radius.sessions = [["arjun", "127.0.0.77", "81b"]];
await setLine(desk, person(), false);
out.byHand = listStuckLines(desk).length;
// One router that hangs up does not stop the hourly job.
run("UPDATE providers SET line_kind = 'mikrotik', line_port = ? WHERE id = ?", rude.port, desk);
out.job = await timed(retryLines());

// Settings
const none = lineBox(getProvider(desk)).router;
run("UPDATE providers SET line_kind = 'radius', line_drop_host = 'r.example.com', line_drop_port = 8729, line_drop_user = 'u', line_drop_secret = 'p', line_drop_cert = 'c' WHERE id = ?", desk);
const { host, encrypted, cert } = lineBox(getProvider(desk)).router;
run("UPDATE providers SET line_kind = 'mikrotik' WHERE id = ?", desk);
out.saved = [none === undefined, host, encrypted, cert, lineBox(getProvider(desk)).router === undefined];
console.log(JSON.stringify(out));
process.exit(0);
