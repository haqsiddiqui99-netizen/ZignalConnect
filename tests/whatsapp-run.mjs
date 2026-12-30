// Sends reminders to a pretend Meta server. Run by whatsapp.test.mjs, which reads the JSON it prints. No real message goes out.
import crypto from "node:crypto";

Object.assign(process.env, {
  WHATSAPP_TOKEN: "test-token",
  WHATSAPP_PHONE_ID: "111",
  WHATSAPP_REMINDER_TEMPLATE: "payment_reminder",
  WHATSAPP_APP_SECRET: "test-secret",
  WHATSAPP_VERIFY_TOKEN: "test-verify",
});
const calls = [];
let answer = () => ({ status: 200, body: {} });
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  calls.push({ url: String(url), auth: init.headers.Authorization, body });
  const reply = answer(body);
  if (reply === "offline") throw new TypeError("fetch failed");
  return new Response(JSON.stringify(reply.body), { status: reply.status });
};
console.error = () => {};
let made = 0;
const accept = () => ({ status: 200, body: { messages: [{ id: `wamid.${(made += 1)}` }] } });
const refuse = (code) => () => ({ status: 400, body: { error: { code } } });

const { getDb } = await import("../lib/db.ts");
const { reminderHours, addDays, todayISO } = await import("../lib/format.ts");
const { listDues, whatsAppableDues } = await import("../lib/dues.ts");
const { applyWhatsAppStatuses, dueJob, issueWhatsAppReminders, sendWhatsAppReminders } = await import("../lib/whatsapp-reminders.ts");
const { whatsAppChallenge, whatsAppSignatureValid } = await import("../lib/whatsapp.ts");

const db = getDb();
const desk = db.prepare("SELECT id, name, whatsapp_auto FROM providers WHERE name = 'Lumen Fibre'").get();
const people = db.prepare("SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id").all(desk.id).map((row) => row.id);
const today = todayISO();
db.exec("DELETE FROM reminders");
db.exec("DELETE FROM payments");
const days = [-2, 0, 3, 5, 3, 3];
people.forEach((id, i) =>
  db.prepare("UPDATE customers SET renew_date = ?, status = ?, mobile = '98200911' || printf('%02d', id), reminders = ?, promise_on = '' WHERE id = ?").run(
    i < days.length ? addDays(today, days[i]) : addDays(today, 60),
    i === 4 ? "disconnected" : "active",
    i === 5 ? 0 : 1,
    id,
  ),
);
const rows = () => listDues(desk.id, desk.name);
const row = (i) => rows().find((item) => item.id === people[i]);
const count = () => db.prepare("SELECT COUNT(*) AS n FROM reminders WHERE channel = 'whatsapp'").get().n;
const out = { auto: desk.whatsapp_auto };

// The daily run.
answer = accept;
const noon = new Date(`${today}T06:30:00Z`);
const night = new Date(`${today}T20:00:00Z`);
out.off = await issueWhatsAppReminders(desk, noon);
const on = { ...desk, whatsapp_auto: 1 };
out.night = await issueWhatsAppReminders(on, night);
out.beforeNoon = calls.length;
out.noon = await issueWhatsAppReminders(on, noon);
out.again = await issueWhatsAppReminders(on, noon);
out.to = calls.map((call) => call.body.to).sort();
out.expected = [people[1], people[2]].map((id) => `9198200911${String(id).padStart(2, "0")}`).sort();
out.call = calls[0];
out.history = db.prepare("SELECT body FROM reminders ORDER BY id LIMIT 1").get().body;
out.hours = ["03:29", "03:30", "14:29", "14:30"].map((time) => reminderHours(Date.parse(`${today}T${time}:00Z`)));

// A click by two people at once sends one message.
const before = calls.length;
const pair = await Promise.all([1, 2].map(() => sendWhatsAppReminders([dueJob(row(0), desk.name)])));
out.pair = { calls: calls.length - before, sent: pair[0].sent + pair[1].sent, skipped: pair[0].skipped + pair[1].skipped };
out.leftToday = whatsAppableDues(rows()).map((item) => people.indexOf(item.id)).sort();

// Meta's reports.
const id = db.prepare("SELECT wa_id FROM reminders WHERE customer_id = ?").get(people[0]).wa_id;
const report = (status, code) => applyWhatsAppStatuses({ entry: [{ changes: [{ value: { statuses: [{ id, status, errors: code ? [{ code }] : undefined }] } }] }] });
report("read");
report("delivered");
out.read = row(0).whatsappStatus;
db.prepare("UPDATE reminders SET wa_status = 'sent' WHERE wa_id = ?").run(id);
report("failed", 131026);
out.failed = { status: row(0).whatsappStatus, error: row(0).whatsappError, at: row(0).whatsappAt, retry: whatsAppableDues(rows()).some((item) => item.id === people[0]) };
out.unknown = applyWhatsAppStatuses({ entry: [{ changes: [{ value: { messages: [{ id: "x" }] } }] }] });

// One bad number does not stop the rest. A problem with the account does, and leaves nothing marked as sent.
db.exec("DELETE FROM reminders");
answer = refuse(131030);
out.badNumber = await sendWhatsAppReminders([0, 1, 2].map((i) => dueJob(row(i), desk.name)));
db.exec("DELETE FROM reminders");
const many = Array.from({ length: 30 }, (_, i) => ({ ...dueJob(row(0), desk.name), customerId: people[i % people.length] }));
let start = calls.length;
answer = refuse(190);
out.expired = { ...(await sendWhatsAppReminders(many.slice(0, 8))), calls: calls.length - start, kept: count() };
start = calls.length;
answer = () => "offline";
out.offline = { ...(await sendWhatsAppReminders(many.slice(0, 8))), calls: calls.length - start, kept: count() };

// Callback checks.
const raw = '{"entry":[]}';
const good = `sha256=${crypto.createHmac("sha256", "test-secret").update(raw).digest("hex")}`;
out.signature = [whatsAppSignatureValid(raw, good), whatsAppSignatureValid(`${raw} `, good), whatsAppSignatureValid(raw, "")];
const ask = (token) => whatsAppChallenge(new URLSearchParams({ "hub.mode": "subscribe", "hub.verify_token": token, "hub.challenge": "42" }));
out.challenge = [ask("test-verify"), ask("wrong")];
delete process.env.WHATSAPP_APP_SECRET;
out.noSecret = whatsAppSignatureValid(raw, good);
delete process.env.WHATSAPP_REMINDER_TEMPLATE;
start = calls.length;
out.notConnected = { ...(await issueWhatsAppReminders(on, noon)), calls: calls.length - start };
console.log(JSON.stringify(out));
