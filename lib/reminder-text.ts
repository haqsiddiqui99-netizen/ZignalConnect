import { daysUntil, formatDate, formatInr } from "@/lib/format";

export type ReminderPreset = "upcoming" | "overdue";
export type ReminderText = { title: string; body: string };

/** "10 Sept 2026, 10 Oct 2026 and 10 Nov 2026", or the first and the last of a long list. */
export function dueDates(dates: string[]) {
  const named = dates.map((date) => formatDate(date));
  if (named.length > 6) return `every bill from ${named[0]} to ${named[named.length - 1]}`;
  return named.length < 2 ? (named[0] ?? "") : `${named.slice(0, -1).join(", ")} and ${named[named.length - 1]}`;
}

/** The ready-made reminders on a subscriber's Reminders tab. */
export function presetReminder(preset: ReminderPreset, bill: { plan: string; renewDate: string; balance: number; dates?: string[] }): ReminderText {
  const date = formatDate(bill.renewDate);
  const amount = formatInr(bill.balance);
  if (preset === "upcoming") {
    return { title: "Renewal coming up", body: `${bill.plan} renews on ${date}. Amount due is ${amount}.` };
  }
  if (bill.dates && bill.dates.length > 1) {
    return { title: "Payment overdue", body: `${bill.dates.length} bills for ${bill.plan} are unpaid: ${dueDates(bill.dates)}. Please pay ${amount} in total to keep it running.` };
  }
  return { title: "Payment overdue", body: `The renewal dated ${date} is still open. Please pay ${amount} to keep ${bill.plan} current.` };
}

/** Why a typed reminder cannot go out, or "" when it can. */
export function reminderProblem({ title, body }: ReminderText) {
  if (title.length < 3 || body.length < 3) return "A custom reminder needs a title and a message.";
  if (title.length > 80 || body.length > 400) return "Keep the title under 80 characters and the message under 400.";
  return "";
}

export function whatsAppText(name: string, body: string, isp: string) {
  return `Hello ${name},\n\n${body}\n\nThank you,\n${isp}`;
}

/** The number as WhatsApp wants it, 91 and ten digits. Empty when it is not an Indian mobile. */
export function whatsAppNumber(phone: string) {
  const local = phone.replace(/\D/g, "").replace(/^(?:0|91)(?=\d{10}$)/, "");
  return /^[6-9]\d{9}$/.test(local) ? `91${local}` : "";
}

/** A link that opens WhatsApp with the message typed in, for staff to send themselves. Empty when the number cannot be used. */
export function whatsAppLink(phone: string, text: string) {
  const number = whatsAppNumber(phone);
  return number ? `https://wa.me/${number}?text=${encodeURIComponent(text)}` : "";
}

/**
 * The payment reminder approved by Meta. An automatic message can only use approved wording, so this must match the
 * template in WhatsApp Manager word for word. docs/WHATSAPP.md has the steps. Change both together.
 */
export const WHATSAPP_REMINDER_BODY = `Hello {{1}}, this is a payment reminder from {{2}}.

Amount: {{3}}
Plan: {{4}}
Due date: {{5}}

Please pay to keep your internet connection running. If you have already paid, please ignore this message.`;

/** The five values for the approved reminder, in order. WhatsApp refuses a value with a line break or an empty one. */
export function whatsAppReminderValues(input: { name: string; isp: string; balance: number; plan: string; dueOn: string; bills?: number; overdue?: number }) {
  const days = daysUntil(input.dueOn);
  const date = formatDate(input.dueOn);
  const late = input.overdue ? ` (${input.overdue === 1 ? "1 bill is" : `${input.overdue} bills are`} overdue)` : "";
  const due = late ? `${date}${late}` : days < 0 ? `${date} (overdue)` : days === 0 ? `${date} (today)` : date;
  const amount = `${formatInr(input.balance)}${input.bills && input.bills > 1 ? ` for ${input.bills} unpaid bills` : ""}`;
  return [input.name, input.isp, amount, input.plan, due].map((value) => value.replace(/\s+/g, " ").trim().slice(0, 120) || "-");
}

/** What the subscriber reads, for the history. */
export function whatsAppReminderText(values: string[]) {
  return WHATSAPP_REMINDER_BODY.replace(/\{\{(\d)\}\}/g, (_, place: string) => values[Number(place) - 1] ?? "");
}
