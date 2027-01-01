import { billCycleLabel } from "@/lib/bill-cycle";
import { closeCoveredBills } from "@/lib/advance";
import { openBill } from "@/lib/balance";
import { many, one, run } from "@/lib/db";
import { ensureDeskCharges, nextDeskFeeDate } from "@/lib/desk-billing";
import { listDues, type DueReminder, type DueRow } from "@/lib/dues";
import { dueDates } from "@/lib/reminder-text";
import { BILL_TERMS, CATALOG, allows, isBillTerm, isProductPlan, termQuote, type BillTerm, type ProductPlan } from "@/lib/entitlements";
import { addDays, daysUntil, formatDate, formatInr, formatSpeed, isDate, nowStamp, reminderHours, todayISO } from "@/lib/format";
import { mailConfigured, renewalMail, sendMail, sendMailBatch, type MailJob } from "@/lib/mail";
import { retryLines } from "@/lib/line-sync";
import { cutUnpaidLines, settleExpiredDeskPromises, settleExpiredPromises } from "@/lib/promise-pay";
import { deskMailSettings, getPlatformProfile, getProvider, getSubscriber } from "@/lib/queries";
import { gstAdded } from "@/lib/tax";
import { issueWhatsAppReminders } from "@/lib/whatsapp-reminders";

function deskFeeText(fee: number) {
  const added = getPlatformProfile().gstin ? gstAdded(fee) : null;
  return added ? `${formatInr(fee)} + GST ${formatInr(added.tax)}` : formatInr(fee);
}

/** The end of the standard due-date message. Left out for a line that stays on when a bill is not paid. */
const CUT_WARNING = " If the bill is not paid, the connection will be disconnected.";

export const REMINDER_DEFAULTS = {
  soonTitle: "Renewal in 3 days",
  soonBody: "{plan} renews on {date}. The amount due is {amount}. Please pay within the next 3 days.",
  dueTitle: "Last day to pay",
  dueBody: `Today, {date}, is the last day to pay {amount} for {plan}.${CUT_WARNING}`,
};

function fillReminder(
  template: string,
  fields: { name: string; plan: string; date: string; amount: string; isp: string },
) {
  return template
    .replaceAll("{name}", fields.name)
    .replaceAll("{plan}", fields.plan)
    .replaceAll("{date}", fields.date)
    .replaceAll("{amount}", fields.amount)
    .replaceAll("{isp}", fields.isp);
}

function amountDue(customerId: number, providerId: number) {
  const person = getSubscriber(customerId, providerId);
  if (!person) return null;
  return { person, due: openBill(person).balance };
}

export function postOnboardingMessage(customerId: number, providerId: number) {
  if (one("SELECT id FROM reminders WHERE customer_id = ? AND stage = 'onboard'", customerId)) return;
  const billed = amountDue(customerId, providerId);
  const provider = getProvider(providerId);
  if (!billed || !provider) return;
  const { person, due } = billed;
  const amount = due > 0 ? due : person.plan_amount || person.price;
  const plan = `${person.plan_name} · ${formatSpeed(person.speed_mbps)} · ${billCycleLabel(person.bill_cycle).toLowerCase()} · ${formatInr(amount)}`;
  const title = `Welcome to ${provider.name}`.slice(0, 80);
  const body = `Your plan is ${plan}. The next payment date is ${formatDate(person.renew_date)}. Sign-in details were sent to ${person.email}.`;
  run(
    "INSERT INTO reminders (customer_id, title, body, created_at, channel, stage, cycle_date) VALUES (?, ?, ?, ?, 'email', 'onboard', '')",
    customerId,
    title,
    body.slice(0, 400),
    nowStamp(),
  );
}

