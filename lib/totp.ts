import crypto from "crypto";

/** Codes from an authenticator app (RFC 6238): 6 digits, a new one every 30 seconds. */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const STEP_MS = 30_000;
export const RECOVERY_CODES = 8;

export function newTotpSecret() {
  // 32 letters carry 160 bits, the size the standard asks for.
  return Array.from({ length: 32 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join("");
}

function bytesOf(secret: string) {
  const bits = [...secret].map((letter) => ALPHABET.indexOf(letter).toString(2).padStart(5, "0")).join("");
  return Buffer.from(bits.match(/.{8}/g)?.map((byte) => parseInt(byte, 2)) ?? []);
}

function codeAt(secret: string, step: number) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac("sha1", bytesOf(secret)).update(counter).digest();
  const at = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

function same(a: string, b: string) {
  return a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/** The time step the code belongs to, or 0 when it is wrong or was already used. A phone clock may be 30 seconds out. */
export function matchTotp(secret: string, code: string, lastStep = 0, at = Date.now()) {
  if (!secret || !/^\d{6}$/.test(code)) return 0;
  const now = Math.floor(at / STEP_MS);
  return [now, now - 1, now + 1].find((step) => step > lastStep && same(codeAt(secret, step), code)) ?? 0;
}

/** One-time codes for a lost phone. They come from the secret, so they never have to be stored. */
export function recoveryCodes(secret: string) {
  return Array.from({ length: RECOVERY_CODES }, (_, index) => {
    const text = crypto.createHmac("sha256", bytesOf(secret)).update(`recovery:${index}`).digest("hex").slice(0, 10);
    return `${text.slice(0, 5)}-${text.slice(5)}`;
  });
}

/** Which recovery code this is, or -1. */
export function matchRecovery(secret: string, code: string) {
  if (!secret) return -1;
  return recoveryCodes(secret).findIndex((item) => same(item.replace("-", ""), code.toLowerCase().replace(/[^a-z0-9]/g, "")));
}

export function totpLink(secret: string, account: string) {
  return `otpauth://totp/${encodeURIComponent(`Zignal Connect:${account}`)}?secret=${secret}&issuer=${encodeURIComponent("Zignal Connect")}`;
}
