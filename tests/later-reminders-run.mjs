// Automatic reminders for people who already have unpaid bills. Run by later-reminders.test.mjs. Nothing goes to the internet.
Object.assign(process.env, { WHATSAPP_TOKEN: "t", WHATSAPP_PHONE_ID: "1", WHATSAPP_REMINDER_TEMPLATE: "payment_reminder" });
const mails = [];
const messages = [];
let broken = false;
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  if (String(url).includes("resend")) {
    if (broken) return new Response("{}", { status: 500 });
    mails.push(...(Array.isArray(body) ? body : [body]));
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  }
  messages.push(body);
  return new Response(JSON.stringify({ messages: [{ id: `wamid.${messages.length}` }] }), { status: 200 });
};
const { getDb, one, run } = await import("../lib/db.ts");
const { addDays, formatDate, nowStamp, todayISO } = await import("../lib/format.ts");
const { issueRenewalReminders } = await import("../lib/renewals.ts");
const { issueWhatsAppReminders } = await import("../lib/whatsapp-reminders.ts");

const db = getDb();
const today = todayISO();
const noon = Date.parse(`${today}T12:00:00+05:30`);
const desk = one("SELECT id, name, product_plan FROM providers WHERE name = 'Lumen Fibre'");
const people = db.prepare("SELECT c.id, u.email FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? ORDER BY c.id").all(desk.id);
db.exec("DELETE FROM reminders; DELETE FROM upi_claims; DELETE FROM payments; DELETE FROM customer_charges; DELETE FROM customer_extra_plans; DELETE FROM customer_discounts");
// Weekly bills of 100, so the dates are the same whatever month the test runs in.
const ago = { dueToday: -14, dueSoon: -11, between: -9, off: -14, promised: -14, claim: -14, silent: -14, left: -14 };
const names = Object.keys(ago);
const id = Object.fromEntries(names.map((name, index) => [name, people[index].id]));
const byMail = new Map(names.map((name, index) => [people[index].email, name]));
const byMobile = new Map(names.map((name) => [`9198200911${String(id[name]).padStart(2, "0")}`, name]));
names.forEach((name) =>
  run(
    `UPDATE customers SET status = 'active', reminders = 1, promise_on = '', promise_was_down = 0, disconnect_unpaid = 0, off_since = '', off_days = 0, left_on = '', plan_label = 'Home', plan_amount = 100, plan_tax_included = 1, invoice_tax_included = 1,
     bill_cycle = 'weekly', plan_cycle = 'weekly', plan_parts = '', bill_from = '', installation_date = ?, renew_date = ?, mobile = ? WHERE id = ?`,
    addDays(today, ago[name] - 70), addDays(today, ago[name]), `98200911${String(id[name]).padStart(2, "0")}`, id[name],
  ),
);
run("UPDATE customers SET status = 'disconnected', off_since = ? WHERE id = ?", addDays(today, -10), id.off);
run("UPDATE customers SET promise_on = ? WHERE id = ?", addDays(today, 5), id.promised);
run("INSERT INTO upi_claims (provider_id, customer_id, amount, utr, line_items, renew_date, status, created_at) VALUES (?, ?, 100, '123456789012', '[]', ?, 'pending', ?)", desk.id, id.claim, addDays(today, -14), nowStamp());
run("UPDATE customers SET reminders = 0 WHERE id = ?", id.silent);
run("UPDATE customers SET left_on = ?, left_used = ? WHERE id = ?", addDays(today, -7), addDays(today, -7), id.left);

const email = async () => {
  const result = await issueRenewalReminders(desk.id, noon);
  return [result, Object.fromEntries(mails.splice(0).map((mail) => [byMail.get([mail.to].flat()[0]), [mail.subject, mail.text]]))];
};
const whatsapp = async () => {
  await issueWhatsAppReminders({ ...desk, whatsapp_auto: 1 }, new Date(noon));
  return Object.fromEntries(messages.splice(0).map((body) => [byMobile.get(body.to), body.template.components[0].parameters.map((item) => item.text).slice(2)]));
};
const day = (offset) => formatDate(addDays(today, offset));
const out = { day: Object.fromEntries([-14, -11, -7, -4, 0, 3].map((offset) => [offset, day(offset)])) };
broken = true;
out.failed = (await email())[0];
broken = false;
out.email = (await email())[1];
out.again = (await email())[1];
out.whatsapp = await whatsapp();
out.whatsappAgain = await whatsapp();

// Paid up to the next bill: that one was already announced.
run("UPDATE customers SET renew_date = ? WHERE id = ?", addDays(today, 3), id.dueSoon);
out.paid = (await email())[1];
run("UPDATE customers SET renew_date = ? WHERE id = ?", addDays(today, -11), id.dueSoon);

db.exec("DELETE FROM reminders");
run("UPDATE providers SET reminder_soon_title = 'Hello', reminder_soon_body = ?, reminder_due_body = ? WHERE id = ?", "Pay {amount} by {date}.", `{amount} ${"x".repeat(380)}`, desk.id);
run("UPDATE customers SET disconnect_unpaid = 1 WHERE id = ?", id.dueToday);
out.own = (await email())[1];
out.longest = one("SELECT MAX(length(body)) AS n FROM reminders").n;
db.exec("DELETE FROM reminders");
run("UPDATE providers SET reminder_due_body = '' WHERE id = ?", desk.id);
out.warned = (await email())[1].dueToday[1];
console.log(JSON.stringify(out));
