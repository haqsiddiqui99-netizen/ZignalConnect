import { billParts } from "@/lib/bill-parts";
import { many, one, run } from "@/lib/db";
import { addDays, daysUntil, formatDate, formatInr, isDate, nowStamp, todayISO } from "@/lib/format";
import {
  subscriberSelect,
  type Subscriber,
} from "@/lib/queries";
import { failedCut } from "@/lib/line-sync";
import { owedOn, type Account, type Owed } from "@/lib/owed";
import { dueDates, whatsAppLink, whatsAppText } from "@/lib/reminder-text";

export const DUE_AHEAD_DAYS = 7;
export const DUES_PAGE_SIZE = 50;

export const DUE_VIEWS = [
  { value: "all", label: "All payments due" },
  { value: "overdue", label: "Overdue" },
  { value: "today", label: "Due today" },
  { value: "soon", label: `Next ${DUE_AHEAD_DAYS} days` },
] as const;

export type DueView = (typeof DUE_VIEWS)[number]["value"];

/** Why a reminder is held back. Empty means it can be sent. */
export type DueHold = "" | "off" | "claim" | "import" | "covered";

export type DueRow = {
  id: number;
  name: string;
  email: string;
  mobile: string;
  userCode: string;
  planName: string;
  status: Subscriber["status"];
  /** The day they closed the connection. Then this is their final bill. */
  left: string;
  dueOn: string;
  days: number;
  promised: boolean;
  /** The due date of every bill that is due and unpaid, oldest first. A line that stays on without payment has several. */
  dates: string[];
  /** All of those bills together. */
  bill: number;
  partPaid: number;
  balance: number;
  hold: DueHold;
  /** Not paying turns the line off, by the subscriber's own setting or because a promise turned it back on. */
  cutsOff: boolean;
  /** Why the line is still on although it should have been turned off. */
  cutFailed: string;
  /** When WhatsApp last carried a reminder. Empty when the last one failed. */
  whatsappAt: string;
  /** How: "" is opened by staff to send themselves; otherwise the app sent it, and this is Meta's latest word. */
  whatsappStatus: string;
  whatsappError: string;
  emailAt: string;
  title: string;
  body: string;
  whatsappLink: string;
  /** The automatic reminder for today, or null. */
  remind: DueReminder | null;
};

/** One goes 3 days before each due date and one on the day, also for the later bills of somebody who is already behind. */
export type DueReminder = {
  stage: "soon" | "due";
  /** The due date it is for. The same one never goes twice. */
  dueOn: string;
  /** What to pay in all by that date, and the due dates of the bills it is for. */
  balance: number;
  dates: string[];
  /** A bill that is not due yet, for somebody who already has unpaid ones. */
  upcoming: number;
};

/** The days before a due date when the first automatic reminder goes. */
const SOON_DAYS = 3;

function reminderToday(account: Account, owed: Owed, bill: { dueOn: string; days: number; dates: string[]; promised: boolean }, today: string): DueReminder | null {
  const { person } = account;
  if (person.status === "disconnected") return null;
  const now = { dueOn: bill.dueOn, balance: owed.balance, dates: bill.dates, upcoming: 0 };
  if (bill.days === SOON_DAYS) return { stage: "soon", ...now };
  if (bill.days === 0) return { stage: "due", ...now };
  // A promise covers all that is owed, and a final bill has none after it.
  if (bill.days > 0 || bill.promised || person.left_on) return null;
  if (bill.dates.at(-1) === today) return { stage: "due", ...now, dueOn: today };
  if (owed.next !== addDays(today, SOON_DAYS)) return null;
  const then = owedOn(account, owed.received, owed.next);
  const upcoming = then.due - owed.due;
  if (upcoming <= 0) return null;
  return { stage: "soon", dueOn: owed.next, balance: then.balance, dates: [...bill.dates, owed.next], upcoming };
}

export function isDueView(value: string | undefined): value is DueView {
  return DUE_VIEWS.some((item) => item.value === value);
}

export function sentToday(stamp: string, today = todayISO()) {
  return stamp.slice(0, 10) === today;
}

