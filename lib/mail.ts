import dns from "dns";
import fs from "fs";
import path from "path";
import nodemailer from "nodemailer";

export type PasswordVia = "email" | "whatsapp" | "sms";

const BANNER_PATH = path.join(process.cwd(), "public", "email-banner.png");

export function isPasswordVia(value: string): value is PasswordVia {
  return value === "email" || value === "whatsapp" || value === "sms";
}

export function siteOrigin() {
  return (process.env.APP_URL || "https://www.zignalconnect.com").replace(/\/$/, "");
}

function mailSetting(name: string) {
  const value = (process.env as Record<string, string | undefined>)[name];
  return typeof value === "string" ? value.trim() : "";
}

function smtpHost(value: string) {
  const host = value.toLowerCase();
  if (host === "smtp.google.com" || host === "aspmx.l.google.com" || host === "gmail.com") return "smtp.gmail.com";
  return value;
}

function smtpPassword(host: string, pass: string) {
  if (host.endsWith("gmail.com") || host.endsWith("google.com")) return pass.replace(/\s+/g, "");
  return pass;
}

function mailFailure(error: unknown) {
  const code = error && typeof error === "object" && "code" in error ? String((error as { code?: string }).code || "") : "";
  const responseCode =
    error && typeof error === "object" && "responseCode" in error ? Number((error as { responseCode?: number }).responseCode) : 0;
  console.error(`mail send failed: ${code || "error"} ${responseCode || ""}`.trim());
  if (code === "EAUTH" || responseCode === 534 || responseCode === 535) {
    return "The mail server refused the sign-in. For this Google mailbox, set the host to smtp.gmail.com and use an app password.";
  }
  if (code === "ETIMEDOUT" || code === "ECONNECTION" || code === "ESOCKET" || code === "EDNS" || code === "ENOTFOUND" || code === "ECONNREFUSED") {
    return "The mail server did not answer. On the Hobby plan, add RESEND_API_KEY on Railway. That sends over normal web traffic.";
  }
  if (responseCode === 550 || responseCode === 553) {
    return "The mail server refused the From address. Set it to the same address as the mail sign-in.";
  }
  return "The mail server refused the message.";
}

function webMailReady() {
  return Boolean(mailSetting("RESEND_API_KEY") && mailSetting("SMTP_FROM"));
}

export function mailConfigured() {
  return Boolean(mailSetting("SMTP_FROM") && (mailSetting("RESEND_API_KEY") || mailSetting("SMTP_HOST")));
}

function fromAddress(raw: string) {
  if (raw.includes("<")) return raw;
  return `Zignal Connect <${raw}>`;
}

export const MAIL_BUSY = "The mail service is busy, or the mail account reached its sending limit.";
export const MAIL_SILENT = "The mail service did not answer.";

function webFailure(status: number, message: string) {
  const lower = message.toLowerCase();
  console.error(`mail send failed: web ${status}`);
  if (status === 401 || status === 403) return "The mail key was refused. Check RESEND_API_KEY on Railway.";
  if (status === 422 || lower.includes("domain") || lower.includes("verify") || lower.includes("from")) {
    return "The From address is not verified yet. In Resend, verify zignalconnect.com, then try again.";
  }
  if (status === 429) return MAIL_BUSY;
  return "The mail service refused the message.";
}