/** The standard messages speak of one bill, so somebody with more gets these. */
function severalBills(row: DueRow, remind: DueReminder) {
  const list = ` This is for ${remind.dates.length} bills: ${dueDates(remind.dates)}.`;
  if (remind.upcoming > 0) {
    const date = formatDate(remind.dueOn);
    const unpaid = row.dates.length === 1 ? `Your bill of ${dueDates(row.dates)}` : `${row.dates.length} bills (${dueDates(row.dates)})`;
    const body = `${unpaid} for ${row.planName} ${row.dates.length === 1 ? "is" : "are"} unpaid: ${formatInr(row.balance)}. The next bill of ${formatInr(remind.upcoming)} is due on ${date}. Please pay ${formatInr(remind.balance)} in total by then to keep your connection running.`;
    return { title: "Payment overdue, next bill in 3 days", body, list };
  }
  return { title: row.title, body: `${row.body}${remind.stage === "due" && row.cutsOff ? CUT_WARNING : ""}`, list };
}

/**
 * The automatic emails: 3 days before each due date, and on the day. Payments due decides who owes what, so a promise moves
 * the date, and nobody is asked to pay again while a UPI payment waits for the desk to confirm it.
 */
export async function issueRenewalReminders(providerId: number, at = Date.now()) {
  const provider = getProvider(providerId);
  if (!provider || provider.closed_at || !allows(provider.product_plan, "renewalReminders")) return { emailed: 0, failed: 0 };
  if (!mailConfigured() || !reminderHours(at)) return { emailed: 0, failed: 0 };

  // First decide who is due a reminder, then send them all together. Sending one at a time made a big ISP wait minutes.
  const queue: Array<{ lineId: number; stage: string; cycleDate: string; title: string; body: string; email: string; job: MailJob }> = [];
  for (const row of listDues(providerId, provider.name)) {
    const { remind } = row;
    if (!remind) continue;
    const { stage } = remind;
    if (one("SELECT id FROM reminders WHERE customer_id = ? AND stage = ? AND cycle_date = ?", row.id, stage, remind.dueOn)) continue;
    const fields = {
      name: row.name,
      plan: row.planName,
      date: formatDate(remind.dueOn),
      amount: formatInr(remind.balance),
      isp: provider.name,
    };
    const several = remind.dates.length > 1 ? severalBills(row, remind) : null;
    const own = stage === "soon" ? provider.reminder_soon_body : provider.reminder_due_body;
    let template = own || (stage === "soon" ? REMINDER_DEFAULTS.soonBody : REMINDER_DEFAULTS.dueBody);
    // Saving the settings page keeps the standard message as the desk's own, so it is known by its words.
    const standard = template === (stage === "soon" ? REMINDER_DEFAULTS.soonBody : REMINDER_DEFAULTS.dueBody);
    if (template === REMINDER_DEFAULTS.dueBody && !row.cutsOff) template = template.replace(CUT_WARNING, "");
    const standardTitle = stage === "soon" ? REMINDER_DEFAULTS.soonTitle : REMINDER_DEFAULTS.dueTitle;
    const ownTitle = (stage === "soon" ? provider.reminder_soon_title : provider.reminder_due_title) || standardTitle;
    const title = (several && ownTitle === standardTitle ? several.title : fillReminder(ownTitle, fields)).slice(0, 80);
    // The desk's own words stay, with the bills after them, and there is always room for those.
    const body = several ? (standard ? several.body : `${fillReminder(template, fields).slice(0, 400 - several.list.length)}${several.list}`).slice(0, 400) : fillReminder(template, fields).slice(0, 400);
    const mail = renewalMail({ ispName: provider.name, signoff: provider.name, title, body });
    queue.push({
      lineId: row.id,
      stage,
      cycleDate: remind.dueOn,
      title,
      body,
      email: row.email,
      job: { to: row.email, subject: mail.subject, text: mail.text, html: mail.html },
    });
  }

  const results = await sendMailBatch(queue.map((item) => item.job));
  let emailed = 0;
  let failed = 0;
  queue.forEach((item, index) => {
    if (!results[index]?.ok) {
      failed += 1;
      return;
    }
    // Only a sent reminder is recorded, so one that failed is tried again on the next hourly run.
    try {
      run(
        "INSERT INTO reminders (customer_id, title, body, created_at, channel, stage, cycle_date) VALUES (?, ?, ?, ?, 'email', ?, ?)",
        item.lineId,
        item.title,
        item.body,
        nowStamp(),
        item.stage,
        item.cycleDate,
      );
    } catch {
      // Another run recorded the same reminder first. The mail has gone out once from each, which is rare and harmless.
    }
    emailed += 1;
  });
  return { emailed, failed };
}

