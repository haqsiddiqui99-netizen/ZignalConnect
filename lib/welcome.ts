import { reportError } from "@/lib/alerts";
import { many, one, run } from "@/lib/db";
import { MAIL_BUSY, MAIL_SILENT, mailConfigured, sendMailBatch, welcomeMail } from "@/lib/mail";
import { hashPasswordLater, newSubscriberPassword } from "@/lib/password";

/**
 * Welcome emails that still have to reach a new subscriber. They go out in the background, in groups, and a refused one
 * is tried again. The password is made only when its email is about to go, so none is ever stored in readable form.
 */

const HOUR = 60 * 60 * 1000;
/** A little under an hour, so the next hourly run does not come just too early. */
const FIRST_WAIT = 55 * 60 * 1000;
const GROUP = 50;
/** After this the app stops by itself. An email about a connection from last week would only confuse people. */
const KEEP_TRYING = 3 * 24 * HOUR;

/** Somebody who signed in, chose their own password, or left does not need the email any more. */
const MISSING = `w.sent_at = 0 AND u.last_login = '' AND c.left_on = '' AND c.status <> 'write_off'`;
const FROM = `FROM welcome_mails w JOIN users u ON u.id = w.user_id JOIN customers c ON c.user_id = u.id`;

/** The full reason can be about Zignal's own mail account, which the ISP can do nothing about. It is in the server log. */
const forDesk = (detail: string) => ([MAIL_BUSY, MAIL_SILENT].includes(detail) ? detail : "The email was refused. Check that the address is right.");

/** Call it inside the transaction that adds the subscriber. `problem` is for an email that was already refused once. */
export function queueWelcome(userId: number, providerId: number, batchId = 0, problem = "", now = Date.now()) {
  run(
    "INSERT OR REPLACE INTO welcome_mails (user_id, provider_id, batch_id, since, tries, next_at, problem) VALUES (?, ?, ?, ?, ?, ?, ?)",
    userId,
    providerId,
    batchId,
    now,
    problem ? 1 : 0,
    problem ? now + FIRST_WAIT : now,
    problem && forDesk(problem),
  );
}

/** "Send again", or a corrected address. Everybody who still has no email is tried at once. */
export function retryWelcomes(who: { providerId: number } | { userId: number }, now = Date.now()) {
  const [column, id] = "userId" in who ? ["user_id", who.userId] : ["provider_id", who.providerId];
  return Number(run(`UPDATE welcome_mails SET since = ?, tries = 0, next_at = ? WHERE ${column} = ? AND user_id IN (SELECT w.user_id ${FROM} WHERE ${MISSING})`, now, now, id).changes);
}

/** They chose a password, so a welcome email with another one must not go out any more. */
export function welcomeNotNeeded(userId: number) {
  run("UPDATE welcome_mails SET sent_at = ?, problem = '' WHERE user_id = ? AND sent_at = 0", Date.now(), userId);
}

type Waiting = { user_id: number; email: string; tries: number; isp: string };

async function sendDue(clock: () => number) {
  const total = { sent: 0, failed: 0 };
  while (mailConfigured()) {
    const now = clock();
    const due = many<Waiting>(
      `SELECT w.user_id, u.email, w.tries, p.name AS isp ${FROM} JOIN providers p ON p.id = w.provider_id
       WHERE ${MISSING} AND p.closed_at = '' AND w.next_at <= ? AND w.since > ? ORDER BY w.next_at, w.user_id LIMIT ${GROUP}`,
      now,
      now - KEEP_TRYING,
    );
    if (due.length === 0) break;
    const made = await Promise.all(
      due.map(async (row) => {
        const password = newSubscriberPassword();
        return { ...row, password, hash: await hashPasswordLater(password) };
      }),
    );
    // While the passwords were made, somebody may have chosen their own, or the desk may have corrected the address.
    const ready = made.filter(
      (row) =>
        run(
          `UPDATE users SET password_hash = ?, login_password = ''
           WHERE id = ? AND email = ? AND last_login = '' AND EXISTS (SELECT 1 FROM welcome_mails w WHERE w.user_id = users.id AND w.sent_at = 0)`,
          row.hash,
          row.user_id,
          row.email,
        ).changes > 0,
    );
    if (ready.length === 0) continue;
    const results = await sendMailBatch(
      ready.map((row) => {
        const mail = welcomeMail({ ispName: row.isp, email: row.email, password: row.password });
        return { to: row.email, subject: mail.subject, text: mail.text, html: mail.html };
      }),
    );
    let sent = 0;
    results.forEach((result, index) => {
      const { user_id, tries } = ready[index];
      if (result.ok) {
        run("UPDATE welcome_mails SET sent_at = ?, problem = '' WHERE user_id = ?", clock(), user_id);
        sent += 1;
      } else {
        run("UPDATE welcome_mails SET tries = ?, next_at = ?, problem = ? WHERE user_id = ?", tries + 1, clock() + Math.min(24, 2 ** tries) * FIRST_WAIT, forDesk(result.detail), user_id);
      }
    });
    total.sent += sent;
    total.failed += ready.length - sent;
    // Nothing got through, so the mail account has a problem or reached its limit. The next hourly run goes on.
    if (sent === 0) break;
  }
  return total;
}

const globalForWelcome = globalThis as { welcomeRun?: boolean };

/** One run at a time, so nobody gets two emails. A run that is busy also picks up what was added since it started. */
export async function sendWelcomes(clock = Date.now) {
  if (globalForWelcome.welcomeRun) return { sent: 0, failed: 0 };
  globalForWelcome.welcomeRun = true;
  try {
    return await sendDue(clock);
  } finally {
    globalForWelcome.welcomeRun = false;
  }
}

/** Starts a run without waiting for it. */
export function startWelcomes() {
  void sendWelcomes()
    .then(reportWelcomes)
    .catch((error) => reportError("welcome emails", error, { cooldownMinutes: 6 * 60 }));
}

export function reportWelcomes({ sent, failed }: { sent: number; failed: number }) {
  if (failed === 0) return;
  return reportError("welcome emails", new Error("Some welcome emails could not be sent"), {
    cooldownMinutes: 6 * 60,
    detail: `${sent} sent, ${failed} failed this run. They are tried again for 3 days, and the ISP sees who is missing one on its Import page.`,
  });
}

export type MissingWelcome = { customer_id: number; name: string; email: string; problem: string };

/** What the desk sees: how many are on their way, and who has a problem. `stopped` needs "Send again". */
export function welcomeReport(providerId: number, batchId = 0, now = Date.now()) {
  const rows = many<MissingWelcome & { since: number }>(
    `SELECT c.id AS customer_id, u.name, u.email, w.problem, w.since ${FROM} WHERE ${MISSING} AND w.provider_id = ? ORDER BY u.name`,
    providerId,
  );
  const sent = batchId ? (one<{ n: number }>("SELECT COUNT(*) AS n FROM welcome_mails WHERE provider_id = ? AND batch_id = ? AND sent_at > 0", providerId, batchId)?.n ?? 0) : 0;
  const stopped = (row: { since: number }) => row.since <= now - KEEP_TRYING;
  const missing = rows.filter((row) => row.problem || stopped(row));
  return {
    sent,
    onTheWay: rows.length - missing.length,
    missing: missing.map(({ customer_id, name, email, problem }) => ({ customer_id, name, email, problem })),
    stopped: rows.filter(stopped).length,
    connected: mailConfigured(),
  };
}