async function sendViaWeb(
  to: string,
  subject: string,
  text: string,
  html: string | undefined,
  from: string,
): Promise<{ ok: true } | { ok: false; reason: "failed"; detail: string }> {
  const banner = `${siteOrigin()}/email-banner.png?v=2`;
  const body: Record<string, unknown> = {
    from: fromAddress(from),
    to: [to],
    subject,
    text,
  };
  if (html) body.html = html.split("cid:zignal-banner").join(banner);
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${mailSetting("RESEND_API_KEY")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) return { ok: true };
    const payload = (await response.json().catch(() => null)) as { message?: string } | null;
    return { ok: false, reason: "failed", detail: webFailure(response.status, payload?.message || "") };
  } catch {
    console.error("mail send failed: web");
    return { ok: false, reason: "failed", detail: MAIL_SILENT };
  }
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function passwordResetMail(input: {
  ispName?: string;
  signoff: string;
  link: string;
  fromProvider?: boolean;
  /** Replaces the opening line, for example when a staff login is created. */
  intro?: string;
  /** How long the link works, as words. Defaults to 15 minutes. */
  valid?: string;
}) {
  const isp = input.ispName?.trim();
  const valid = input.valid || "15 minutes";
  const intro =
    input.intro ||
    (input.fromProvider ? "Your provider asked for a new sign-in password." : "A new sign-in password was requested for this email.");
  const text = [
    intro,
    "",
    ...(isp ? [isp, ""] : []),
    `Open this link to set a new password. It works once, for ${valid}.`,
    input.link,
    "",
    "If you did not ask for this, ignore this email.",
    "",
    "Best wishes,",
    input.signoff,
  ].join("\n");
  const ispLine = isp
    ? `<p style="margin:22px 0 0;color:#b85c2a;font-size:13px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;">${escapeHtml(isp)}</p>`
    : "";
  const html = `<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#f3efe7;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3efe7;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#fffdf8;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="background:#14261e;line-height:0;">
              <img src="cid:zignal-banner" alt="Zignal Connect" width="560" style="display:block;width:100%;max-width:560px;height:auto;border:0;" />
            </td>
          </tr>
          <tr>
            <td style="padding:8px 32px 32px;font-family:Georgia,Palatino,serif;color:#1c1916;">
              ${ispLine}
              <p style="margin:22px 0 0;font-size:18px;line-height:1.5;">${escapeHtml(intro)}</p>
              <p style="margin:14px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.5;color:#6f675e;">Open the button to set a new password. The link works once, for ${escapeHtml(valid)}.</p>
              <p style="margin:22px 0 0;">
                <a href="${escapeHtml(input.link)}" style="display:inline-block;background:#14261e;color:#f6f1e8;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;text-decoration:none;padding:12px 22px;border-radius:999px;">Set a new password</a>
              </p>
              <p style="margin:18px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:13px;line-height:1.5;color:#6f675e;">If the button does not open, copy this link into your browser:<br />${escapeHtml(input.link)}</p>
              <p style="margin:18px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:13px;line-height:1.5;color:#6f675e;">If you did not ask for this, ignore this email.</p>
              <p style="margin:28px 0 0;font-size:16px;line-height:1.4;">Best wishes,<br />${escapeHtml(input.signoff)}</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
  return { subject: "Set a new Zignal Connect password", text, html };
}

function letter(input: { ispName?: string; signoff: string; subject: string; text: string; blocks: string }) {
  const isp = input.ispName?.trim();
  const ispLine = isp
    ? `<p style="margin:22px 0 0;color:#b85c2a;font-size:13px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;">${escapeHtml(isp)}</p>`
    : "";
  const html = `<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#f3efe7;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3efe7;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#fffdf8;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="background:#14261e;line-height:0;">
              <img src="cid:zignal-banner" alt="Zignal Connect" width="560" style="display:block;width:100%;max-width:560px;height:auto;border:0;" />
            </td>
          </tr>
          <tr>
            <td style="padding:8px 32px 32px;font-family:Georgia,Palatino,serif;color:#1c1916;">
              ${ispLine}
              ${input.blocks}
              <p style="margin:28px 0 0;font-size:16px;line-height:1.4;">Best wishes,<br />${escapeHtml(input.signoff)}</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
  return { subject: input.subject, text: input.text, html };
}

export function welcomeMail(input: { ispName: string; email: string; password: string }) {
  const origin = siteOrigin();
  const text = [
    `Welcome to ${input.ispName}.`,
    "",
    "Your subscriber portal is ready. Sign in with these details:",
    `Email: ${input.email}`,
    `Password: ${input.password}`,
    origin,
    "",
    "Best wishes,",
    input.ispName,
  ].join("\n");
  const blocks = `
    <p style="margin:22px 0 0;font-size:18px;line-height:1.5;">Welcome to ${escapeHtml(input.ispName)}.</p>
    <p style="margin:14px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.5;color:#6f675e;">Your subscriber portal is ready. Sign in with these details:</p>
    <p style="margin:14px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.6;">Email<br /><strong>${escapeHtml(input.email)}</strong></p>
    <p style="margin:10px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.6;">Password<br /><strong>${escapeHtml(input.password)}</strong></p>
    <p style="margin:22px 0 0;">
      <a href="${escapeHtml(origin)}" style="display:inline-block;background:#14261e;color:#f6f1e8;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;text-decoration:none;padding:12px 22px;border-radius:999px;">Sign in</a>
    </p>`;
  return letter({ ispName: input.ispName, signoff: input.ispName, subject: `Welcome to ${input.ispName}`, text, blocks });
}

