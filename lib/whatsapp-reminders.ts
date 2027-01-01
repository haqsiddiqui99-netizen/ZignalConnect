import { one, run } from "@/lib/db";
import { listDues, type DueRow } from "@/lib/dues";
import { nowStamp, reminderHours, todayISO } from "@/lib/format";
import { whatsAppReminderText, whatsAppReminderValues } from "@/lib/reminder-text";
import { sendWhatsAppReminder, whatsAppFailure, whatsAppRemindersReady } from "@/lib/whatsapp";

/** Sent side by side, to finish a long list in reasonable time and stay far below Meta's limit. */
const PARALLEL = 5;

export type WhatsAppJob = { customerId: number; mobile: string; title: string; values: string[]; stage?: string; cycleDate?: string };
export type WhatsAppRun = { sent: number; skipped: number; failed: number; detail: string };

export function dueJob(row: DueRow, isp: string): WhatsAppJob {
  return {
    customerId: row.id,
    mobile: row.mobile,
    title: row.title,
    values: whatsAppReminderValues({ name: row.name, isp, balance: row.balance, plan: row.planName, dueOn: row.dueOn, bills: row.dates.length }),
  };
}

/**
 * Takes the subscriber's turn before the message goes, so two people, or a click and the daily run, cannot both send.
 * Returns 0 when one went today already.
 */
function claim(job: WhatsAppJob) {
  const already = one(
    `SELECT id FROM reminders WHERE customer_id = ? AND channel = 'whatsapp'
     AND ((wa_status NOT IN ('', 'failed') AND substr(created_at, 1, 10) = ?) OR (? <> '' AND stage = ? AND cycle_date = ?))`,
    job.customerId,
    todayISO(),
    job.stage ?? "",
    job.stage ?? "",
    job.cycleDate ?? "",
  );
  if (already) return 0;
  const added = run(
    "INSERT INTO reminders (customer_id, title, body, created_at, channel, stage, cycle_date, wa_status) VALUES (?, ?, ?, ?, 'whatsapp', ?, ?, 'sending')",
    job.customerId,
    job.title,
    whatsAppReminderText(job.values),
    nowStamp(),
    job.stage ?? "",
    job.cycleDate ?? "",
  );
  return Number(added.lastInsertRowid);
}

/** Sends the approved reminder to each person once. It stops early when the account itself has a problem. */
export async function sendWhatsAppReminders(jobs: WhatsAppJob[]): Promise<WhatsAppRun> {
  const result: WhatsAppRun = { sent: 0, skipped: 0, failed: 0, detail: "" };
  let next = 0;
  let stopped = false;
  const worker = async () => {
    while (!stopped && next < jobs.length) {
      const job = jobs[next];
      next += 1;
      const id = claim(job);
      if (!id) {
        result.skipped += 1;
        continue;
      }
      const answer = await sendWhatsAppReminder(job.mobile, job.values);
      if (answer.ok) {
        run("UPDATE reminders SET wa_id = ?, wa_status = 'sent' WHERE id = ?", answer.id, id);
        result.sent += 1;
        continue;
      }
      result.failed += 1;
      if (answer.stop) {
        // WhatsApp did not accept it, so nothing is kept and the person can be tried again.
        run("DELETE FROM reminders WHERE id = ?", id);
        result.detail = answer.detail;
        stopped = true;
      } else {
        run("UPDATE reminders SET wa_status = 'failed', wa_error = ? WHERE id = ?", answer.detail, id);
        result.detail ||= answer.detail;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, jobs.length) }, worker));
  // The people not reached because the run stopped early.
  if (stopped) result.failed = jobs.length - result.sent - result.skipped;
  return result;
}

/** The daily run for a desk that turned it on: 3 days before each due date, and on the day. */
export async function issueWhatsAppReminders(provider: { id: number; name: string; whatsapp_auto: number }, now = new Date()): Promise<WhatsAppRun> {
  if (!provider.whatsapp_auto || !whatsAppRemindersReady() || !reminderHours(now.getTime())) return { sent: 0, skipped: 0, failed: 0, detail: "" };
  const jobs = listDues(provider.id, provider.name)
    .filter((row) => row.whatsappLink)
    .flatMap((row) => {
      const { remind } = row;
      if (!remind) return [];
      const job = dueJob(row, provider.name);
      if (remind.upcoming > 0) {
        const overdue = row.dates.length;
        job.values = whatsAppReminderValues({ name: row.name, isp: provider.name, balance: remind.balance, plan: row.planName, dueOn: remind.dueOn, bills: remind.dates.length, overdue });
      }
      return [{ ...job, stage: `wa_${remind.stage}`, cycleDate: remind.dueOn }];
    });
  return sendWhatsAppReminders(jobs);
}

const ORDER = ["sending", "sent", "delivered", "read"];

type StatusEvent = {
  entry?: { changes?: { value?: { statuses?: { id?: string; status?: string; errors?: { code?: number }[] }[] } }[] }[];
};

/** Records what Meta reports after sending. Reports can come late or twice, so a status never moves backwards. */
export function applyWhatsAppStatuses(event: StatusEvent) {
  let changed = 0;
  for (const status of event.entry?.flatMap((entry) => entry.changes ?? []).flatMap((change) => change.value?.statuses ?? []) ?? []) {
    if (!status.id || !status.status) continue;
    const row = one<{ id: number; wa_status: string }>("SELECT id, wa_status FROM reminders WHERE wa_id = ?", status.id);
    if (!row) continue;
    if (status.status === "failed") {
      if (row.wa_status === "delivered" || row.wa_status === "read" || row.wa_status === "failed") continue;
      run("UPDATE reminders SET wa_status = 'failed', wa_error = ? WHERE id = ?", whatsAppFailure(Number(status.errors?.[0]?.code ?? 0) || 131000), row.id);
    } else if (ORDER.indexOf(status.status) > ORDER.indexOf(row.wa_status) && row.wa_status !== "failed") {
      run("UPDATE reminders SET wa_status = ? WHERE id = ?", status.status, row.id);
    } else continue;
    changed += 1;
  }
  return changed;
}
