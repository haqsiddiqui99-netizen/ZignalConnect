import { OPEN_PART_PAYMENT } from "@/lib/balance";
import { invoiceFor } from "@/lib/charges";
import { many, one, run } from "@/lib/db";
import { addDays, daysUntil, formatDate, formatInr, isDate, nowStamp, todayISO } from "@/lib/format";
import {
  subscriberSelect,
  type CustomerCharge,
  type CustomerDiscount,
  type CustomerExtraPlan,
  type Subscriber,
} from "@/lib/queries";
import { whatsAppLink, whatsAppText } from "@/lib/reminder-text";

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
export type DueHold = "" | "off" | "claim" | "covered";

export type DueRow = {
  id: number;
  name: string;
  email: string;
  mobile: string;
  userCode: string;
  planName: string;
  status: Subscriber["status"];
  dueOn: string;
  days: number;
  promised: boolean;
  bill: number;
  partPaid: number;
  balance: number;
  hold: DueHold;
  /** When WhatsApp last carried a reminder. Empty when the last one failed. */
  whatsappAt: string;
  /** How: "" is opened by staff to send themselves; otherwise the app sent it, and this is Meta's latest word. */
  whatsappStatus: string;
  whatsappError: string;
  emailAt: string;
  title: string;
  body: string;
  whatsappLink: string;
};

export function isDueView(value: string | undefined): value is DueView {
  return DUE_VIEWS.some((item) => item.value === value);
}

export function sentToday(stamp: string, today = todayISO()) {
  return stamp.slice(0, 10) === today;
}

function dueMessage(input: { name: string; isp: string; plan: string; dueOn: string; days: number; balance: number; partPaid: number; down: boolean }) {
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
  const body = `${ask} If you have already paid, please ignore this message.`;
  return { title, body, whatsapp: whatsAppText(input.name, body, input.isp) };
}

function byCustomer<T extends { customer_id: number }>(rows: T[]) {
  const map = new Map<number, T[]>();
  for (const row of rows) {
    const list = map.get(row.customer_id);
    if (list) list.push(row);
    else map.set(row.customer_id, [row]);
  }
  return map;
}

/**
 * Every subscriber with a bill that is overdue or due within a week, oldest first.
 * Paused and written-off lines are left out, as they are for the automatic emails.
 * A live promise moves the due date to the promised day.
 */
export function listDues(providerId: number, ispName: string, onlyId = 0): DueRow[] {
  const today = todayISO();
  const inScope = `u.provider_id = ? AND c.renew_date <= ? AND c.status NOT IN ('suspended', 'write_off')${onlyId ? " AND c.id = ?" : ""}`;
  const params: (string | number)[] = [providerId, addDays(today, DUE_AHEAD_DAYS), ...(onlyId ? [onlyId] : [])];
  const people = many<Subscriber>(`${subscriberSelect} WHERE ${inScope}`, ...params);
  if (people.length === 0) return [];

  // One query per table for the whole list. A query per subscriber is slow on a big desk.
  const scope = `IN (SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE ${inScope})`;
  const charges = byCustomer(many<CustomerCharge>(`SELECT * FROM customer_charges WHERE customer_id ${scope} ORDER BY id`, ...params));
  const discounts = byCustomer(many<CustomerDiscount>(`SELECT * FROM customer_discounts WHERE customer_id ${scope} ORDER BY id`, ...params));
  const extraPlans = byCustomer(
    many<CustomerExtraPlan>(
      `SELECT e.id, e.customer_id, e.plan_id, e.label, CASE WHEN e.label <> '' THEN e.label ELSE p.name END AS plan_name, p.price, e.bill_cycle, e.amount, e.tax_included, e.tax_percent, e.activated_on, e.renews_on
       FROM customer_extra_plans e JOIN plans p ON p.id = e.plan_id
       WHERE e.customer_id ${scope} ORDER BY e.id`,
      ...params,
    ),
  );
  const parts = new Map(
    many<{ id: number; n: number }>(
      `SELECT pay.customer_id AS id, SUM(pay.amount) AS n
       FROM payments pay
       WHERE ${OPEN_PART_PAYMENT} AND pay.customer_id ${scope}
       GROUP BY pay.customer_id`,
      ...params,
    ).map((row) => [row.id, row.n]),
  );
  const claims = new Set(
    many<{ id: number }>("SELECT customer_id AS id FROM upi_claims WHERE provider_id = ? AND status = 'pending'", providerId).map((row) => row.id),
  );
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
    const bill = invoiceFor(person, charges.get(person.id) ?? [], {
      discounts: discounts.get(person.id),
      extraPlans: extraPlans.get(person.id),
    }).due;
    if (bill <= 0) continue;
    const promised = isDate(person.promise_on) && person.promise_on >= today;
    const dueOn = promised ? person.promise_on : person.renew_date;
    const days = daysUntil(dueOn);
    if (days > DUE_AHEAD_DAYS) continue;
    const partPaid = parts.get(person.id) ?? 0;
    const balance = Math.max(0, bill - partPaid);
    const hold: DueHold = claims.has(person.id) ? "claim" : balance === 0 ? "covered" : person.reminders ? "" : "off";
    const message = dueMessage({
      name: person.name,
      isp: ispName,
      plan: person.plan_name,
      dueOn,
      days,
      balance,
      partPaid,
      down: person.status === "disconnected",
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
      dueOn,
      days,
      promised,
      bill,
      partPaid,
      balance,
      hold,
      whatsappAt: whatsapp && whatsapp.status !== "failed" ? whatsapp.at : "",
      whatsappStatus: whatsapp?.status ?? "",
      whatsappError: whatsapp?.error ?? "",
      emailAt: sent.get(`${person.id}:email`)?.at ?? "",
      title: message.title,
      body: message.body,
      whatsappLink: hold ? "" : whatsAppLink(person.mobile, message.whatsapp),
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