export function deskWelcomeMail(input: {
  ispName: string;
  ownerName: string;
  email: string;
  plan: string;
  trialEnds: string;
  fee: string;
}) {
  const origin = siteOrigin();
  const text = [
    `Welcome to Zignal Connect, ${input.ownerName}.`,
    "",
    `Your desk for ${input.ispName} is open.`,
    `Plan: ${input.plan}`,
    `The trial runs until ${input.trialEnds}. The first desk fee of ${input.fee} is booked for that day. No card is charged during the trial.`,
    "",
    "Next step: add or import your internet plans before you import subscribers.",
    "",
    "Sign in with:",
    `Email: ${input.email}`,
    "Password: the one you chose when you opened the desk.",
    origin,
    "",
    "Best wishes,",
    "Zignal Connect",
  ].join("\n");
  const blocks = `
    <p style="margin:22px 0 0;font-size:18px;line-height:1.5;">Welcome to Zignal Connect, ${escapeHtml(input.ownerName)}.</p>
    <p style="margin:14px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.5;color:#6f675e;">Your desk for ${escapeHtml(input.ispName)} is open.</p>
    <p style="margin:14px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.6;">Plan<br /><strong>${escapeHtml(input.plan)}</strong></p>
    <p style="margin:10px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.6;">Trial until<br /><strong>${escapeHtml(input.trialEnds)}</strong></p>
    <p style="margin:10px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.6;">First desk fee<br /><strong>${escapeHtml(input.fee)}</strong></p>
    <p style="margin:14px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.5;color:#6f675e;">That fee is booked for the end of the trial. No card is charged during the trial.</p>
    <p style="margin:14px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.5;color:#6f675e;">Add or import your internet plans before you import subscribers.</p>
    <p style="margin:14px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.6;">Email<br /><strong>${escapeHtml(input.email)}</strong></p>
    <p style="margin:10px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.5;color:#6f675e;">Use the password you chose when you opened the desk.</p>
    <p style="margin:22px 0 0;">
      <a href="${escapeHtml(origin)}" style="display:inline-block;background:#14261e;color:#f6f1e8;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;text-decoration:none;padding:12px 22px;border-radius:999px;">Sign in</a>
    </p>`;
  return letter({ ispName: input.ispName, signoff: "Zignal Connect", subject: "Welcome to Zignal Connect", text, blocks });
}

export function confirmEmailMail(input: { ispName: string; ownerName: string; link: string }) {
  const text = [
    `Hello ${input.ownerName},`,
    "",
    `Confirm this email to open the Zignal Connect desk for ${input.ispName}.`,
    input.link,
    "",
    "The link works for 24 hours. If you did not ask for a desk, ignore this email and nothing will be opened.",
    "",
    "Best wishes,",
    "Zignal Connect",
  ].join("\n");
  const blocks = `
    <p style="margin:22px 0 0;font-size:18px;line-height:1.5;">Hello ${escapeHtml(input.ownerName)}, confirm this email to open your desk.</p>
    <p style="margin:14px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.5;color:#6f675e;">The desk for ${escapeHtml(input.ispName)} opens as soon as you confirm. The link works for 24 hours.</p>
    <p style="margin:22px 0 0;">
      <a href="${escapeHtml(input.link)}" style="display:inline-block;background:#14261e;color:#f6f1e8;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;text-decoration:none;padding:12px 22px;border-radius:999px;">Confirm my email</a>
    </p>
    <p style="margin:18px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:13px;line-height:1.5;color:#6f675e;">If the button does not open, copy this link into your browser:<br />${escapeHtml(input.link)}</p>
    <p style="margin:18px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:13px;line-height:1.5;color:#6f675e;">If you did not ask for a desk, ignore this email and nothing will be opened.</p>`;
  return letter({ signoff: "Zignal Connect", subject: "Confirm your email to open your desk", text, blocks });
}