function dueMessage(input: { name: string; isp: string; plan: string; dueOn: string; days: number; balance: number; partPaid: number; down: boolean; left: string; dates: string[] }) {
  const amount = formatInr(input.balance);
  const date = formatDate(input.dueOn);
  const received = input.partPaid > 0 ? ` This is the balance after the ${formatInr(input.partPaid)} we have received.` : "";
  let title = "Payment reminder";
  let ask = `Your payment of ${amount} for ${input.plan} is due on ${date}.${received} Please pay by then to keep your connection running.`;
  if (input.days === 0) {
    title = "Payment due today";
    ask = `Your payment of ${amount} for ${input.plan} is due today, ${date}.${received} Please pay today to keep your connection running.`;
  } else if (input.days < 0) {
    title = "Payment overdue";
    ask = `Your payment of ${amount} for ${input.plan} was due on ${date} and is still open.${received} Please pay now to ${input.down ? "restore" : "keep"} your connection${input.down ? "" : " running"}.`;
  }
  if (input.dates.length > 1) {
    title = input.days < 0 ? "Payment overdue" : "Payment reminder";
    ask = `You have ${input.dates.length} unpaid bills for ${input.plan}: ${dueDates(input.dates)}. The total to pay is ${amount}.${received} ${
      input.days < 0 ? "Please pay now" : `Please pay by ${date}`
    } to ${input.down ? "restore your connection" : "keep your connection running"}.`;
  }
  if (input.left) {
    title = "Final bill";
    ask = `Your connection for ${input.plan} was closed on ${formatDate(input.left)}. Your final bill has ${amount} to pay.${received} Please pay it to settle your account.`;
  }
  const body = `${ask} If you have already paid, please ignore this message.`;
  return { title, body, whatsapp: whatsAppText(input.name, body, input.isp) };
}

/**
 * Every subscriber with a bill that is overdue or due within a week, oldest first.
 * Paused and written-off lines are left out, as they are for the automatic emails.
 * Somebody who left is listed until their final bill is paid or written off.
 * A live promise moves the due date to the promised day.
 */
export function listDues(providerId: number, ispName: string, onlyId = 0): DueRow[] {
  const today = todayISO();
  const inScope = `u.provider_id = ? AND ((c.left_on = '' AND c.renew_date <= ? AND c.status <> 'suspended') OR (c.left_on <> '' AND (c.left_paid = 0
    OR EXISTS (SELECT 1 FROM customer_charges x WHERE x.customer_id = c.id AND x.frequency = 'once' AND x.billed = 0)))) AND c.status <> 'write_off'${onlyId ? " AND c.id = ?" : ""}`;
  const params: (string | number)[] = [providerId, addDays(today, DUE_AHEAD_DAYS), ...(onlyId ? [onlyId] : [])];
  const people = many<Subscriber>(`${subscriberSelect} WHERE ${inScope}`, ...params);
  if (people.length === 0) return [];

  const scope = `IN (SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE ${inScope})`;
  const parts = billParts(scope, params);
  const claims = new Set(
    many<{ id: number }>("SELECT customer_id AS id FROM upi_claims WHERE provider_id = ? AND status = 'pending'", providerId).map((row) => row.id),
  );
  const held = new Set(many<{ id: number }>("SELECT customer_id AS id FROM import_held WHERE provider_id = ? AND status = 'waiting'", providerId).map((row) => row.id));
  const sent = new Map(
    // The newest row of each channel. SQLite takes the other columns from the row that holds the MAX.
    many<{ id: number; channel: string; at: string; status: string; error: string }>(
      `SELECT customer_id AS id, channel, MAX(id) AS last, created_at AS at, wa_status AS status, wa_error AS error FROM reminders
       WHERE channel IN ('whatsapp', 'email') AND stage NOT IN ('onboard', 'custom') AND customer_id ${scope}
       GROUP BY customer_id, channel`,
      ...params,
    ).map((row) => [`${row.id}:${row.channel}`, row]),
  );

  const rows: DueRow[] = [];
  for (const person of people) {
    const account = { person, charges: parts.charges.get(person.id) ?? [], discounts: parts.discounts.get(person.id) ?? [], extraPlans: parts.extraPlans.get(person.id) ?? [] };
    const owed = owedOn(account, parts.partPaid.get(person.id) ?? 0, today);
    const bill = owed.due;
    if (bill <= 0) continue;
    const promised = isDate(person.promise_on) && person.promise_on >= today;
    const dueOn = promised ? person.promise_on : person.left_on && !(person.renew_date < person.left_on) ? person.left_on : person.renew_date;
    const days = daysUntil(dueOn);
    if (days > DUE_AHEAD_DAYS) continue;
    const { balance, received: partPaid } = owed;
    const dates = owed.bills.filter((item) => item.due > 0).map((item) => item.dueOn);
    const hold: DueHold = claims.has(person.id) ? "claim" : held.has(person.id) ? "import" : balance === 0 ? "covered" : person.reminders ? "" : "off";
    const message = dueMessage({
      name: person.name,
      isp: ispName,
      plan: person.plan_name,
      dueOn,
      days,
      balance,
      partPaid,
      down: person.status === "disconnected",
      left: person.left_on,
      dates,
    });
    const whatsapp = sent.get(`${person.id}:whatsapp`);
    rows.push({
      id: person.id,
      name: person.name,
      email: person.email,
      mobile: person.mobile,
      userCode: person.user_code,
      planName: person.plan_name,
      status: person.status,
      left: person.left_on,
      dueOn,
      days,
      promised,
      dates,
      bill,
      partPaid,
      balance,
      hold,
      cutsOff: !person.left_on && (person.disconnect_unpaid === 1 || person.promise_was_down === 1),
      cutFailed: balance > 0 && !claims.has(person.id) ? failedCut(person, today) : "",
      whatsappAt: whatsapp && whatsapp.status !== "failed" ? whatsapp.at : "",
      whatsappStatus: whatsapp?.status ?? "",
      whatsappError: whatsapp?.error ?? "",
      emailAt: sent.get(`${person.id}:email`)?.at ?? "",
      title: message.title,
      body: message.body,
      whatsappLink: hold ? "" : whatsAppLink(person.mobile, message.whatsapp),
      remind: hold ? null : reminderToday(account, owed, { dueOn, days, dates, promised }, today),
    });
  }
  return rows.sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.name.localeCompare(b.name));
}