export function postDeskWelcome(providerId: number, title: string, body: string) {
  if (one("SELECT id FROM desk_notices WHERE provider_id = ? AND stage = 'onboard'", providerId)) return;
  run(
    "INSERT INTO desk_notices (provider_id, title, body, created_at, channel, stage, cycle_date) VALUES (?, ?, ?, ?, 'email', 'onboard', '')",
    providerId,
    title.slice(0, 80),
    body.slice(0, 400),
    nowStamp(),
  );
}

export async function issueDeskFeeReminders(providerId: number, at = Date.now()) {
  const settings = deskMailSettings();
  if (!settings.on || !reminderHours(at)) return { emailed: 0, failed: 0 };
  const provider = getProvider(providerId);
  if (!provider || provider.closed_at) return { emailed: 0, failed: 0 };
  const owner = one<{ email: string; name: string }>(
    "SELECT email, name FROM users WHERE provider_id = ? AND is_owner = 1 LIMIT 1",
    providerId,
  );
  if (!owner?.email) return { emailed: 0, failed: 0 };
  const plan: ProductPlan = isProductPlan(provider.product_plan) ? provider.product_plan : "pro";
  const term: BillTerm = isBillTerm(provider.billing_term) ? provider.billing_term : "monthly";
  const cycleDue = nextDeskFeeDate(provider);
  const dueOn = isDate(provider.promise_on) && provider.promise_on >= todayISO() ? provider.promise_on : cycleDue;
  if (!dueOn) return { emailed: 0, failed: 0 };
  const days = daysUntil(dueOn);
  const stage = days === 3 ? "soon" : days === 0 ? "due" : null;
  if (!stage) return { emailed: 0, failed: 0 };
  if (one("SELECT id FROM desk_notices WHERE provider_id = ? AND stage = ? AND cycle_date = ?", providerId, stage, dueOn)) {
    return { emailed: 0, failed: 0 };
  }
  const quote = termQuote(CATALOG[plan].price, term);
  const termLabel = BILL_TERMS.find((item) => item.id === term)?.label ?? "Monthly";
  const fields = {
    name: owner.name,
    plan: `${CATALOG[plan].label} · ${termLabel}`,
    date: formatDate(dueOn),
    amount: deskFeeText(quote.due),
    isp: provider.name,
  };
  const title = fillReminder(stage === "soon" ? settings.soonTitle : settings.dueTitle, fields).slice(0, 80);
  const body = fillReminder(stage === "soon" ? settings.soonBody : settings.dueBody, fields).slice(0, 400);
  if (!mailConfigured()) return { emailed: 0, failed: 0 };
  const mail = renewalMail({ ispName: provider.name, signoff: "Zignal Connect", title, body });
  const sent = await sendMail(owner.email, mail.subject, mail.text, mail.html);
  if (!sent.ok) return { emailed: 0, failed: 1 };
  run(
    "INSERT INTO desk_notices (provider_id, title, body, created_at, channel, stage, cycle_date) VALUES (?, ?, ?, ?, 'email', ?, ?)",
    providerId,
    title,
    body,
    nowStamp(),
    stage,
    dueOn,
  );
  return { emailed: 1, failed: 0 };
}

