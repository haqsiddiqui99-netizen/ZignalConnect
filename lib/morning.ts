import { reportError } from "@/lib/alerts";
import { runDailyBackup } from "@/lib/backup";
import { runMorningReminders } from "@/lib/renewals";
import { startStates } from "@/lib/pincode";
import { startWelcomes } from "@/lib/welcome";

const globalForJob = globalThis as { morningJob?: boolean };

const HOUR = 60 * 60 * 1000;

export function startMorningJob() {
  if (globalForJob.morningJob) return;
  globalForJob.morningJob = true;
  const tick = () => {
    void runDailyBackup().catch((error) =>
      reportError("database backup", error, {
        cooldownMinutes: 6 * 60,
        detail: "It is tried again every hour. Zignal settings shows the backups that were made and which are outside the server.",
      }),
    );
    startWelcomes();
    startStates();
    void runMorningReminders()
      .then(async (result) => {
        if (result.whatsapp.failed > 0) {
          await reportError("whatsapp reminders", new Error(`${result.whatsapp.failed} WhatsApp reminder(s) could not be sent`), {
            cooldownMinutes: 6 * 60,
            detail: `${result.whatsapp.sent} sent, ${result.whatsapp.failed} failed this run. ${result.whatsapp.detail}`,
          });
        }
        if (result.lines.failed > 0) {
          await reportError("disconnect on non-pay", new Error(`${result.lines.failed} line(s) could not be turned off`), {
            cooldownMinutes: 6 * 60,
            detail: `${result.lines.cut} turned off this run. The desk's router or RADIUS database did not accept the change. It is tried again every hour.`,
          });
        }
        // A failed reminder is tried again every hour, so one mail per six hours is enough to know about it.
        if (result.failed > 0) {
          return reportError("renewal reminders", new Error(`${result.failed} reminder email(s) could not be sent`), {
            cooldownMinutes: 6 * 60,
            detail: `${result.emailed} sent, ${result.failed} failed this run. Check the mail account and the Resend dashboard.`,
          });
        }
      })
      .catch((error) => reportError("renewal reminders job", error, { cooldownMinutes: 6 * 60 }));
  };
  tick();
  setInterval(tick, HOUR);
}
