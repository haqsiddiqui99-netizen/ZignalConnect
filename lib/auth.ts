import crypto from "crypto";
import fs from "fs";
import path from "path";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { one, run } from "@/lib/db";
import { isProductPlan, type ProductPlan } from "@/lib/entitlements";
import { nowClock } from "@/lib/format";
import { operatorCodeOn } from "@/lib/operator-code";
import { hashPassword, verifyPassword } from "@/lib/password";
import { welcomeNotNeeded } from "@/lib/welcome";

export type DeskSession = {
  kind: "desk";
  uid: number;
  role: "admin" | "customer";
  name: string;
  email: string;
  providerId: number;
  isOwner: boolean;
  productPlan: ProductPlan;
  brandName: string;
  logoLetter: string;
  supportPhone: string;
  theme: "light" | "dark";
};

export type OperatorSession = {
  kind: "operator";
  uid: number;
  role: "operator";
  name: string;
  email: string;
  theme: "light" | "dark";
};

export type Session = DeskSession | OperatorSession;

export function homePath(session: Session) {
  if (session.kind === "operator") return "/zignal";
  return session.role === "admin" ? "/provider" : "/subscriber";
}

type UserRow = {
  id: number;
  email: string;
  password_hash: string;
  role: "admin" | "customer";
  name: string;
  provider_id: number | null;
  is_owner: number;
  brand_name: string | null;
  product_plan: string | null;
  logo_letter: string | null;
  support_phone: string | null;
  theme: string | null;
};

function secret() {
  const file = path.join(process.cwd(), "data", "session.secret");
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, crypto.randomBytes(32).toString("hex"));
  }
  return fs.readFileSync(file, "utf8");
}

function sign(body: string) {
  return crypto.createHmac("sha256", secret()).update(body).digest("base64url");
}

/** A token for the one-click "stop offers" link, so the subscriber does not have to sign in. */
export function offerUnsubscribeToken(customerId: number) {
  return `${customerId}.${sign(`offers-off:${customerId}`).slice(0, 32)}`;
}

/** The subscriber the token belongs to, or 0 when it is not genuine. */
export function readOfferUnsubscribeToken(token: string) {
  const [idText, mac] = token.split(".");
  const id = Number(idText);
  if (!Number.isInteger(id) || id <= 0 || !mac) return 0;
  const expected = sign(`offers-off:${id}`).slice(0, 32);
  if (mac.length !== expected.length) return 0;
  return crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected)) ? id : 0;
}

/** Part of every session. It changes with the password, so a new password signs out every other device. */
function passwordMark(passwordHash: string) {
  return sign(`password:${passwordHash}`).slice(0, 22);
}

function storedHash(uid: number, kind: "desk" | "operator") {
  return one<{ password_hash: string }>(`SELECT password_hash FROM ${kind === "operator" ? "platform_admins" : "users"} WHERE id = ?`, uid)?.password_hash ?? "";
}

/** Saves a new password. Every session ends, and so do reset links and sign-in codes made for the old one. */
export function savePassword(uid: number, kind: "desk" | "operator", password: string) {
  if (kind === "operator") run("UPDATE platform_admins SET password_hash = ? WHERE id = ?", hashPassword(password), uid);
  else run("UPDATE users SET password_hash = ?, login_password = '' WHERE id = ?", hashPassword(password), uid);
  if (kind === "desk") welcomeNotNeeded(uid);
  run("DELETE FROM password_resets WHERE user_id = ? AND account_kind = ?", uid, kind);
  run("DELETE FROM login_codes WHERE user_id = ? AND account_kind = ?", uid, kind);
}

export async function setSession(uid: number, kind: "desk" | "operator" = "desk") {
  const mark = passwordMark(storedHash(uid, kind));
  const body = Buffer.from(JSON.stringify({ uid, kind, mark, exp: Date.now() + 1000 * 60 * 60 * 12 })).toString("base64url");
  const jar = await cookies();
  jar.set("lumen_session", `${body}.${sign(body)}`, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 12,
  });
  if (kind === "desk") run("UPDATE users SET last_login = ? WHERE id = ?", nowClock(), uid);
}

export async function clearSession() {
  const jar = await cookies();
  jar.delete("lumen_session");
}

const LOGIN_COOKIE = "lumen_login";
const LOGIN_MINUTES = 10;

export async function setLoginChallenge(id: number) {
  const body = Buffer.from(JSON.stringify({ id, exp: Date.now() + LOGIN_MINUTES * 60 * 1000 })).toString("base64url");
  const jar = await cookies();
  jar.set(LOGIN_COOKIE, `${body}.${sign(body)}`, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: LOGIN_MINUTES * 60,
  });
}