export async function sendDeskNote(providerId: number, title: string, body: string) {
  const provider = getProvider(providerId);
  if (!provider || provider.closed_at) return { ok: false as const, detail: "That desk is closed, so the note was not sent." };
  const owner = one<{ email: string; name: string }>(
    "SELECT email, name FROM users WHERE provider_id = ? AND is_owner = 1 LIMIT 1",
    providerId,
  );
  if (!owner?.email) return { ok: false as const, detail: "This desk has no owner email, so the note was not sent." };
  if (!mailConfigured()) return { ok: false as const, detail: "Email is not connected yet, so the note was not sent." };
  const plan: ProductPlan = isProductPlan(provider.product_plan) ? provider.product_plan : "pro";
  const term: BillTerm = isBillTerm(provider.billing_term) ? provider.billing_term : "monthly";
  const dueOn = nextDeskFeeDate(provider);
  const termLabel = BILL_TERMS.find((item) => item.id === term)?.label ?? "Monthly";
  const fields = {
    name: owner.name,
    plan: `${CATALOG[plan].label} · ${termLabel}`,
    date: dueOn ? formatDate(dueOn) : "",
    amount: deskFeeText(termQuote(CATALOG[plan].price, term).due),
    isp: provider.name,
  };
  const filledTitle = fillReminder(title, fields).slice(0, 80);
  const filledBody = fillReminder(body, fields).slice(0, 400);
  const mail = renewalMail({ ispName: provider.name, signoff: "Zignal Connect", title: filledTitle, body: filledBody });
  const sent = await sendMail(owner.email, mail.subject, mail.text, mail.html);
  if (!sent.ok) return { ok: false as const, detail: sent.detail };
  run(
    "INSERT INTO desk_notices (provider_id, title, body, created_at, channel, stage, cycle_date) VALUES (?, ?, ?, ?, 'email', 'custom', ?)",
    providerId,
    filledTitle,
    filledBody,
    nowStamp(),
    `${Date.now()}-${providerId}`,
  );
  return { ok: true as const };
}

/** A desk whose owner never confirmed the email has no data. After a week it is removed, so the email is free again. */
export function purgeUnconfirmedDesks() {
  const cutoff = addDays(todayISO(), -7);
  const stale = many<{ id: number; provider_id: number | null }>(
    "SELECT id, provider_id FROM users WHERE email_verified = 0 AND is_owner = 1 AND substr(created_at, 1, 10) < ?",
    cutoff,
  );
  for (const user of stale) {
    run("DELETE FROM email_confirms WHERE user_id = ?", user.id);
    run("DELETE FROM password_resets WHERE user_id = ?", user.id);
    run("DELETE FROM users WHERE id = ?", user.id);
    if (user.provider_id) run("DELETE FROM providers WHERE id = ? AND NOT EXISTS (SELECT 1 FROM users WHERE provider_id = ?)", user.provider_id, user.provider_id);
  }
  return stale.length;
}

export async function runMorningReminders() {
  purgeUnconfirmedDesks();
  // First, so nobody is reminded about or cut off for a bill that is already paid.
  closeCoveredBills();
  settleExpiredPromises();
  settleExpiredDeskPromises();
  ensureDeskCharges();
  const lines = await cutUnpaidLines();
  await retryLines();
  const providers = many<{ id: number; name: string; whatsapp_auto: number; product_plan: ProductPlan; closed_at: string }>(
    "SELECT id, name, whatsapp_auto, product_plan, closed_at FROM providers",
  );
  let emailed = 0;
  let failed = 0;
  const whatsapp = { sent: 0, failed: 0, detail: "" };
  for (const provider of providers) {
    const result = await issueRenewalReminders(provider.id);
    const desk = await issueDeskFeeReminders(provider.id);
    emailed += result.emailed + desk.emailed;
    failed += result.failed + desk.failed;
    if (provider.closed_at || !allows(provider.product_plan, "sms")) continue;
    const messages = await issueWhatsAppReminders(provider);
    whatsapp.sent += messages.sent;
    whatsapp.failed += messages.failed;
    whatsapp.detail ||= messages.detail;
  }
  return { emailed, failed, whatsapp, lines };
}
