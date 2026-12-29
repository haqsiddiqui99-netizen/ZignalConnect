import crypto from "crypto";
import { clearLoginChallenge, readLoginChallenge, setLoginChallenge } from "@/lib/auth";
import { one, run } from "@/lib/db";
import { checkOperatorCode } from "@/lib/operator-code";

/** Desk sign-in sends a 6-digit code after the password. */
export const LOGIN_CODE_ENABLED = true;

const MINUTES = 10;
const MAX_ATTEMPTS = 5;
/** How long the user must wait before "Send a new code" works again. */
export const LOGIN_CODE_RESEND_MS = 60_000;

type LoginKind = "desk" | "operator";

type LoginCodeRow = {
  id: number;
  user_id: number;
  account_kind: LoginKind;
  email: string;
  channel: string;
  phone: string;
  code_hash: string;
  expires_at: string;
  attempts: number;
  created_at: string;
};

function hashCode(code: string) {
  return crypto.createHash("sha256").update(code).digest("hex");
}

function codesMatch(stored: string, code: string) {
  const actual = Buffer.from(stored, "hex");
  const expected = Buffer.from(hashCode(code), "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

export function maskEmail(email: string) {
  const [name, domain] = email.split("@");
  if (!name || !domain) return "your email";
  return `${name.slice(0, 1)}•••@${domain}`;
}

export function maskPhone(phone: string) {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 4) return "your WhatsApp";
  return `${digits.slice(0, 2)}•••${digits.slice(-2)}`;
}

function freshCode() {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
}

function sweep() {
  run("DELETE FROM login_codes WHERE expires_at < ?", String(Date.now()));
}

export async function beginLoginCode(input: { userId: number; kind: LoginKind; email: string; channel: "email" | "whatsapp"; phone: string }) {
  sweep();
  const code = freshCode();
  const now = Date.now();
  run("DELETE FROM login_codes WHERE user_id = ? AND account_kind = ?", input.userId, input.kind);
  const inserted = run(
    "INSERT INTO login_codes (user_id, account_kind, email, channel, phone, code_hash, expires_at, attempts, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)",
    input.userId,
    input.kind,
    input.email,
    input.channel,
    input.phone,
    hashCode(code),
    String(now + MINUTES * 60 * 1000),
    String(now),
  );
  await setLoginChallenge(Number(inserted.lastInsertRowid));
  return code;
}

/** The Zignal admin's code comes from an authenticator app, so nothing is sent. The row counts the wrong tries. */
export async function beginAppCode(userId: number, email: string) {
  sweep();
  run("DELETE FROM login_codes WHERE user_id = ? AND account_kind = 'operator'", userId);
  const now = Date.now();
  const inserted = run(
    "INSERT INTO login_codes (user_id, account_kind, email, channel, phone, code_hash, expires_at, attempts, created_at) VALUES (?, 'operator', ?, 'app', '', '', ?, 0, ?)",
    userId,
    email,
    String(now + MINUTES * 60 * 1000),
    String(now),
  );
  await setLoginChallenge(Number(inserted.lastInsertRowid));
}

export async function dropLoginCode() {
  const id = await readLoginChallenge();
  if (id) run("DELETE FROM login_codes WHERE id = ?", id);
  await clearLoginChallenge();
}

async function currentRow() {
  const id = await readLoginChallenge();
  if (!id) return null;
  const row = one<LoginCodeRow>(
    "SELECT id, user_id, account_kind, email, channel, phone, code_hash, expires_at, attempts, created_at FROM login_codes WHERE id = ?",
    id,
  );
  if (!row || Number(row.expires_at) < Date.now() || row.attempts >= MAX_ATTEMPTS) {
    if (row) run("DELETE FROM login_codes WHERE id = ?", row.id);
    await clearLoginChallenge();
    return null;
  }
  return row;
}

export async function pendingLogin() {
  const row = await currentRow();
  if (!row) return null;
  const channel = row.channel === "whatsapp" || row.channel === "app" ? row.channel : "email";
  return {
    channel,
    where: channel === "whatsapp" ? maskPhone(row.phone) : maskEmail(row.email),
    sentAt: Number(row.created_at),
  };
}

export async function replaceLoginCode() {
  const row = await currentRow();
  if (!row || row.channel === "app") return { ok: false as const, reason: "expired" as const };
  const waitMs = LOGIN_CODE_RESEND_MS - (Date.now() - Number(row.created_at));
  if (waitMs > 0) {
    return { ok: false as const, reason: "soon" as const, waitSec: Math.max(1, Math.ceil(waitMs / 1000)) };
  }
  const code = freshCode();
  const now = Date.now();
  run(
    "UPDATE login_codes SET code_hash = ?, expires_at = ?, attempts = 0, created_at = ? WHERE id = ?",
    hashCode(code),
    String(now + MINUTES * 60 * 1000),
    String(now),
    row.id,
  );
  await setLoginChallenge(row.id);
  return { ok: true as const, code, email: row.email, channel: row.channel === "whatsapp" ? ("whatsapp" as const) : ("email" as const), phone: row.phone };
}

export async function checkLoginCode(code: string) {
  const row = await currentRow();
  if (!row) return { ok: false as const, reason: "expired" as const };
  if (!(row.channel === "app" ? checkOperatorCode(row.user_id, code) : codesMatch(row.code_hash, code))) {
    const attempts = row.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      run("DELETE FROM login_codes WHERE id = ?", row.id);
      await clearLoginChallenge();
      return { ok: false as const, reason: "expired" as const };
    }
    run("UPDATE login_codes SET attempts = ? WHERE id = ?", attempts, row.id);
    return { ok: false as const, reason: "mismatch" as const };
  }
  run("DELETE FROM login_codes WHERE user_id = ? AND account_kind = ?", row.user_id, row.account_kind);
  await clearLoginChallenge();
  return { ok: true as const, userId: row.user_id, kind: row.account_kind };
}