export function loginCodeMail(code: string) {
  const text = [
    "Your Zignal Connect sign-in code is:",
    code,
    "",
    "It works for 10 minutes. If you did not try to sign in, ignore this email.",
    "",
    "Best wishes,",
    "Zignal Connect",
  ].join("\n");
  const blocks = `
    <p style="margin:22px 0 0;font-size:18px;line-height:1.5;">Use this code to finish signing in.</p>
    <p style="margin:18px 0 0;font-family:Georgia,Palatino,serif;font-size:32px;letter-spacing:0.28em;">${escapeHtml(code)}</p>
    <p style="margin:14px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.5;color:#6f675e;">It works for 10 minutes. If you did not try to sign in, ignore this email.</p>`;
  return letter({ signoff: "Zignal Connect", subject: "Your Zignal Connect sign-in code", text, blocks });
}

export function renewalMail(input: { ispName: string; signoff: string; title: string; body: string }) {
  const text = [input.title, "", input.body, "", "Best wishes,", input.signoff].join("\n");
  const blocks = `
    <p style="margin:22px 0 0;font-size:18px;line-height:1.5;">${escapeHtml(input.title)}</p>
    <p style="margin:14px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.5;color:#6f675e;">${escapeHtml(input.body)}</p>`;
  return letter({ ispName: input.ispName, signoff: input.signoff, subject: input.title, text, blocks });
}

export function offerMail(input: {
  ispName: string;
  name: string;
  title: string;
  body: string;
  planLine: string;
  validUntil: string;
  unsubscribeLink: string;
}) {
  const origin = siteOrigin();
  const text = [
    `Hello ${input.name},`,
    "",
    input.title,
    "",
    input.body,
    ...(input.planLine ? ["", input.planLine] : []),
    ...(input.validUntil ? ["", `Offer valid until ${input.validUntil}.`] : []),
    "",
    `Sign in to your portal and tap "I'm interested", and ${input.ispName} will get in touch:`,
    origin,
    "",
    "Best wishes,",
    input.ispName,
    "",
    `To stop offer emails from ${input.ispName}, open: ${input.unsubscribeLink}`,
    "Bills and payment reminders are not affected.",
  ].join("\n");
  const paragraphs = input.body
    .split(/\n+/)
    .filter((line) => line.trim())
    .map(
      (line) =>
        `<p style="margin:14px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.5;color:#6f675e;">${escapeHtml(line)}</p>`,
    )
    .join("");
  const blocks = `
    <p style="margin:22px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.5;">Hello ${escapeHtml(input.name)},</p>
    <p style="margin:14px 0 0;font-size:20px;line-height:1.4;">${escapeHtml(input.title)}</p>
    ${paragraphs}
    ${input.planLine ? `<p style="margin:14px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.6;"><strong>${escapeHtml(input.planLine)}</strong></p>` : ""}
    ${input.validUntil ? `<p style="margin:10px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:14px;line-height:1.5;color:#b85c2a;">Offer valid until ${escapeHtml(input.validUntil)}.</p>` : ""}
    <p style="margin:22px 0 0;">
      <a href="${escapeHtml(origin)}" style="display:inline-block;background:#14261e;color:#f6f1e8;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;text-decoration:none;padding:12px 22px;border-radius:999px;">I'm interested</a>
    </p>
    <p style="margin:14px 0 0;font-family:'Segoe UI',Arial,sans-serif;font-size:13px;line-height:1.5;color:#6f675e;">Sign in to your portal and tap "I'm interested", and ${escapeHtml(input.ispName)} will get in touch.</p>`;
  const mail = letter({ ispName: input.ispName, signoff: input.ispName, subject: `${input.title} | ${input.ispName}`, text, blocks });
  const footer = `<p style="margin:16px auto 0;max-width:560px;font-family:'Segoe UI',Arial,sans-serif;font-size:12px;line-height:1.5;color:#8a8278;text-align:center;">Bills and payment reminders are not affected. <a href="${escapeHtml(input.unsubscribeLink)}" style="color:#8a8278;">Stop offer emails from ${escapeHtml(input.ispName)}</a></p>`;
  return { ...mail, html: mail.html.replace("</td>\n    </tr>\n  </table>\n</body>", `${footer}</td>\n    </tr>\n  </table>\n</body>`) };
}

export type MailJob = { to: string; subject: string; text: string; html?: string };
export type MailResult = { ok: true } | { ok: false; reason: "unconfigured" | "failed"; detail: string };

