// Welcome emails go out in the background and are tried again. Run by welcome.test.mjs, with a stand-in mail service.
const { getDb, one, run } = await import("../lib/db.ts");
const { hashPassword, verifyPassword } = await import("../lib/password.ts");
const { queueWelcome, retryWelcomes, sendWelcomes, welcomeNotNeeded, welcomeReport } = await import("../lib/welcome.ts");

process.env.SMTP_FROM = "test@example.com";
const calls = [];
const inbox = new Map();
let answer = () => 200;
globalThis.fetch = async (url, options) => {
  const mails = [JSON.parse(options.body)].flat();
  const status = answer(mails);
  calls.push([mails.length, status]);
  if (status === 200) for (const mail of mails) inbox.set(mail.to[0], [...(inbox.get(mail.to[0]) ?? []), /Password: (\S+)/.exec(mail.text)[1]]);
  return new Response("{}", { status });
};
// The pauses between tries are for the real service.
const wait = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => wait(fn, ms > 400 && ms < 5000 ? 0 : ms, ...rest);

const db = getDb();
const HOUR = 3600e3;
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const plan = one("SELECT id FROM plans WHERE provider_id = ?", desk).id;
let now = Date.now();
const clock = () => now;
let next = 0;
const add = (batch = 1) => {
  const email = `new${(next += 1)}@example.com`;
  const user = Number(run("INSERT INTO users (email, password_hash, role, name, created_at, provider_id, is_owner) VALUES (?, '', 'customer', ?, '2026-01-01 10:00', ?, 0)", email, `New ${next}`, desk).lastInsertRowid);
  run("INSERT INTO customers (user_id, mobile, address, city, status, plan_id, renew_date, installation_date, notes) VALUES (?, '9876543210', 'Road', 'Mumbai', 'active', ?, '2027-01-01', '2026-01-01', '')", user, plan);
  queueWelcome(user, desk, batch, "", now);
  return { user, email };
};
const clear = () => {
  db.exec("DELETE FROM welcome_mails");
  calls.length = 0;
  inbox.clear();
};
const report = (batch = 1) => {
  const { sent, onTheWay, missing, stopped } = welcomeReport(desk, batch, now);
  return [sent, onTheWay, missing.length, stopped];
};
const opens = ({ user, email }, at = -1) => verifyPassword(inbox.get(email).at(at), one("SELECT password_hash FROM users WHERE id = ?", user).password_hash);
const out = {};

// Email is not connected: they wait.
const early = add();
out.notConnected = [await sendWelcomes(clock), report()];
process.env.RESEND_API_KEY = "test";
await sendWelcomes(clock);
out.connected = [opens(early), report()];

// In groups, one each, and two runs at the same time do not send twice.
clear();
const many120 = Array.from({ length: 120 }, () => add());
out.before = report();
await Promise.all([sendWelcomes(clock), sendWelcomes(clock)]);
out.groups = calls.map(([count]) => count);
out.each = [inbox.size, [...inbox.values()].every((list) => list.length === 1), many120.slice(0, 5).every((person) => opens(person)), new Set([...inbox.values()].flat()).size];
out.after = report();
await sendWelcomes(clock);
out.again = calls.length;

// Busy for a moment: the group is tried again at once.
clear();
add();
let busy = 2;
answer = () => (busy-- > 0 ? 429 : 200);
await sendWelcomes(clock);
out.busy = [calls.map(([, status]) => status), report()];

// One bad address does not hold back the others.
clear();
const good = add();
const bad = add();
answer = (mails) => (mails.some((mail) => mail.to[0] === bad.email) ? 422 : 200);
await sendWelcomes(clock);
out.oneBad = [inbox.has(good.email), report(), one("SELECT problem FROM welcome_mails WHERE sent_at = 0").problem];

// The limit is reached: the run stops, and a later one goes on with everybody.
clear();
Array.from({ length: 70 }, () => add());
answer = () => 429;
out.limit = [await sendWelcomes(clock), report(), one("SELECT problem FROM welcome_mails WHERE tries = 1").problem];
answer = () => 200;
now += HOUR;
out.hourLater = [await sendWelcomes(clock), report()];

// Waits get longer, it stops after 3 days, and "Send again" starts over.
clear();
add();
answer = () => 500;
let tries = 0;
for (let hour = 0; hour <= 100; hour += 1, now += HOUR) tries += (await sendWelcomes(clock)).failed;
out.stopped = [tries, report()];
answer = () => 200;
out.resent = [retryWelcomes({ providerId: desk }, now), await sendWelcomes(clock), report()];

// Nobody loses a password they chose, and nobody who signed in or left is written to.
clear();
const chose = add();
run("UPDATE users SET password_hash = ? WHERE id = ?", hashPassword("my-own-pass-1"), chose.user);
welcomeNotNeeded(chose.user);
const signedIn = add();
run("UPDATE users SET last_login = '2026-01-02 10:00' WHERE id = ?", signedIn.user);
const left = add();
run("UPDATE customers SET left_on = '2026-01-02' WHERE user_id = ?", left.user);
out.notNeeded = [await sendWelcomes(clock), verifyPassword("my-own-pass-1", one("SELECT password_hash FROM users WHERE id = ?", chose.user).password_hash), retryWelcomes({ providerId: desk }, now), report()];

// A corrected address gets it.
clear();
const typo = add();
answer = () => 422;
await sendWelcomes(clock);
run("UPDATE users SET email = 'right@example.com' WHERE id = ?", typo.user);
retryWelcomes({ userId: typo.user }, now);
answer = () => 200;
await sendWelcomes(clock);
out.corrected = [opens({ user: typo.user, email: "right@example.com" }), report()];
console.log(JSON.stringify(out));