export async function readLoginChallenge() {
  const jar = await cookies();
  const raw = jar.get(LOGIN_COOKIE)?.value;
  if (!raw) return null;
  const [body, sig] = raw.split(".");
  if (!body || !sig) return null;
  const actual = Buffer.from(sig);
  const expected = Buffer.from(sign(body));
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString()) as { id?: number; exp?: number };
    if (!payload.id || !payload.exp || payload.exp < Date.now()) return null;
    return payload.id;
  } catch {
    return null;
  }
}

export async function clearLoginChallenge() {
  const jar = await cookies();
  jar.delete(LOGIN_COOKIE);
}

/** Who is signed in. A Zignal admin who has not set up the sign-in code yet does not count. */
export async function getSession(): Promise<Session | null> {
  const session = await readSession();
  return session?.kind === "operator" && !operatorCodeOn(session.uid) ? null : session;
}

/** Only for setting up the sign-in code. */
export async function getOperatorBeforeCode() {
  const session = await readSession();
  return session?.kind === "operator" ? session : null;
}

async function readSession(): Promise<Session | null> {
  const jar = await cookies();
  const raw = jar.get("lumen_session")?.value;
  if (!raw) return null;
  const [body, sig] = raw.split(".");
  if (!body || !sig) return null;
  const actual = Buffer.from(sig);
  const expected = Buffer.from(sign(body));
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;

  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString()) as {
      uid?: number;
      exp?: number;
      kind?: "desk" | "operator";
      mark?: string;
    };
    if (!payload.uid || !payload.exp || payload.exp < Date.now()) return null;
    if (payload.mark !== passwordMark(storedHash(payload.uid, payload.kind === "operator" ? "operator" : "desk"))) return null;
    if (payload.kind === "operator") {
      const operator = one<{ id: number; email: string; name: string; theme: string | null }>(
        "SELECT id, email, name, theme FROM platform_admins WHERE id = ?",
        payload.uid,
      );
      if (!operator) return null;
      return {
        kind: "operator",
        uid: operator.id,
        role: "operator",
        name: operator.name,
        email: operator.email,
        theme: operator.theme === "dark" ? "dark" : "light",
      } satisfies OperatorSession;
    }
    const user = one<UserRow>(
      `SELECT u.id, u.email, u.password_hash, u.role, u.name, u.provider_id, u.is_owner, u.theme,
              p.name AS brand_name, p.product_plan, p.logo_letter, p.support_phone
       FROM users u
       LEFT JOIN providers p ON p.id = u.provider_id
       WHERE u.id = ?`,
      payload.uid,
    );
    if (!user || !user.provider_id) return null;
    const productPlan = user.product_plan && isProductPlan(user.product_plan) ? user.product_plan : "pro";
    return {
      kind: "desk",
      uid: user.id,
      role: user.role,
      name: user.name,
      email: user.email,
      providerId: user.provider_id,
      isOwner: user.is_owner === 1,
      productPlan,
      brandName: user.brand_name || "Your ISP",
      logoLetter: user.logo_letter || "",
      supportPhone: user.support_phone || "",
      theme: user.theme === "dark" ? "dark" : "light",
    } satisfies DeskSession;
  } catch {
    return null;
  }
}

export async function requireRole(role: DeskSession["role"]) {
  const session = await getSession();
  if (!session) redirect("/");
  if (session.kind !== "desk" || session.role !== role) redirect(homePath(session));
  return session;
}

export async function requireOperator() {
  const session = await getSession();
  if (!session) redirect("/");
  if (session.kind !== "operator") redirect(homePath(session));
  return session;
}

const NO_ACCOUNT_HASH = `${"00".repeat(16)}:${"00".repeat(32)}`;

export function authenticate(email: string, password: string) {
  const normalized = email.trim().toLowerCase();
  const user = one<Pick<UserRow, "id" | "email" | "password_hash" | "role" | "name">>(
    "SELECT id, email, password_hash, role, name FROM users WHERE email = ?",
    normalized,
  );
  // An imported subscriber has no password until the welcome email goes out. Checking one anyway takes the same time.
  if (user && verifyPassword(password, user.password_hash || NO_ACCOUNT_HASH) && user.password_hash) return { ...user, kind: "desk" as const };
  const operator = one<{ id: number; email: string; password_hash: string; name: string }>(
    "SELECT id, email, password_hash, name FROM platform_admins WHERE email = ?",
    normalized,
  );
  if (!operator) {
    // Spend the same time as a real check, so response speed does not reveal which emails have an account.
    if (!user) verifyPassword(password, NO_ACCOUNT_HASH);
    return null;
  }
  if (!verifyPassword(password, operator.password_hash)) return null;
  return { id: operator.id, email: operator.email, role: "operator" as const, name: operator.name, kind: "operator" as const };
}
