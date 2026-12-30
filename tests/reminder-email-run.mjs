// Who gets the automatic emails. Run by reminder-email.test.mjs. Mail goes to a stand-in, never to the internet.
const mails = [];
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  mails.push(...(Array.isArray(body) ? body : [body]));
  return new Response(JSON.stringify({ data: [] }), { status: 200 });
};
const { getDb, one, run } = await import("../lib/db.ts");
const { addDays, formatDate, nowStamp, todayISO } = await import("../lib/format.ts");
const { REMINDER_DEFAULTS, issueRenewalReminders } = await import("../lib/renewals.ts");

const db = getDb();
const today = todayISO();
const noon = Date.parse(`${today}T12:00:00+05:30`);
const night = Date.parse(`${today}T00:30:00+05:30`);
const desk = one("SELECT id FROM providers WHERE name = 'Lumen Fibre'").id;
const people = db.prepare("SELECT c.id, u.email FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id").all(desk);
db.exec("DELETE FROM reminders; DELETE FROM upi_claims; DELETE FROM payments; UPDATE customers SET status = 'suspended', reminders = 1, promise_on = '', promise_was_down = 0, disconnect_unpaid = 0");
const names = ["stays", "cut", "claim", "promised", "promiseToday", "soon", "off"];
const id = Object.fromEntries(names.map((name, index) => [name, people[index].id]));
const byMail = new Map(names.map((name, index) => [people[index].email, name]));
for (const name of names) run("UPDATE customers SET status = 'active', plan_amount = 1000, renew_date = ? WHERE id = ?", today, id[name]);
run("UPDATE customers SET disconnect_unpaid = 1 WHERE id = ?", id.cut);
run("UPDATE customers SET promise_on = ? WHERE id = ?", addDays(today, 5), id.promised);
run("UPDATE customers SET renew_date = ?, promise_on = ?, promise_was_down = 1 WHERE id = ?", addDays(today, -4), today, id.promiseToday);
run("UPDATE customers SET renew_date = ? WHERE id = ?", addDays(today, 3), id.soon);
run("UPDATE customers SET reminders = 0 WHERE id = ?", id.off);
run("INSERT INTO upi_claims (provider_id, customer_id, amount, utr, line_items, promo_name, renew_date, status, created_at) VALUES (?, ?, 1000, '123456789012', '[]', '', ?, 'pending', ?)", desk, id.claim, today, nowStamp());

const send = async (at = noon) => {
  await issueRenewalReminders(desk, at);
  return Object.fromEntries(mails.splice(0).map((mail) => [byMail.get([mail.to].flat()[0]), mail.text]));
};
const out = { date: formatDate(today) };
out.night = await send(night);
run("UPDATE providers SET closed_at = ? WHERE id = ?", `${today} 08:00`, desk);
out.closed = await send();
run("UPDATE providers SET closed_at = '' WHERE id = ?", desk);
out.first = await send();
out.again = await send();
run("UPDATE upi_claims SET status = 'rejected'");
out.rejected = Object.keys(await send());
// The promised day arrives.
run("UPDATE customers SET promise_on = ? WHERE id = ?", addDays(today, 3), id.promised);
out.promiseNear = await send();
db.exec("DELETE FROM reminders");
run("UPDATE providers SET reminder_due_body = ? WHERE id = ?", REMINDER_DEFAULTS.dueBody, desk);
out.savedDefault = (await send()).stays;
db.exec("DELETE FROM reminders");
run("UPDATE providers SET reminder_due_body = 'Pay {amount} or be disconnected.' WHERE id = ?", desk);
out.own = (await send()).stays;
console.log(JSON.stringify(out));
