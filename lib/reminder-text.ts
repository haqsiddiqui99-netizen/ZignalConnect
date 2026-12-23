import { daysUntil, formatDate, formatInr } from "@/lib/format";

export type ReminderPreset = "upcoming" | "overdue";
export type ReminderText = { title: string; body: string };

/** The ready-made reminders on a subscriber's Reminders tab. */
export function presetReminder(preset: ReminderPreset, bill: { plan: string; renewDate: string; balance: number }): ReminderText {
  const date = formatDate(bill.renewDate);
  const amount = formatInr(bill.balance);
  if (preset === "upcoming") {
    return { title: "Renewal coming up", body: `${bill.plan} renews on ${date}. Amount due is ${amount}.` };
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
export function whatsAppReminderValues(input: { name: string; isp: string; balance: number; plan: string; dueOn: string }) {
  const days = daysUntil(input.dueOn);
  const date = formatDate(input.dueOn);
  const due = days < 0 ? `${date} (overdue)` : days === 0 ? `${date} (today)` : date;
  return [input.name, input.isp, formatInr(input.balance), input.plan, due].map((value) => value.replace(/\s+/g, " ").trim().slice(0, 120) || "-");
}

/** What the subscriber reads, for the history. */
export function whatsAppReminderText(values: string[]) {
  return WHATSAPP_REMINDER_BODY.replace(/\{\{(\d)\}\}/g, (_, place: string) => values[Number(place) - 1] ?? "");
}