const BATCH_SIZE = 50;
const SMTP_PARALLEL = 4;

function pause(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** One request to Resend's batch endpoint. Returns the HTTP status, or 0 when the service did not answer. */
async function postBatch(jobs: MailJob[], from: string) {
  const banner = `${siteOrigin()}/email-banner.png?v=2`;
  const body = jobs.map((job) => ({
    from: fromAddress(from),
    to: [job.to],
    subject: job.subject,
    text: job.text,
    ...(job.html ? { html: job.html.split("cid:zignal-banner").join(banner) } : {}),
  }));
  try {
    const response = await fetch("https://api.resend.com/emails/batch", {
      method: "POST",
      headers: { Authorization: `Bearer ${mailSetting("RESEND_API_KEY")}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    return response.status;
  } catch {
    return 0;
  }
}

/**
 * Sends many messages quickly. With Resend, up to 50 go in one request, so a big ISP's reminders take a few
 * seconds instead of a few minutes, and the rate limit is not hit. A batch that is refused as a whole is retried
 * when the cause is temporary, and otherwise sent one by one so a single bad address cannot hold back the rest.
 * Without Resend, up to 4 messages go at a time over SMTP. The result lines up with the jobs, one per job.
 */
export async function sendMailBatch(jobs: MailJob[]): Promise<MailResult[]> {
  if (jobs.length === 0) return [];
  if (!mailConfigured()) {
    return jobs.map(() => ({ ok: false as const, reason: "unconfigured" as const, detail: "Email is not connected yet." }));
  }
  const results: MailResult[] = new Array(jobs.length);

  if (webMailReady()) {
    const from = mailSetting("SMTP_FROM");
    for (let start = 0; start < jobs.length; start += BATCH_SIZE) {
      const chunk = jobs.slice(start, start + BATCH_SIZE);
      let status = await postBatch(chunk, from);
      for (let attempt = 1; attempt <= 2 && (status === 0 || status === 429 || status >= 500); attempt += 1) {
        await pause(1500 * attempt);
        status = await postBatch(chunk, from);
      }
      if (status >= 200 && status < 300) {
        chunk.forEach((_, index) => (results[start + index] = { ok: true }));
        continue;
      }
      console.error(`mail batch refused: web ${status}. Sending that group one by one.`);
      for (let index = 0; index < chunk.length; index += 1) {
        const job = chunk[index];
        results[start + index] = await sendMail(job.to, job.subject, job.text, job.html);
        // Resend allows about two requests a second on a new account.
        await pause(550);
      }
    }
    return results;
  }

  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const index = next;
      next += 1;
      const job = jobs[index];
      results[index] = await sendMail(job.to, job.subject, job.text, job.html);
    }
  };
  await Promise.all(Array.from({ length: Math.min(SMTP_PARALLEL, jobs.length) }, worker));
  return results;
}

export async function sendMail(
  to: string,
  subject: string,
  text: string,
  html?: string,
): Promise<{ ok: true } | { ok: false; reason: "unconfigured" | "failed"; detail: string }> {
  const from = mailSetting("SMTP_FROM");
  if (webMailReady()) return sendViaWeb(to, subject, text, html, from);
  const host = smtpHost(mailSetting("SMTP_HOST"));
  if (!host || !from) {
    return {
      ok: false,
      reason: "unconfigured",
      detail: "Email is not connected yet. Add RESEND_API_KEY on Railway to send over normal web traffic.",
    };
  }
  try {
    const port = Number(mailSetting("SMTP_PORT") || 587);
    const user = mailSetting("SMTP_USER");
    dns.setDefaultResultOrder("ipv4first");
    const transport = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      requireTLS: port === 587,
      auth: user ? { user, pass: smtpPassword(host, mailSetting("SMTP_PASS")) } : undefined,
      connectionTimeout: 12_000,
      greetingTimeout: 12_000,
      socketTimeout: 20_000,
    });
    await transport.sendMail({
      from,
      to,
      subject,
      text,
      html,
      attachments: html && fs.existsSync(BANNER_PATH) ? [{ filename: "banner.png", path: BANNER_PATH, cid: "zignal-banner" }] : [],
    });
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: "failed", detail: mailFailure(error) };
  }
}