export function inDueView(row: DueRow, view: DueView) {
  if (view === "overdue") return row.days < 0;
  if (view === "today") return row.days === 0;
  if (view === "soon") return row.days > 0;
  return true;
}

export function filterDues(rows: DueRow[], filters: { view: DueView; q?: string; todo?: boolean }) {
  const q = filters.q?.trim().toLowerCase() ?? "";
  return rows.filter((row) => {
    if (!inDueView(row, filters.view)) return false;
    if (filters.todo && (row.hold || sentToday(row.whatsappAt) || sentToday(row.emailAt))) return false;
    if (!q) return true;
    return [row.name, row.mobile, row.userCode, row.email].some((text) => text.toLowerCase().includes(q));
  });
}

/** The people an "email all" click reaches: reminders allowed, an address on file, and no email yet today. */
export function emailableDues(rows: DueRow[]) {
  return rows.filter((row) => !row.hold && row.email && !sentToday(row.emailAt));
}

/** The people a "WhatsApp all" click reaches: reminders allowed, a valid mobile, and no WhatsApp yet today. */
export function whatsAppableDues(rows: DueRow[]) {
  return rows.filter((row) => row.whatsappLink && !sentToday(row.whatsappAt));
}

/** Keeps the reminder in the subscriber's history and portal. A second WhatsApp tap on the same day adds nothing. */
export function recordDueReminder(row: DueRow, channel: "whatsapp" | "email") {
  if (
    channel === "whatsapp" &&
    one("SELECT id FROM reminders WHERE customer_id = ? AND channel = 'whatsapp' AND stage <> 'custom' AND wa_status <> 'failed' AND substr(created_at, 1, 10) = ?", row.id, todayISO())
  ) {
    return;
  }
  run(
    "INSERT INTO reminders (customer_id, title, body, created_at, channel) VALUES (?, ?, ?, ?, ?)",
    row.id,
    row.title,
    row.body,
    nowStamp(),
    channel,
  );
}

/** Keeps a reminder sent from the Reminders tab. A typed message can be about anything, so Payments due does not count it as asking for payment. */
export function recordReminder(customerId: number, message: { title: string; body: string }, channel: string, custom: boolean) {
  run(
    "INSERT INTO reminders (customer_id, title, body, created_at, channel, stage, cycle_date) VALUES (?, ?, ?, ?, ?, ?, ?)",
    customerId,
    message.title,
    message.body,
    nowStamp(),
    channel,
    custom ? "custom" : "",
    // A staged reminder is unique per cycle date. The exact time lets any number of typed messages through.
    custom ? `${new Date().toISOString()}-${Math.random().toString(36).slice(2, 8)}` : "",
  );
}
