import { one, run } from "@/lib/db";
import { open, seal } from "@/lib/secret-box";
import { matchRecovery, matchTotp, newTotpSecret } from "@/lib/totp";

/**
 * The second step of the Zignal admin's sign-in. It uses an authenticator app, because the admin's
 * sign-in address may not be a mailbox that can receive a code.
 */

type Row = { totp_secret: string; totp_pending: string; totp_step: number; totp_used: string };

function read(id: number) {
  return one<Row>("SELECT totp_secret, totp_pending, totp_step, totp_used FROM platform_admins WHERE id = ?", id);
}

export function operatorCodeOn(id: number) {
  return Boolean(read(id)?.totp_secret);
}

/** The secret being set up. It stays the same until it is confirmed, so reloading the page does not spoil a scanned code. */
export function pendingOperatorSecret(id: number) {
  const saved = open(read(id)?.totp_pending);
  if (saved) return saved;
  const secret = newTotpSecret();
  run("UPDATE platform_admins SET totp_pending = ? WHERE id = ?", seal(secret), id);
  return secret;
}

export function confirmOperatorSecret(id: number, code: string) {
  const row = read(id);
  if (!row || row.totp_secret) return false;
  const step = matchTotp(open(row.totp_pending), code);
  if (!step) return false;
  run("UPDATE platform_admins SET totp_secret = totp_pending, totp_pending = '', totp_step = ?, totp_used = '' WHERE id = ? AND totp_secret = ''", step, id);
  return true;
}

/** Checks an app code or a recovery code. Each one works once. */
export function checkOperatorCode(id: number, code: string) {
  const row = read(id);
  const secret = open(row?.totp_secret);
  if (!row || !secret) return false;
  const step = matchTotp(secret, code, row.totp_step);
  if (step) {
    return Number(run("UPDATE platform_admins SET totp_step = ? WHERE id = ? AND totp_step < ?", step, id, step).changes) > 0;
  }
  const index = matchRecovery(secret, code);
  const used = row.totp_used.split(",").filter(Boolean);
  if (index < 0 || used.includes(String(index))) return false;
  run("UPDATE platform_admins SET totp_used = ? WHERE id = ?", [...used, index].join(","), id);
  return true;
}

export function clearOperatorCode(id: number) {
  run("UPDATE platform_admins SET totp_secret = '', totp_pending = '', totp_step = 0, totp_used = '' WHERE id = ?", id);
}
