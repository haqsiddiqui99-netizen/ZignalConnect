"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { authenticate, clearSession, getOperatorBeforeCode, getSession, offerUnsubscribeToken, requireOperator, requireRole, savePassword, setSession } from "@/lib/auth";
import { clearOperatorCode, confirmOperatorSecret, operatorCodeOn } from "@/lib/operator-code";
import { LOGIN_CODE_ENABLED, beginAppCode, beginLoginCode, checkLoginCode, dropLoginCode, replaceLoginCode } from "@/lib/login-code";
import { normalizeDate, parsePlanCsv, wholeUnits } from "@/lib/csv";
import crypto from "crypto";
import { execFile } from "node:child_process";
import { getDb, many, one, run } from "@/lib/db";
import {
  allows,
  BILL_TERMS,
  CATALOG,
  customerLimit,
  isBillTerm,
  isProductPlan,
  limitLabel,
  minimumPlan,
  planForBook,
  planFamily,
  planFitsBase,
  quotePremium,
  termQuote,
  type BillTerm,
  type ProductPlan,
} from "@/lib/entitlements";
import {
  addDays,
  formatDate,
  formatInr,
  isDate,
  makeRef,
  nowStamp,
  todayISO,
  connectionId,
} from "@/lib/format";
import { problemOnPage, type FormProblem } from "@/lib/form-problem";
import { confirmEmailMail, deskWelcomeMail, isPasswordVia, loginCodeMail, mailConfigured, offerMail, passwordResetMail, renewalMail, sendMail, sendMailBatch, siteOrigin, welcomeMail } from "@/lib/mail";
import { presetReminder, reminderProblem, whatsAppLink, whatsAppReminderValues } from "@/lib/reminder-text";
import { sendWhatsAppCode, whatsAppRemindersReady } from "@/lib/whatsapp";
import { dueJob, sendWhatsAppReminders } from "@/lib/whatsapp-reminders";
import { deskClosedMessage, latestQuitDate, settleDesk } from "@/lib/desk-close";
import { hashPassword, newSubscriberPassword, verifyPassword } from "@/lib/password";
import { passwordProblem } from "@/lib/password-rule";
import { addHit, clearHits, clientIp, HOUR, isBlocked, MINUTE } from "@/lib/rate-limit";
import { seal } from "@/lib/secret-box";
import { complaintCode, complaintIsFinished, isComplaintStatus, slaHoursFor } from "@/lib/complaints";
import { isLineStatus, type LineStatus } from "@/lib/line-status";
import { LINE_NAME, LINE_NAME_RULE, lineBox, readCert, testLogin, type LineBox } from "@/lib/line-link";
import {
  billCycleFromImport,
  cycleAmount,
  billDay,
  firstRenewal,
  isBillCycle,
  remindersFromImport,
  renewalAfterEdit,
  renewalAfterInstallation,
  type BillClock,
  type BillCycle,
} from "@/lib/bill-cycle";
import { cleanGstin, gstAdded, gstMode, isGstin, isIndianState } from "@/lib/tax";
import { collectSubscriberPayment, orderPayable, promoOff, type UpgradeOrder } from "@/lib/checkout";
import { readGatewayPayment, savedPaymentLine } from "@/lib/pay-instrument";
import { RENEW_DAYS, deskTerm, dropDoubleFee, lateDeskFee, markUpgradePaid, nextDeskFeeDate, openInvoiceOrder, payDeskInvoice, syncDeskOverflow } from "@/lib/desk-billing";
import { accountUpdate, saveAccountUpdate } from "@/lib/import-account";
import { MISS_LIMIT, hasBox, keepLineError, retryLines, setLine } from "@/lib/line-sync";
import { promiseAllowed, promiseWindow } from "@/lib/promise-pay";
import { asLeft, bringBack, giveUpFinalBill, leavingWindow, markLeft, undoLeft } from "@/lib/leaving";
import { noteAddedOff, noteLineStatus, renewalAfterPayment } from "@/lib/off-days";
import { changeLine, lineOwed, removeLine, type Settlement } from "@/lib/line-change";
import { correctPayment } from "@/lib/payment-fix";
import { planChange } from "@/lib/plan-change";
import { postDeskWelcome, postOnboardingMessage, sendDeskNote } from "@/lib/renewals";
import { readCatalogueWorkbook, type SheetRow } from "@/lib/catalogue-book";
import { billClock, blankChargeAmount, mainPlanAmount, parseChargeTax, readBillSettings, readBillTax, readCharges, readDiscounts, readPlanLines } from "@/lib/charges";
import { backUpNow } from "@/lib/backup";
import { applyPayment, cancelPayment, closeBill, keepPeriod, openBill, payWith } from "@/lib/balance";
import { doublePayment } from "@/lib/double-payment";
import { closeCovered, closeDue } from "@/lib/advance";
import { checkPromo } from "@/lib/promo";
import { queueWelcome, retryWelcomes, startWelcomes } from "@/lib/welcome";
import { owedBy } from "@/lib/owed";
import { claimCheck, settleClaim } from "@/lib/upi-claim";
import { billingSnapshot, recordBillingChanges, subscribersOnPlan, trackBilling } from "@/lib/billing-history";
import { emailableDues, filterDues, isDueView, listDues, recordDueReminder, recordReminder, whatsAppableDues } from "@/lib/dues";
import { readCustomerWorkbook } from "@/lib/customer-book";
import { readPaymentWorkbook } from "@/lib/payment-book";
import { importPaymentRows, recordHeld, referenceUsed, skipHeld } from "@/lib/payment-import";
import { accountCategoryFromImport, collectOptions, findPlanCoupon, getPlatformProfile, getProvider, getSubscriber, listCustomerCharges, listCustomerExtraPlans, getSubscriberByUserId, getUpiClaim, getUsage, isAccountCategory, lineNameOwner, maskAccount, listOpenDesks, offerAudience, offersSentToday, readAudience, suggestUserId, SUPPORT_PRIORITIES, SUPPORT_TOPICS, userIdTaken, codeTaken, nextFreeCatalogueCode } from "@/lib/queries";
import { isValidUserId, normalizeUserId, USER_ID_RULE } from "@/lib/user-id";
import { SUPPORT_STATUSES, supportIsFinished } from "@/lib/support";

// Wrong-password limits. A locked email or address waits out the window; a right password clears the email's count.
const LOGIN_WINDOW = 15 * MINUTE;
const LOGIN_TRIES_PER_EMAIL = 8;
const LOGIN_TRIES_PER_IP = 30;
const CODES_PER_WINDOW = 6;
const RESET_PER_EMAIL = 3;
const RESET_PER_IP = 10;
const SIGNUPS_PER_IP = 5;

function go(path: string, params?: Record<string, string>): never {
  if (!params) redirect(path);
  const [base, existing = ""] = path.split("?");
  const query = new URLSearchParams(existing);
  for (const [key, value] of Object.entries(params)) query.set(key, value);
  const text = query.toString();
  redirect(text ? `${base}?${text}` : base);
}

function readText(formData: FormData, key: string) {
  return String(formData.get(key) ?? "").trim();
}

function refresh() {
  revalidatePath("/provider");
  revalidatePath("/provider/subscriber");
  revalidatePath("/provider/plans");
  revalidatePath("/provider/revenue");
  revalidatePath("/provider/import");
  revalidatePath("/provider/payments");
  revalidatePath("/provider/dues");
  revalidatePath("/provider/upgrade");
  revalidatePath("/provider/team");
  revalidatePath("/provider/reports");
  revalidatePath("/provider/complaints");
  revalidatePath("/provider/support");
  revalidatePath("/provider/settings");
  revalidatePath("/zignal");
  revalidatePath("/zignal/mail");
  revalidatePath("/zignal/support");
  revalidatePath("/zignal/revenue");
  revalidatePath("/zignal/settings");
  revalidatePath("/subscriber");
  revalidatePath("/subscriber/pay");
  revalidatePath("/subscriber/receipts");
  revalidatePath("/subscriber/complaints");
}

export async function login(formData: FormData) {
  const email = readText(formData, "email").toLowerCase();
  const password = String(formData.get("password") ?? "");
  const ip = await clientIp();
  const emailKey = `login:e:${email}`;
  const ipKey = ip ? `login:i:${ip}` : "";
  if (isBlocked(emailKey, LOGIN_TRIES_PER_EMAIL, LOGIN_WINDOW) || (ipKey && isBlocked(ipKey, LOGIN_TRIES_PER_IP, LOGIN_WINDOW))) {
    go("/", { error: "Too many sign-in attempts. Wait 15 minutes, then try again." });
  }
  const user = authenticate(email, password);
  if (!user) {
    addHit(emailKey);
    if (ipKey) addHit(ipKey);
    go("/", { error: "Those credentials do not match an account." });
  }
  clearHits(emailKey);
  if (user.kind === "desk" && one<{ email_verified: number }>("SELECT email_verified FROM users WHERE id = ?", user.id)?.email_verified === 0) {
    go("/confirm", { error: "Confirm your email first. Open the link we sent you, or ask for a new one below." });
  }
  if (user.kind === "desk") {
    const closed = deskClosedMessage(user.id);
    if (closed) go("/", { error: closed });
  }
  if (user.kind === "operator") {
    if (!operatorCodeOn(user.id)) {
      // First sign-in: this session only opens the page that sets up the code.
      await setSession(user.id, "operator");
      redirect("/zignal/setup");
    }
    if (isBlocked(`code:${user.email}`, CODES_PER_WINDOW, LOGIN_WINDOW)) {
      go("/", { error: "Too many sign-in attempts. Wait 15 minutes, then try again." });
    }
    addHit(`code:${user.email}`);
    await beginAppCode(user.id, user.email);
    redirect("/?step=code");
  }
  if (user.role !== "admin" || !LOGIN_CODE_ENABLED) {
    await setSession(user.id, user.kind);
    redirect(user.role === "admin" ? "/provider?welcome=1" : "/subscriber");
  }
  const desk = one<{ otp_via: string; support_phone: string; mobile: string }>(
    `SELECT p.otp_via, p.support_phone, u.mobile
     FROM users u JOIN providers p ON p.id = u.provider_id WHERE u.id = ?`,
    user.id,
  );
  const channel = desk?.otp_via === "whatsapp" ? "whatsapp" : "email";
  const phone = (desk?.mobile || desk?.support_phone || "").replace(/\s+/g, "");
  if (channel === "whatsapp" && !/^[6-9]\d{9}$/.test(phone)) {
    go("/", { error: "This desk has no WhatsApp number for the sign-in code. Add a mobile in Settings, or choose email." });
  }
  if (channel === "email" && !mailConfigured()) {
    go("/", { error: "Sign-in email is not connected yet. Add the mail account, then try again." });
  }
  if (isBlocked(`code:${user.email}`, CODES_PER_WINDOW, LOGIN_WINDOW)) {
    go("/", { error: "Too many sign-in codes were sent. Wait 15 minutes, then try again." });
  }
  addHit(`code:${user.email}`);
  const code = await beginLoginCode({ userId: user.id, kind: "desk", email: user.email, channel, phone });
  const mail = loginCodeMail(code);
  const sent = channel === "whatsapp" ? await sendWhatsAppCode(phone, code) : await sendMail(user.email, mail.subject, mail.text, mail.html);
  if (!sent.ok) {
    await dropLoginCode();
    go("/", {
      error:
        sent.reason === "unconfigured"
          ? channel === "whatsapp"
            ? "WhatsApp is not connected yet, so the sign-in code was not sent."
            : "Sign-in email is not connected yet. Add the mail account, then try again."
          : "The sign-in code could not be sent. Try again in a little while.",
    });
  }
  redirect("/?step=code");
}

export async function confirmLogin(formData: FormData) {
  if (!LOGIN_CODE_ENABLED) redirect("/");
  const code = readText(formData, "code").replace(/\s+/g, "");
  // A Zignal admin may use a recovery code, such as "1a2b3-c4d5e", in its place.
  if (!/^\d{6}$/.test(code) && !/^[0-9a-f]{5}-?[0-9a-f]{5}$/i.test(code)) go("/?step=code", { error: "Enter the 6-digit sign-in code." });
  const result = await checkLoginCode(code);
  if (!result.ok) {
    const error =
      result.reason === "mismatch"
        ? "That code does not match. Try again."
        : "That sign-in code has expired. Sign in again.";
    go(result.reason === "mismatch" ? "/?step=code" : "/", { error });
  }
  if (result.kind === "desk") {
    const closed = deskClosedMessage(result.userId);
    if (closed) go("/", { error: closed });
  }
  await setSession(result.userId, result.kind);
  if (result.kind === "operator") redirect("/zignal");
  const person = one<{ role: string }>("SELECT role FROM users WHERE id = ?", result.userId);
  redirect(person?.role === "admin" ? "/provider?welcome=1" : "/subscriber");
}

export async function confirmOperatorCode(formData: FormData) {
  const session = await getOperatorBeforeCode();
  if (!session) redirect("/");
  if (operatorCodeOn(session.uid)) redirect("/zignal");
  const tries = `setup:${session.uid}`;
  if (isBlocked(tries, LOGIN_TRIES_PER_IP, LOGIN_WINDOW)) go("/zignal/setup", { error: "Too many tries. Wait 15 minutes, then try again." });
  if (!confirmOperatorSecret(session.uid, readText(formData, "code").replace(/\s+/g, ""))) {
    addHit(tries);
    go("/zignal/setup", { error: "That code does not match. Check that the phone's clock is set automatically, then enter the newest code." });
  }
  clearHits(tries);
  go("/zignal/settings", { notice: "Your sign-in code is on. From now on, signing in needs the password and a code from the app." });
}

export async function resetOperatorCode(formData: FormData) {
  const session = await requireOperator();
  const user = one<{ password_hash: string }>("SELECT password_hash FROM platform_admins WHERE id = ?", session.uid);
  if (!user || !verifyPassword(String(formData.get("current_password") ?? ""), user.password_hash)) {
    go("/zignal/settings", { error: "The current password does not match." });
  }
  clearOperatorCode(session.uid);
  redirect("/zignal/setup");
}

export async function resendLoginCode() {
  if (!LOGIN_CODE_ENABLED) redirect("/");
  const next = await replaceLoginCode();
  if (!next.ok) {
    go(next.reason === "soon" ? "/?step=code" : "/", {
      error:
        next.reason === "soon"
          ? `Code not received? You can send a new one in ${next.waitSec} second${next.waitSec === 1 ? "" : "s"}.`
          : "That sign-in code has expired. Sign in again.",
    });
  }
  if (isBlocked(`code:${next.email}`, CODES_PER_WINDOW, LOGIN_WINDOW)) {
    go("/", { error: "Too many sign-in codes were sent. Wait 15 minutes, then sign in again." });
  }
  addHit(`code:${next.email}`);
  const mail = loginCodeMail(next.code);
  const sent =
    next.channel === "whatsapp" ? await sendWhatsAppCode(next.phone, next.code) : await sendMail(next.email, mail.subject, mail.text, mail.html);
  if (!sent.ok) {
    go("/?step=code", {
      error:
        sent.reason === "unconfigured"
          ? next.channel === "whatsapp"
            ? "WhatsApp is not connected yet, so the sign-in code was not sent."
            : "Sign-in email is not connected yet. Add the mail account, then try again."
          : "The sign-in code could not be sent. Try again in a little while.",
    });
  }
  redirect("/?step=code&notice=sent");
}

export async function cancelLogin() {
  await dropLoginCode();
  redirect("/");
}

export async function logout() {
  await clearSession();
  redirect("/");
}

type SubscriberInput = {
  name: string;
  email: string;
  mobile: string;
  address: string;
  city: string;
  pincode: string;
  state: string;
  country: string;
  planId: number;
  planLabel: string;
  renewDate: string;
  installationDate: string;
  status: LineStatus;
  notes: string;
  area: string;
  billCycle: BillCycle;
  reminders: number;
  lineName: string;
  accountCategory: string;
  disconnectUnpaid: number;
  userCode: string;
};

function readSubscriberInput(
  formData: FormData,
  providerId: number,
  plan: ProductPlan,
  options?: { defaultStatus?: LineStatus },
): { ok: true; value: SubscriberInput } | { ok: false; error: string } {
  const name = readText(formData, "name");
  const email = readText(formData, "email").toLowerCase();
  const mobile = readText(formData, "mobile").replace(/\s+/g, "");
  const address = readText(formData, "address");
  const city = readText(formData, "city");
  const pincode = readText(formData, "pincode").replace(/\s+/g, "");
  const state = readText(formData, "state");
  const country = readText(formData, "country");
  const planToken = String(formData.get("plan_id") ?? "");
  const planLabel = String(formData.get("plan_custom_name") ?? "").trim();
  const planId = planToken === "__custom__" ? 0 : Number(planToken);
  const renewDate = readText(formData, "renew_date");
  const installationDate = readText(formData, "installation_date");
  const status = readText(formData, "status") || options?.defaultStatus || "";
  const notes = readText(formData, "notes");
  const area = allows(plan, "areas") ? readText(formData, "area") : "";
  const billCycle = readText(formData, "bill_cycle");
  const reminders = readText(formData, "reminders") === "off" ? 0 : 1;
  const lineName = readText(formData, "line_name");
  const accountCategory = readText(formData, "account_category");
  const disconnectUnpaid = readText(formData, "disconnect_unpaid") === "yes" ? 1 : 0;
  const userCode = normalizeUserId(readText(formData, "user_code"));
  const customerId = Number(formData.get("customer_id")) || 0;

  if (name.length < 2) return { ok: false, error: "Enter the subscriber's name." };
  if (!userCode) return { ok: false, error: "Enter a user_id, such as amehta1." };
  if (!isValidUserId(userCode)) return { ok: false, error: `Use a valid user_id: ${USER_ID_RULE}` };
  if (userIdTaken(providerId, userCode, customerId)) {
    return { ok: false, error: `The user_id ${userCode} is already used. Try ${suggestUserId(providerId, userCode)}.` };
  }
  if (!/^\S+@\S+\.\S+$/.test(email)) return { ok: false, error: "Enter a valid email for the portal login." };
  if (!/^[6-9]\d{9}$/.test(mobile)) return { ok: false, error: "Enter a 10-digit mobile number." };
  if (address.length < 4) return { ok: false, error: "Enter the service address." };
  if (!/^\d{6}$/.test(pincode)) return { ok: false, error: "Enter a 6-digit PIN code." };
  if (city.length < 2) return { ok: false, error: "Enter the city." };
  if (state.length < 2 || state.length > 60) return { ok: false, error: "Enter the state." };
  if (country.length < 2 || country.length > 40) return { ok: false, error: "Enter the country." };
  if (planToken === "__custom__") {
    if (planLabel.length < 2 || planLabel.length > 40) return { ok: false, error: "Name the custom internet plan in a few words." };
  } else if (!Number.isInteger(planId) || planId <= 0) return { ok: false, error: "Choose a plan." };
  if (!isDate(renewDate) || !isDate(installationDate)) return { ok: false, error: "Enter both dates." };
  if (!isLineStatus(status)) return { ok: false, error: "Choose a line status." };
  if (!isBillCycle(billCycle)) return { ok: false, error: "Choose a bill cycle." };
  if (notes.length > 500) return { ok: false, error: "Keep notes under 500 characters." };
  if (area.length > 80) return { ok: false, error: "Keep the area name short." };
  if (lineName && !LINE_NAME.test(lineName)) return { ok: false, error: LINE_NAME_RULE };
  // Two that already share one from before can still save other changes.
  if (lineName && getSubscriber(customerId, providerId)?.line_name !== lineName) {
    const owner = lineNameOwner(providerId, lineName, customerId);
    if (owner) return { ok: false, error: `The PPPoE username ${lineName} is already on ${owner.name}. Each line needs its own.` };
  }
  if (!isAccountCategory(accountCategory)) return { ok: false, error: "Choose an account category." };
  if (planId && !one("SELECT id FROM plans WHERE id = ? AND provider_id = ?", planId, providerId)) {
    return { ok: false, error: "That plan is no longer on the catalogue." };
  }

  return {
    ok: true,
    value: {
      name,
      email,
      mobile,
      address,
      city,
      pincode,
      state,
      country,
      planId,
      planLabel,
      renewDate,
      installationDate,
      status,
      notes,
      area,
      billCycle,
      reminders,
      lineName,
      accountCategory,
      disconnectUnpaid,
      userCode,
    },
  };
}

/** Checks a user_id on the subscriber form before saving. */
export type FormAction = (formData: FormData) => Promise<FormProblem | void>;

/** Runs a save for a form that stays open. An error comes back as a problem instead of reloading the page. */
export async function keepEntries(action: FormAction, here: string, formData: FormData): Promise<FormProblem | null> {
  if (typeof action !== "function") throw new Error("Unknown form.");
  try {
    return (await action(formData)) ?? null;
  } catch (thrown) {
    const problem = problemOnPage(thrown, here);
    if (!problem) throw thrown;
    return problem;
  }
}

/** Why this email cannot be used for a subscriber, or "" when it is free. A login on another desk is never described. */
function emailProblem(email: string, providerId: number, exceptUserId = 0) {
  const owner = one<{ name: string; provider_id: number | null; customer_id: number | null }>(
    "SELECT u.name, u.provider_id, c.id AS customer_id FROM users u LEFT JOIN customers c ON c.user_id = u.id WHERE u.email = ? AND u.id != ?",
    email,
    exceptUserId,
  );
  if (!owner) return "";
  if (owner.provider_id === providerId && owner.customer_id) {
    return `This email is already used by ${owner.name} (${connectionId(owner.customer_id)}). Use a different email.`;
  }
  return "This email is already used for another login. Use a different email.";
}

export async function checkSubscriberEmail(email: string, customerId?: number) {
  const session = await requireRole("admin");
  const value = String(email ?? "").trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(value)) return { available: false, message: "Enter a valid email, such as name@example.com." };
  const current = customerId ? getSubscriber(Number(customerId), session.providerId) : undefined;
  const problem = emailProblem(value, session.providerId, current?.user_id);
  return { available: !problem, message: problem || "This email is available." };
}

export async function checkUserId(code: string, name: string, customerId?: number) {
  const session = await requireRole("admin");
  const value = normalizeUserId(String(code ?? ""));
  const suggestion = suggestUserId(session.providerId, value || String(name ?? ""));
  if (!value) return { ok: false, available: false, message: `Enter a user_id. Try ${suggestion}.`, suggestion };
  if (!isValidUserId(value)) return { ok: false, available: false, message: USER_ID_RULE, suggestion };
  if (userIdTaken(session.providerId, value, Number(customerId) || 0)) {
    return { ok: true, available: false, message: `${value} is already used. Try ${suggestion}.`, suggestion };
  }
  return { ok: true, available: true, message: `${value} is available.`, suggestion: value };
}

async function syncNetworkLine(providerId: number, person: { id: number; line_name: string }, up: boolean, options?: { quietIfIdle?: boolean }) {
  const line = await setLine(providerId, person, up);
  if (line) return line.state !== "ok" ? { ...line, detail: `${line.detail} The app tries again every hour.` } : line;
  if (!lineBox(getProvider(providerId))) {
    return options?.quietIfIdle
      ? { state: "idle" as const, detail: "" }
      : { state: "idle" as const, detail: "Connect the network box in Settings to change the line." };
  }
  return { state: "error" as const, detail: "Add the PPPoE username to change this line on the network." };
}

/** A line added with an old renewal date, or turned back on by the desk, is not cut again for that same bill. */
function leaveOverdueLineOn(customerId: number) {
  run("UPDATE customers SET cut_for = renew_date WHERE id = ? AND renew_date < ?", customerId, todayISO());
}

/** "Try now" on Overview, or on one subscriber. */
export async function tryLinesNow(formData: FormData) {
  const session = await requireRole("admin");
  const customerId = Number(formData.get("customer_id")) || 0;
  const { done, failed, detail } = await retryLines({ providerId: session.providerId, customerId });
  refresh();
  const lines = (count: number) => `${count} line${count === 1 ? "" : "s"}`;
  const back = customerId ? `/provider/subscriber/${customerId}` : "/provider";
  if (failed > 0) go(back, { error: `${done > 0 ? `${lines(done)} changed on the network. ` : ""}${lines(failed)} could not be changed. ${detail}` });
  go(back, { notice: done > 0 ? `${lines(done)} changed on the network.` : "Nothing is waiting for the network box." });
}

function insertCustomPlan(providerId: number, amount: number) {
  const name = `custom:${providerId}:${Date.now()}:${Math.floor(Math.random() * 1_000_000)}`;
  const row = run(
    "INSERT INTO plans (provider_id, name, speed_mbps, price, data_cap, description, listed) VALUES (?, ?, 0, ?, '', '', 0)",
    providerId,
    name,
    amount,
  );
  return Number(row.lastInsertRowid);
}

function readPinDirectory(pincode: string) {
  const url = `https://api.postalpincode.in/pincode/${pincode}`;
  const parse = (body: string) => JSON.parse(body) as {
    Status?: string;
    PostOffice?: { District?: string; State?: string; Country?: string; Name?: string }[] | null;
  }[];
  return fetch(url, { cache: "no-store", signal: AbortSignal.timeout(12000) })
    .then(async (response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return parse(await response.text());
    })
    .catch(
      () =>
        new Promise<ReturnType<typeof parse>>((resolve, reject) => {
          if (process.platform !== "win32") {
            reject(new Error("directory"));
            return;
          }
          execFile(
            "curl.exe",
            ["-fsS", "--max-time", "20", url],
            { windowsHide: true, maxBuffer: 2_000_000 },
            (error, stdout) => {
              if (error) reject(error);
              else {
                try {
                  resolve(parse(stdout));
                } catch (parseError) {
                  reject(parseError);
                }
              }
            },
          );
        }),
    );
}

async function findPincode(pin: string) {
  const pincode = pin.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(pincode)) return { ok: false as const, error: "Enter a 6-digit PIN code." };
  try {
    const payload = await readPinDirectory(pincode);
    const offices = payload?.[0]?.Status === "Success" ? payload[0].PostOffice ?? [] : [];
    const counts = new Map<string, { n: number; state: string; country: string }>();
    for (const office of offices) {
      const city = (office.District || office.Name || "").trim();
      const state = (office.State || "").trim();
      if (!city || !state) continue;
      const current = counts.get(city);
      counts.set(city, { n: (current?.n ?? 0) + 1, state: current?.state || state, country: current?.country || (office.Country || "").trim() || "India" });
    }
    const place = [...counts.entries()].sort((a, b) => b[1].n - a[1].n)[0];
    if (!place) return { ok: false as const, error: "No place was found for this PIN code. Enter the city, state, and country." };
    return { ok: true as const, city: place[0], state: place[1].state, country: place[1].country || "India" };
  } catch {
    return { ok: false as const, error: "The PIN code directory did not respond. Enter the city, state, and country." };
  }
}

export async function lookupPincode(pin: string) {
  await requireRole("admin");
  return findPincode(pin);
}

export async function lookupOpenDeskPincode(pin: string) {
  return findPincode(pin);
}

function trialBlock(usage: ReturnType<typeof getUsage>) {
  if (!usage.trial.ended) return "";
  return `The ${usage.catalog.label} trial ended on ${formatDate(usage.trial.ends)}. This desk stays on ${usage.catalog.label} (${limitLabel(usage.customerCap)} subscribers). Adding subscribers is paused. Existing lines can still be billed.`;
}

function capBlock(usage: ReturnType<typeof getUsage>) {
  if (usage.trial.active) return "";
  if (usage.customers < usage.overflowCap) return "";
  return `${usage.catalog.label} includes ${limitLabel(usage.customerCap)} subscribers, with a 10% overflow up to ${limitLabel(usage.overflowCap)}. Move to the next tier to add more.`;
}

export async function createSubscriber(formData: FormData): Promise<FormProblem> {
  const session = await requireRole("admin");
  const usage = getUsage(session.providerId);
  const paused = trialBlock(usage);
  if (paused) return { error: paused };
  const full = capBlock(usage);
  if (full) return { error: full };
  const parsed = readSubscriberInput(formData, session.providerId, session.productPlan, { defaultStatus: "active" });
  if (!parsed.ok) return { error: parsed.error };
  const charges = readCharges(formData);
  if (!charges.ok) return { error: charges.error };
  const billing = readBillSettings(formData);
  if (!billing.ok) return { error: billing.error };
  const discounts = readDiscounts(formData);
  if (!discounts.ok) return { error: discounts.error };
  const planLines = readPlanLines(formData);
  if (!planLines.ok) return { error: planLines.error };
  const input = {
    ...parsed.value,
    billCycle: planLines.cycle as BillCycle,
    renewDate: renewalAfterInstallation(parsed.value.installationDate, planLines.cycle),
  };
  const lineRenewal = (cycle: string) => (cycle ? firstRenewal(input.installationDate, cycle, { renews: input.renewDate, cycle: input.billCycle, day: billDay(input.renewDate, input.installationDate) }) : "");
  for (const plan of planLines.plans) {
    if (!plan.planId) continue;
    if (!one("SELECT id FROM plans WHERE id = ? AND provider_id = ?", plan.planId, session.providerId)) {
      return { error: "That plan is no longer on the catalogue." };
    }
  }
  for (const discount of discounts.discounts) {
    if (!discount.appliesTo.startsWith("plan:")) continue;
    const planId = Number(discount.appliesTo.slice(5));
    if (!one("SELECT id FROM plans WHERE id = ? AND provider_id = ?", planId, session.providerId)) {
      return { error: "That plan is no longer on the catalogue." };
    }
  }

  const emailTaken = emailProblem(input.email, session.providerId);
  if (emailTaken) return { error: emailTaken, field: "email" };

  const password = newSubscriberPassword();
  const db = getDb();
  let customerId = 0;
  let userId = 0;
  db.exec("BEGIN");
  try {
    const user = run(
      "INSERT INTO users (email, password_hash, role, name, created_at, provider_id, is_owner) VALUES (?, ?, 'customer', ?, ?, ?, 0)",
      input.email,
      hashPassword(password),
      input.name,
      nowStamp(),
      session.providerId,
    );
    userId = Number(user.lastInsertRowid);
    const customer = run(
      `INSERT INTO customers
        (user_id, mobile, address, city, pincode, state, country, status, plan_id, renew_date, installation_date, notes, area, bill_cycle, reminders,
         account_category, disconnect_unpaid,
         plan_frequency, plan_tax_included, plan_tax_percent, invoice_tax_included, invoice_tax_percent, plan_amount, plan_cycle, plan_label)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      Number(user.lastInsertRowid),
      input.mobile,
      input.address,
      input.city,
      input.pincode,
      input.state,
      input.country,
      input.status,
      input.planId || insertCustomPlan(session.providerId, planLines.amount),
      input.renewDate,
      input.installationDate,
      input.notes,
      input.area,
      input.billCycle,
      input.reminders,
      input.accountCategory,
      input.disconnectUnpaid,
      billing.planFrequency,
      billing.planTaxIncluded ? 1 : 0,
      billing.planTaxPercent,
      billing.invoiceTaxIncluded ? 1 : 0,
      billing.invoiceTaxPercent,
      planLines.amount,
      planLines.cycle,
      input.planLabel,
    );
    customerId = Number(customer.lastInsertRowid);
    run("UPDATE customers SET line_name = ?, user_code = ? WHERE id = ?", input.lineName, input.userCode, customerId);
    leaveOverdueLineOn(customerId);
    noteAddedOff(customerId);
    for (const charge of charges.charges) {
      run(
        "INSERT INTO customer_charges (customer_id, kind, label, frequency, bill_cycle, amount, tax_included, tax_percent, activated_on, renews_on) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        customerId,
        charge.kind,
        charge.label,
        charge.frequency,
        charge.billCycle,
        charge.amount,
        charge.taxIncluded ? 1 : 0,
        charge.taxPercent,
        input.installationDate,
        lineRenewal(charge.billCycle),
      );
    }
    for (const discount of discounts.discounts) {
      run(
        "INSERT INTO customer_discounts (customer_id, name, applies_to, mode, frequency, value) VALUES (?, ?, ?, ?, ?, ?)",
        customerId,
        discount.name,
        discount.appliesTo,
        discount.mode,
        discount.frequency,
        discount.value,
      );
    }
    for (const plan of planLines.plans) {
      run(
        "INSERT INTO customer_extra_plans (customer_id, plan_id, bill_cycle, amount, tax_included, tax_percent, label, activated_on, renews_on) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        customerId,
        plan.planId || insertCustomPlan(session.providerId, plan.amount),
        plan.billCycle,
        plan.amount,
        plan.taxIncluded ? 1 : 0,
        plan.taxPercent,
        plan.customName,
        input.installationDate,
        lineRenewal(plan.billCycle),
      );
    }
    postOnboardingMessage(customerId, session.providerId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  const welcome = welcomeMail({ ispName: session.brandName, email: input.email, password });
  const mailed = await sendMail(input.email, welcome.subject, welcome.text, welcome.html);
  if (!mailed.ok) queueWelcome(userId, session.providerId, 0, mailed.detail);
  const line = input.lineName ? await syncNetworkLine(session.providerId, { id: customerId, line_name: input.lineName }, input.status === "active") : { detail: "" };
  syncDeskOverflow(session.providerId);
  refresh();
  const notice = mailed.ok
    ? `Subscriber added. A welcome email with the sign-in details was sent to ${input.email}.`
    : `Subscriber added. The welcome email could not be sent to ${input.email}. The app tries again every few hours for 3 days. You can also use Send reset link.`;
  go(`/provider/subscriber/${customerId}`, { notice: line.detail ? `${notice} ${line.detail}` : notice });
}

export async function updateSubscriber(formData: FormData): Promise<FormProblem> {
  const session = await requireRole("admin");
  const id = Number(formData.get("customer_id"));
  const current = getSubscriber(id, session.providerId);
  if (!current) go("/provider/subscriber", { error: "That subscriber was not found." });
  const parsed = readSubscriberInput(formData, session.providerId, session.productPlan);
  if (!parsed.ok) return { error: parsed.error };
  if (current.left_on && (parsed.value.planId !== current.plan_id || parsed.value.installationDate !== current.installation_date || parsed.value.status !== current.status)) {
    return { error: "This subscriber has left, so the plan, the dates and the line status cannot be changed. Bring them back first." };
  }
  // Somebody written off does not count toward the desk's limit, so there has to be room to have them back.
  if (current.status === "write_off" && parsed.value.status !== "write_off" && !current.left_on) {
    const full = capBlock(getUsage(session.providerId));
    if (full) return { error: full };
  }
  // The cycle comes with the main plan's price, so it is changed with Change Plan, not here.
  const input = { ...parsed.value, billCycle: current.bill_cycle };

  const plan = one<{ name: string; price: number }>("SELECT name, price FROM plans WHERE id = ?", input.planId);
  const kept = input.planId === current.plan_id || !plan;
  const change = planChange(
    current,
    {
      planId: input.planId,
      name: kept ? current.plan_name : plan.name,
      amount: kept ? mainPlanAmount(current) : cycleAmount(plan.price, input.billCycle),
      cycle: input.billCycle,
      taxIncluded: current.plan_tax_included !== 0,
      taxPercent: current.plan_tax_percent,
      activated: input.installationDate,
    },
    todayISO(),
  );
  const emailTaken = emailProblem(input.email, session.providerId, current.user_id);
  if (emailTaken) return { error: emailTaken, field: "email" };

  const db = getDb();
  db.exec("BEGIN");
  try {
    run("UPDATE users SET name = ?, email = ? WHERE id = ?", input.name, input.email, current.user_id);
    trackBilling(id, session.name, () => {
      run(
        `UPDATE customers
         SET mobile = ?, address = ?, city = ?, pincode = ?, state = ?, country = ?, status = ?, plan_id = ?, renew_date = ?, installation_date = ?, notes = ?, area = ?, bill_cycle = ?, reminders = ?, account_category = ?, disconnect_unpaid = ?, plan_amount = ?, plan_label = ?, line_name = ?, user_code = ?
         WHERE id = ?`,
        input.mobile,
        input.address,
        input.city,
        input.pincode,
        input.state,
        input.country,
        input.status,
        input.planId,
        change.renews,
        input.installationDate,
        input.notes,
        allows(session.productPlan, "areas") ? input.area : current.area,
        input.billCycle,
        input.reminders,
        input.accountCategory,
        input.disconnectUnpaid,
        input.planId === current.plan_id ? current.plan_amount : 0,
        input.planId === current.plan_id ? current.plan_label : "",
        input.lineName,
        input.userCode,
        id,
      );
      keepPlanParts(id, change);
    });
    noteLineStatus(id);
    if (input.status === "active" && current.status !== "active") leaveOverdueLineOn(id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  // A wrong address is a common reason for a missing welcome email.
  if (input.email !== current.email && retryWelcomes({ userId: current.user_id }) > 0) startWelcomes();
  const changed = input.status !== current.status || input.lineName !== current.line_name;
  const line = changed ? await syncNetworkLine(session.providerId, { id, line_name: input.lineName }, input.status === "active") : { state: "idle" as const, detail: "" };
  const previous =
    changed && input.lineName !== current.line_name && current.line_name && line.state !== "idle"
      ? " The previous username was left as it was."
      : "";
  refresh();
  go(`/provider/subscriber/${id}`, {
    notice: line.detail ? `Subscriber details saved. ${line.detail}${previous}` : "Subscriber details saved.",
  });
}

async function mailResetLink(input: {
  userId: number;
  kind: "desk" | "operator";
  email: string;
  ispName?: string;
  signoff: string;
  fromProvider?: boolean;
  /** Opening line and how long the link works, for a new staff login. Defaults to a 15-minute reset. */
  intro?: string;
  minutes?: number;
}) {
  const token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const minutes = input.minutes ?? 15;
  run("DELETE FROM password_resets WHERE user_id = ? AND account_kind = ?", input.userId, input.kind);
  run(
    "INSERT INTO password_resets (user_id, token_hash, expires_at, account_kind) VALUES (?, ?, ?, ?)",
    input.userId,
    tokenHash,
    String(Date.now() + minutes * 60 * 1000),
    input.kind,
  );
  const mail = passwordResetMail({
    ispName: input.ispName,
    signoff: input.signoff,
    link: `${siteOrigin()}/forgot/${token}`,
    fromProvider: input.fromProvider,
    intro: input.intro,
    valid: minutes >= 60 * 24 ? `${Math.round(minutes / (60 * 24))} days` : minutes >= 60 ? `${Math.round(minutes / 60)} hours` : `${minutes} minutes`,
  });
  const sent = await sendMail(input.email, mail.subject, mail.text, mail.html);
  if (!sent.ok) run("DELETE FROM password_resets WHERE token_hash = ?", tokenHash);
  return sent;
}

export async function resetPortalPassword(formData: FormData) {
  const session = await requireRole("admin");
  const id = Number(formData.get("customer_id"));
  const current = getSubscriber(id, session.providerId);
  if (!current) go("/provider/subscriber", { error: "That subscriber was not found." });
  const via = readText(formData, "via");
  if (!isPasswordVia(via)) go(`/provider/subscriber/${id}`, { error: "Choose email, WhatsApp, or message." });
  if (via !== "email") {
    const error =
      via === "whatsapp"
        ? "WhatsApp is not connected yet, so no reset link was sent."
        : "Message is not connected yet, so no reset link was sent.";
    go(`/provider/subscriber/${id}`, { error });
  }
  const sent = await mailResetLink({
    userId: current.user_id,
    kind: "desk",
    email: current.email,
    ispName: session.brandName,
    signoff: session.brandName,
    fromProvider: true,
  });
  if (!sent.ok) {
    const error =
      sent.reason === "unconfigured"
        ? "Email is not connected yet, so no reset link was sent."
        : "The email could not be sent, so no reset link was sent.";
    go(`/provider/subscriber/${id}`, { error });
  }
  run("UPDATE customers SET password_via = ? WHERE id = ?", via, current.id);
  refresh();
  go(`/provider/subscriber/${id}`, { notice: `A link to set a new password was sent to ${current.email}.` });
}

export async function requestPasswordReset(formData: FormData) {
  const email = readText(formData, "email").toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) go("/forgot", { error: "Enter the email you use to sign in." });
  if (!mailConfigured()) go("/forgot", { error: "Password email is not connected yet. Add the mail account, then try again." });
  // The answer is the same whether or not the email has an account, so this form cannot be used to find out who is a customer.
  const ip = await clientIp();
  const ipKey = ip ? `reset:i:${ip}` : "";
  if (ipKey && isBlocked(ipKey, RESET_PER_IP, HOUR)) go("/forgot", { error: "Too many requests from this connection. Try again in an hour." });
  if (ipKey) addHit(ipKey);
  const emailKey = `reset:e:${email}`;
  const tooOften = isBlocked(emailKey, RESET_PER_EMAIL, HOUR);
  addHit(emailKey);
  if (tooOften) go("/forgot", { sent: "1" });
  const user = one<{ id: number; role: "admin" | "customer"; isp_name: string | null }>(
    `SELECT u.id, u.role, p.name AS isp_name
     FROM users u
     LEFT JOIN providers p ON p.id = u.provider_id
     WHERE lower(u.email) = ?`,
    email,
  );
  const operator = user ? undefined : one<{ id: number }>("SELECT id FROM platform_admins WHERE lower(email) = ?", email);
  if (user) {
    // Not awaited: a slow reply would show that the email has an account. A failed send is logged by the mail code.
    void mailResetLink({
      userId: user.id,
      kind: "desk",
      email,
      ispName: user.isp_name || undefined,
      signoff: user.role === "customer" ? user.isp_name || "Zignal Connect" : "Zignal Connect",
    }).catch(() => undefined);
  } else if (operator) {
    void mailResetLink({ userId: operator.id, kind: "operator", email, signoff: "Zignal Connect" }).catch(() => undefined);
  }
  go("/forgot", { sent: "1" });
}

export async function completePasswordReset(formData: FormData) {
  const token = readText(formData, "token");
  const nextPassword = String(formData.get("new_password") ?? "");
  const confirm = String(formData.get("confirm_password") ?? "");
  const back = `/forgot/${encodeURIComponent(token)}`;
  if (nextPassword !== confirm) go(back, { error: "The new password and confirmation do not match." });
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const row = one<{ id: number; user_id: number; expires_at: string; account_kind: string; role: "admin" | "customer" | null }>(
    `SELECT r.id, r.user_id, r.expires_at, r.account_kind, u.role
     FROM password_resets r
     LEFT JOIN users u ON u.id = r.user_id AND r.account_kind = 'desk'
     WHERE r.token_hash = ?`,
    tokenHash,
  );
  if (!row || Number(row.expires_at) < Date.now()) {
    if (row) run("DELETE FROM password_resets WHERE id = ?", row.id);
    go("/forgot", { error: "That reset link has expired. Start again." });
  }
  const problem = passwordProblem(nextPassword, row.role === "customer" ? "subscriber" : "desk");
  if (problem) go(back, { error: problem });
  if (row.account_kind === "operator") {
    savePassword(row.user_id, "operator", nextPassword);
    refresh();
    // The email alone must not open the admin desk. Signing in still asks for the app's code.
    go("/", { notice: "password" });
  }
  // Opening the emailed link proves the mailbox is theirs, so a desk owner who had not confirmed yet is confirmed now.
  run("UPDATE users SET email_verified = 1 WHERE id = ?", row.user_id);
  savePassword(row.user_id, "desk", nextPassword);
  refresh();
  await setSession(row.user_id, "desk");
  redirect(row.role === "admin" ? "/provider" : "/subscriber");
}

/** Somebody closed their connection. The page showed the final bill for this date. */
export async function markSubscriberLeft(formData: FormData) {
  const session = await requireRole("admin");
  const id = Number(formData.get("customer_id"));
  const current = getSubscriber(id, session.providerId);
  if (!current) go("/provider/subscriber", { error: "That subscriber was not found." });
  const page = `/provider/subscriber/${id}`;
  if (current.left_on) go(page, { error: "This subscriber is already marked as left." });
  const leftOn = readText(formData, "left_on");
  const window = leavingWindow(current);
  if (!isDate(leftOn) || leftOn < window.earliest || leftOn > window.latest) {
    go(page, { leave: "1", error: `Choose a day from ${formatDate(window.earliest)} to today.` });
  }
  // Nobody agrees to a bill they did not see.
  if (Number(formData.get("due")) !== openBill(asLeft(current, leftOn)).due) {
    go(page, { leave: "1", left_on: leftOn, error: "The bill changed since this page was opened. Check the final bill again." });
  }
  const bill = markLeft(current, session.providerId, leftOn, session.name);
  const line = current.status === "active" ? await syncNetworkLine(session.providerId, current, false, { quietIfIdle: true }) : { detail: "" };
  refresh();
  go(page, {
    tab: "invoice",
    notice: `${current.name} is marked as left on ${formatDate(leftOn)}. ${bill.balance > 0 ? `The final bill has ${formatInr(bill.balance)} to pay.` : "Nothing is left to pay."}${line.detail ? ` ${line.detail}` : ""}`,
  });
}

/** Takes back a mistake, starts a new bill for somebody who returns, or gives up on an unpaid final bill. */
export async function changeLeft(formData: FormData) {
  const session = await requireRole("admin");
  const id = Number(formData.get("customer_id"));
  const current = getSubscriber(id, session.providerId);
  if (!current) go("/provider/subscriber", { error: "That subscriber was not found." });
  const page = `/provider/subscriber/${id}`;
  if (!current.left_on) go(page, { error: "This subscriber is not marked as left." });
  const change = readText(formData, "change");
  if (change === "write_off") {
    if (!giveUpFinalBill(current, session.name)) go(page, { error: "There is no unpaid final bill to write off." });
    refresh();
    go(page, { notice: "The final bill is written off. It no longer shows under Payments due." });
  }
  // They count toward the desk's limit again.
  const usage = getUsage(session.providerId);
  const full = (change === "back" ? trialBlock(usage) : "") || capBlock(usage);
  if (full) go(page, { error: full });
  if (change === "undo" && !undoLeft(current, session.name)) go(page, { error: "The final bill is already paid, so this cannot be taken back. Use Bring back." });
  if (change === "back" && !bringBack(current, session.name)) go(page, { error: "The final bill is not paid yet. Record the payment first." });
  const now = getSubscriber(id, session.providerId)!;
  const line = now.status === "active" ? await syncNetworkLine(session.providerId, now, true, { quietIfIdle: true }) : { detail: "" };
  refresh();
  go(page, {
    notice: `${change === "back" ? `${now.name} is back. A new bill starts today and is due on ${formatDate(now.renew_date)}.` : `${now.name} is no longer marked as left. The due date is ${formatDate(now.renew_date)}, as before.`}${line.detail ? ` ${line.detail}` : ""}`,
  });
}

export async function savePromise(formData: FormData) {
  const session = await requireRole("admin");
  const id = Number(formData.get("customer_id"));
  const current = getSubscriber(id, session.providerId);
  if (!current) go("/provider/subscriber", { error: "That subscriber was not found." });
  const date = readText(formData, "promise_on");
  const today = todayISO();
  const window = promiseWindow(current.renew_date, today);
  if (!isDate(date) || date < window.earliest || date > window.latest) {
    go(`/provider/subscriber/${id}`, { tab: "invoice", error: "Pick a promise date within 14 days after the renewal date." });
  }
  if (current.left_on) go(`/provider/subscriber/${id}`, { tab: "invoice", error: "This subscriber has left, so there is no line to keep on." });
  if (!promiseAllowed(current, openBill(current).balance)) {
    go(`/provider/subscriber/${id}`, { tab: "invoice", error: "A promise is for an active line that is due, or a line that is already disconnected." });
  }
  const wasDown = current.promise_on ? current.promise_was_down : current.status === "disconnected" ? 1 : 0;
  run("UPDATE customers SET promise_on = ?, promise_was_down = ?, status = 'active' WHERE id = ?", date, wasDown, id);
  noteLineStatus(id, today);
  let detail = "";
  if (current.status === "disconnected") {
    const line = await syncNetworkLine(session.providerId, current, true, { quietIfIdle: true });
    detail = line.detail ? ` ${line.detail}` : "";
  }
  refresh();
  go(`/provider/subscriber/${id}`, {
    tab: "invoice",
    notice: `Promise saved. Pay by ${formatDate(date)}. The renewal date stays ${formatDate(current.renew_date)}.${detail}`,
  });
}

export async function cancelPromise(formData: FormData) {
  const session = await requireRole("admin");
  const id = Number(formData.get("customer_id"));
  const current = getSubscriber(id, session.providerId);
  if (!current) go("/provider/subscriber", { error: "That subscriber was not found." });
  if (!current.promise_on) go(`/provider/subscriber/${id}`, { tab: "invoice", error: "There is no promise on this account." });
  const today = todayISO();
  const putBack = current.promise_was_down === 1 || (current.disconnect_unpaid === 1 && isDate(current.renew_date) && current.renew_date < today);
  run(
    `UPDATE customers SET promise_on = '', promise_was_down = 0${putBack ? ", status = 'disconnected'" : ""} WHERE id = ?`,
    id,
  );
  noteLineStatus(id, today);
  let detail = "";
  if (putBack && current.status !== "disconnected") {
    const line = await syncNetworkLine(session.providerId, current, false, { quietIfIdle: true });
    detail = line.detail ? ` ${line.detail}` : "";
  }
  refresh();
  go(`/provider/subscriber/${id}`, { tab: "invoice", notice: `Promise removed.${detail}` });
}

export async function recordPayment(formData: FormData): Promise<FormProblem> {
  const session = await requireRole("admin");
  const id = Number(formData.get("customer_id"));
  const current = getSubscriber(id, session.providerId);
  if (!current) go("/provider/subscriber", { error: "That subscriber was not found." });

  const amount = Number(formData.get("amount"));
  const method = readText(formData, "method");
  const note = readText(formData, "note");
  const methods = ["UPI", "Card", "Net banking", "Cash", "Internet"];
  if (!Number.isInteger(amount) || amount <= 0) {
    go(`/provider/subscriber/${id}`, { tab: "billing", error: "Enter a payment amount in whole rupees." });
  }
  if (!methods.includes(method)) go(`/provider/subscriber/${id}`, { tab: "billing", error: "Choose a payment method." });
  if (note.length > 200) go(`/provider/subscriber/${id}`, { tab: "billing", error: "Keep the payment note short." });
  const double = doublePayment(current, amount, readText(formData, "renew_date"));
  // A typing mistake here would stop reminders for months, so extra money is checked before it is kept.
  const { balance } = owedBy(current);
  const extra = Math.max(0, amount - balance);
  const token = `${double?.token ?? ""}|${extra}`;
  if ((double || extra > 0) && readText(formData, "separate_payment") !== token) {
    const more = extra > 0 ? `${balance > 0 ? `The amount due is ${formatInr(balance)}. ${formatInr(extra)} is extra` : `Nothing is due now, so all of ${formatInr(amount)} is extra`} and ${current.left_on ? "this subscriber has left, so it would have to be returned" : "will be kept for later bills"}.` : "";
    return { error: [more, double ? double.text : "Nothing is saved yet. Check the amount."].filter(Boolean).join(" "), confirm: { name: "separate_payment", value: token, label: `Record ${formatInr(amount)} anyway` } };
  }

  const today = todayISO();
  const periodStart = current.renew_date > today ? today : current.renew_date;
  const { kind, lineItems, advance } = applyPayment(current, amount);
  const periodEnd = kind === "full" ? renewalAfterPayment(current, today) : current.renew_date;
  const reference = makeRef();

  const db = getDb();
  let paymentId = 0;
  db.exec("BEGIN");
  try {
    const inserted = run(
      `INSERT INTO payments
        (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      amount,
      method,
      reference,
      nowStamp(),
      periodStart,
      periodEnd,
      note || `Recorded by ${session.name}`,
      kind,
      lineItems,
    );
    paymentId = Number(inserted.lastInsertRowid);
    if (kind === "full") {
      closeBill(current, today, periodEnd, paymentId, advance);
    } else {
      keepPeriod(paymentId, current);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  // Money for several unpaid bills closes them all now, not at the next hourly run.
  if (kind === "full") closeDue(id, session.providerId, `Closed by ${session.name}`);

  if (kind === "full" && current.status !== "active" && !current.left_on) {
    const line = await syncNetworkLine(session.providerId, current, true, { quietIfIdle: true });
    if (line.state === "error" || line.state === "warn") {
      refresh();
      go(`/provider/subscriber/${id}`, { tab: "billing", notice: `Payment recorded. ${line.detail}` });
    }
  }

  refresh();
  go(`/provider/receipt/income/${paymentId}`);
}

/**
 * Money received earlier already covers the bill: it was paid in advance, or a discount was added after part payments.
 * On the due date this happens by itself. Here the desk does it sooner, or for a line that is off.
 */
export async function closeCoveredBill(formData: FormData) {
  const session = await requireRole("admin");
  const id = Number(formData.get("customer_id"));
  const current = getSubscriber(id, session.providerId);
  if (!current) go("/provider/subscriber", { error: "That subscriber was not found." });
  const closed = closeCovered(current, `Closed by ${session.name}`);
  if (!closed) go(`/provider/subscriber/${id}`, { tab: "invoice", error: "This bill still has a balance to pay." });
  if (current.left_on) {
    refresh();
    go(`/provider/subscriber/${id}`, { tab: "invoice", notice: `Final bill closed.${closed.advance > 0 ? ` ${formatInr(closed.advance)} was paid more than the bill.` : ""}` });
  }
  const line = current.status !== "active" ? await syncNetworkLine(session.providerId, current, true, { quietIfIdle: true }) : { detail: "" };
  refresh();
  go(`/provider/subscriber/${id}`, {
    tab: "invoice",
    notice: `Bill closed. The next renewal is ${formatDate(closed.periodEnd)}.${closed.advance > 0 ? ` ${formatInr(closed.advance)} is left for later bills.` : ""}${line.detail ? ` ${line.detail}` : ""}`,
  });
}

function billingGo(id: number, params?: Record<string, string>): never {
  go(`/provider/subscriber/${id}`, { tab: "plans", ...params });
}

function billingCustomer(providerId: number, formData: FormData) {
  const id = Number(formData.get("customer_id"));
  const current = getSubscriber(id, providerId);
  if (!current) go("/provider/subscriber", { error: "That subscriber was not found." });
  return current;
}

/** A final bill is for the plans in use up to the last day, so those stay as they were. */
function plansStay(current: { id: number; left_on: string }) {
  if (current.left_on) billingGo(current.id, { error: "This subscriber has left, so the plans cannot be changed. Bring them back first." });
}

function billingTax(formData: FormData) {
  return readBillTax(String(formData.get("tax") ?? "included"), String(formData.get("tax_percent") ?? ""));
}

function billingTiming(value: string) {
  if (value === "once") return { frequency: "once" as const, billCycle: "" };
  if (isBillCycle(value)) return { frequency: "recurring" as const, billCycle: value };
  return null;
}

function readServiceDates(formData: FormData, cycle = "", current: { activated: string; cycle: string; renews: string; day?: number } = { activated: "", cycle: "", renews: "" }, bill?: BillClock) {
  const activated = readText(formData, "activated_on");
  if (!isDate(activated)) return { ok: false as const, error: "Enter the activation date." };
  const renews = isBillCycle(cycle) ? renewalAfterEdit(current, activated, cycle, bill) : "";
  return { ok: true as const, activated, renews };
}

/** Call this after the new plan and its due date are saved. */
function keepPlanParts(customerId: number, change: { billFrom: string; planParts: string }) {
  run("UPDATE customers SET bill_from = ?, plan_parts = ? WHERE id = ?", change.billFrom, change.planParts, customerId);
}

export async function saveSubscriberPlan(formData: FormData) {
  const session = await requireRole("admin");
  const current = billingCustomer(session.providerId, formData);
  plansStay(current);
  const token = String(formData.get("plan_id") ?? "");
  const customName = readText(formData, "plan_custom_name");
  const cycle = readText(formData, "frequency");
  const amount = Number(formData.get("amount"));
  const tax = billingTax(formData);
  if (!isBillCycle(cycle)) billingGo(current.id, { line: "plan", error: "Choose how often this internet plan is billed." });
  const activated = readText(formData, "activated_on");
  if (!Number.isInteger(amount) || amount <= 0) billingGo(current.id, { line: "plan", error: "Enter the plan amount in whole rupees." });
  if (!tax.ok) billingGo(current.id, { line: "plan", error: "Tax is a percent such as 18, or included." });
  if (!isDate(activated)) billingGo(current.id, { line: "plan", error: "Enter the activation date." });
  let planId = current.plan_id;
  let planLabel = "";
  if (token === "__custom__") {
    if (customName.length < 2 || customName.length > 40) billingGo(current.id, { line: "plan", error: "Name the custom internet plan in a few words." });
    planLabel = customName;
    if (!current.plan_label) planId = insertCustomPlan(session.providerId, amount);
  } else {
    planId = Number(token);
    if (!one("SELECT id FROM plans WHERE id = ? AND provider_id = ? AND listed = 1", planId, session.providerId)) {
      billingGo(current.id, { line: "plan", error: "Choose an internet plan from the catalogue." });
    }
  }
  const name = planLabel || (one<{ name: string }>("SELECT name FROM plans WHERE id = ?", planId)?.name ?? current.plan_name);
  const change = planChange(
    current,
    { planId, name, amount, cycle, taxIncluded: tax.taxIncluded, taxPercent: tax.taxPercent, activated },
    todayISO(),
    readText(formData, "plan_from") === "fix",
  );
  trackBilling(current.id, session.name, () => {
    run(
      "UPDATE customers SET plan_id = ?, plan_label = ?, plan_amount = ?, plan_cycle = ?, bill_cycle = ?, plan_tax_included = ?, plan_tax_percent = ?, installation_date = ?, renew_date = ? WHERE id = ?",
      planId,
      planLabel,
      amount,
      cycle,
      cycle,
      tax.taxIncluded ? 1 : 0,
      tax.taxPercent,
      activated,
      change.renews,
      current.id,
    );
    keepPlanParts(current.id, change);
  });
  refresh();
  billingGo(current.id, { notice: "Internet plan updated." });
}

export async function saveExtraPlan(formData: FormData) {
  const session = await requireRole("admin");
  const current = billingCustomer(session.providerId, formData);
  plansStay(current);
  const extraId = Number(formData.get("extra_id") || 0);
  const token = String(formData.get("plan_id") ?? "");
  const customName = readText(formData, "plan_custom_name");
  const cycle = readText(formData, "frequency");
  const amount = Number(formData.get("amount"));
  const tax = billingTax(formData);
  const back = extraId ? `extra-${extraId}` : "add-plan";
  if (!isBillCycle(cycle)) billingGo(current.id, { line: back, error: "Choose how often this internet plan is billed." });
  const saved = extraId ? listCustomerExtraPlans(current.id).find((plan) => plan.id === extraId) : undefined;
  const dates = readServiceDates(
    formData,
    cycle,
    saved && {
      activated: saved.activated_on || current.installation_date,
      cycle: saved.bill_cycle,
      renews: saved.renews_on || current.renew_date,
    },
    billClock(current),
  );
  if (extraId && !saved) {
    billingGo(current.id, { error: "That internet plan was not found on this account." });
  }
  if (!Number.isInteger(amount) || amount <= 0) billingGo(current.id, { line: back, error: "Enter the plan amount in whole rupees." });
  if (!tax.ok) billingGo(current.id, { line: back, error: "Tax is a percent such as 18, or included." });
  if (!dates.ok) billingGo(current.id, { line: back, error: dates.error });
  let planId = 0;
  let label = "";
  if (token === "__custom__") {
    if (customName.length < 2 || customName.length > 40) billingGo(current.id, { line: back, error: "Name the custom internet plan in a few words." });
    label = customName;
    const existing = extraId
      ? one<{ plan_id: number; label: string }>("SELECT plan_id, label FROM customer_extra_plans WHERE id = ?", extraId)
      : null;
    planId = existing?.label ? existing.plan_id : insertCustomPlan(session.providerId, amount);
  } else {
    planId = Number(token);
    if (!one("SELECT id FROM plans WHERE id = ? AND provider_id = ? AND listed = 1", planId, session.providerId)) {
      billingGo(current.id, { line: back, error: "Choose an internet plan from the catalogue." });
    }
  }
  const name = label || (one<{ name: string }>("SELECT name FROM plans WHERE id = ?", planId)?.name ?? "Internet plan");
  trackBilling(current.id, session.name, () => {
    if (saved) {
      const next = { planId, name, amount, cycle, taxIncluded: tax.taxIncluded, taxPercent: tax.taxPercent, activated: dates.activated };
      changeLine(current, "customer_extra_plans", saved, next, readText(formData, "plan_from") === "fix");
      run("UPDATE customer_extra_plans SET plan_id = ?, label = ? WHERE id = ? AND customer_id = ?", planId, label, extraId, current.id);
    } else {
      run(
        "INSERT INTO customer_extra_plans (customer_id, plan_id, bill_cycle, amount, tax_included, tax_percent, label, activated_on, renews_on) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        current.id,
        planId,
        cycle,
        amount,
        tax.taxIncluded ? 1 : 0,
        tax.taxPercent,
        label,
        dates.activated,
        dates.renews,
      );
    }
  });
  refresh();
  billingGo(current.id, { notice: extraId ? "Internet plan updated." : "Internet plan added." });
}

export async function disconnectExtraPlan(formData: FormData) {
  const session = await requireRole("admin");
  const current = billingCustomer(session.providerId, formData);
  plansStay(current);
  const extraId = Number(formData.get("extra_id"));
  const plan = listCustomerExtraPlans(current.id).find((item) => item.id === extraId);
  if (!plan) billingGo(current.id, { error: "That internet plan was not found on this account." });
  const { settlement, kept } = takeOff(current, "customer_extra_plans", plan, readText(formData, "settlement"), `disconnect-${extraId}`, session.name);
  billingGo(current.id, { notice: `Plan disconnected. ${settledText(settlement, kept)}` });
}

/** Removes an extra plan or a recurring charge, and keeps what is owed for it on the open bill. */
function takeOff(
  current: ReturnType<typeof billingCustomer>,
  table: Parameters<typeof removeLine>[1],
  line: Parameters<typeof removeLine>[2],
  choice: string,
  back: string,
  by: string,
) {
  const chosen = choice === "full" || choice === "none" || choice === "prorate";
  if (lineOwed(current, line).running && !chosen) billingGo(current.id, { line: back, error: "Choose how to charge the incomplete cycle." });
  const settlement: Settlement = chosen ? choice : "none";
  let kept = 0;
  const db = getDb();
  db.exec("BEGIN");
  try {
    trackBilling(current.id, by, () => {
      kept = removeLine(current, table, line, settlement);
    });
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  refresh();
  return { settlement, kept };
}

function settledText(settlement: Settlement, kept: number) {
  if (kept === 0) return "Nothing was added to the open invoice.";
  const running = settlement === "full" ? " The running cycle is charged in full." : settlement === "prorate" ? " The running cycle is charged for the days used." : "";
  return `${formatInr(kept)} stays on the open invoice.${running}`;
}

export async function saveCustomerCharge(formData: FormData) {
  const session = await requireRole("admin");
  const current = billingCustomer(session.providerId, formData);
  const chargeId = Number(formData.get("charge_id") || 0);
  const catalogueId = Number(formData.get("catalogue_charge") || 0);
  const timing = billingTiming(readText(formData, "frequency"));
  const amount = Number(formData.get("amount"));
  const tax = billingTax(formData);
  const back = chargeId ? `charge-${chargeId}` : "add-charge";
  const saved = chargeId ? listCustomerCharges(current.id).find((charge) => charge.id === chargeId) : undefined;
  const dates = readServiceDates(
    formData,
    timing?.billCycle,
    saved && { activated: saved.activated_on || current.installation_date, cycle: saved.bill_cycle, renews: saved.renews_on },
    billClock(current),
  );
  if (chargeId && !saved) {
    billingGo(current.id, { error: "That charge was not found on this account." });
  }
  if (!timing) billingGo(current.id, { line: back, error: "Choose one-time, or a bill cycle, for this charge." });
  const regular = saved && saved.frequency !== "once" ? saved : undefined;
  if (regular && timing.frequency === "once") {
    billingGo(current.id, { line: back, error: "A repeating charge cannot become one-time. Remove it, then add a one-time charge." });
  }
  if (!Number.isInteger(amount) || amount <= 0) billingGo(current.id, { line: back, error: "Enter the charge in whole rupees." });
  if (!tax.ok) billingGo(current.id, { line: back, error: "Tax is a percent such as 18, or included." });
  if (!dates.ok) billingGo(current.id, { line: back, error: dates.error });
  const catalogue = catalogueId
    ? one<{ name: string; kind: string }>("SELECT name, kind FROM charge_catalogue WHERE id = ? AND provider_id = ?", catalogueId, session.providerId)
    : null;
  if (catalogueId && !catalogue) billingGo(current.id, { line: back, error: "That charge is no longer on the catalogue." });
  const label = readText(formData, "label") || catalogue?.name || "";
  const kind = catalogue?.kind || saved?.kind || "other";
  if (label.length < 2 || label.length > 40) billingGo(current.id, { line: back, error: "Name the charge in a few words." });
  if (!["router", "installation", "service", "other"].includes(kind)) billingGo(current.id, { line: back, error: "Choose a charge from the catalogue, or type a name." });
  trackBilling(current.id, session.name, () => {
    if (regular) {
      const next = { planId: 0, name: label, amount, cycle: timing.billCycle, taxIncluded: tax.taxIncluded, taxPercent: tax.taxPercent, activated: dates.activated };
      changeLine(current, "customer_charges", regular, next, readText(formData, "plan_from") === "fix");
      run("UPDATE customer_charges SET kind = ?, label = ? WHERE id = ? AND customer_id = ?", kind, label, chargeId, current.id);
    } else if (chargeId) {
      run(
        "UPDATE customer_charges SET kind = ?, label = ?, frequency = ?, bill_cycle = ?, amount = ?, tax_included = ?, tax_percent = ?, activated_on = ?, renews_on = ? WHERE id = ? AND customer_id = ?",
        kind,
        label,
        timing.frequency,
        timing.billCycle,
        amount,
        tax.taxIncluded ? 1 : 0,
        tax.taxPercent,
        dates.activated,
        dates.renews,
        chargeId,
        current.id,
      );
    } else {
      run(
        "INSERT INTO customer_charges (customer_id, kind, label, frequency, bill_cycle, amount, tax_included, tax_percent, activated_on, renews_on) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        current.id,
        kind,
        label,
        timing.frequency,
        timing.billCycle,
        amount,
        tax.taxIncluded ? 1 : 0,
        tax.taxPercent,
        dates.activated,
        dates.renews,
      );
    }
  });
  refresh();
  billingGo(current.id, { notice: chargeId ? "Charge updated." : "Charge added." });
}

export async function deleteCustomerCharge(formData: FormData) {
  const session = await requireRole("admin");
  const current = billingCustomer(session.providerId, formData);
  const chargeId = Number(formData.get("charge_id"));
  const charge = listCustomerCharges(current.id).find((item) => item.id === chargeId);
  if (!charge) billingGo(current.id, { error: "That charge was not found on this account." });
  // A final bill already counts only the days that were used.
  if (charge.frequency !== "once" && !current.left_on) {
    const { settlement, kept } = takeOff(current, "customer_charges", charge, readText(formData, "settlement"), `remove-${chargeId}`, session.name);
    billingGo(current.id, { notice: `Charge removed. ${settledText(settlement, kept)}` });
  }
  trackBilling(current.id, session.name, () => {
    run("DELETE FROM customer_charges WHERE id = ? AND customer_id = ?", chargeId, current.id);
  });
  refresh();
  billingGo(current.id, { notice: "Charge removed." });
}

export async function saveCustomerDiscount(formData: FormData) {
  const session = await requireRole("admin");
  const current = billingCustomer(session.providerId, formData);
  const discountId = Number(formData.get("discount_id") || 0);
  const catalogueId = Number(formData.get("catalogue_discount") || 0);
  const applies = readText(formData, "applies_to");
  const frequency = readText(formData, "frequency");
  const mode = readText(formData, "mode");
  const value = Number(formData.get("value"));
  const back = discountId ? `discount-${discountId}` : "add-discount";
  if (discountId && !one("SELECT id FROM customer_discounts WHERE id = ? AND customer_id = ?", discountId, current.id)) {
    billingGo(current.id, { error: "That discount was not found on this account." });
  }
  const catalogue = catalogueId
    ? one<{ name: string }>("SELECT name FROM discount_catalogue WHERE id = ? AND provider_id = ?", catalogueId, session.providerId)
    : null;
  if (catalogueId && !catalogue) billingGo(current.id, { line: back, error: "That promo is no longer on the catalogue." });
  const name = readText(formData, "name") || catalogue?.name || "";
  const planId = applies.startsWith("plan:") ? Number(applies.slice(5)) : 0;
  const fixed = ["router", "installation", "service", "invoice"].includes(applies);
  if (planId) {
    if (!one("SELECT id FROM plans WHERE id = ? AND provider_id = ?", planId, session.providerId)) {
      billingGo(current.id, { line: back, error: "Choose what the discount applies to." });
    }
  } else if (!fixed) billingGo(current.id, { line: back, error: "Choose what the discount applies to." });
  const oneTime = applies === "router" || applies === "installation" || applies === "service";
  const timing = oneTime ? "once" : frequency;
  if (timing !== "once" && timing !== "recurring") billingGo(current.id, { line: back, error: "Choose one time, or always with the internet plan." });
  if (mode !== "amount" && mode !== "percent") billingGo(current.id, { line: back, error: "Choose an amount or a percent." });
  if (!Number.isInteger(value) || value <= 0 || (mode === "percent" && value > 100)) {
    billingGo(current.id, { line: back, error: "Enter a whole number of rupees, or a percent up to 100." });
  }
  if (name.length < 2 || name.length > 40) billingGo(current.id, { line: back, error: "Name the discount in a few words." });
  trackBilling(current.id, session.name, () => {
    if (discountId) {
      run(
        "UPDATE customer_discounts SET name = ?, applies_to = ?, mode = ?, frequency = ?, value = ? WHERE id = ? AND customer_id = ?",
        name,
        applies,
        mode,
        timing,
        value,
        discountId,
        current.id,
      );
    } else {
      run(
        "INSERT INTO customer_discounts (customer_id, name, applies_to, mode, frequency, value) VALUES (?, ?, ?, ?, ?, ?)",
        current.id,
        name,
        applies,
        mode,
        timing,
        value,
      );
    }
  });
  refresh();
  billingGo(current.id, { notice: discountId ? "Discount updated." : "Discount added." });
}

export async function deleteCustomerDiscount(formData: FormData) {
  const session = await requireRole("admin");
  const current = billingCustomer(session.providerId, formData);
  trackBilling(current.id, session.name, () => {
    run("DELETE FROM customer_discounts WHERE id = ? AND customer_id = ?", Number(formData.get("discount_id")), current.id);
  });
  refresh();
  billingGo(current.id, { notice: "Discount removed." });
}

export async function updatePaymentDetails(formData: FormData) {
  const session = await requireRole("admin");
  const current = billingCustomer(session.providerId, formData);
  const paymentId = Number(formData.get("payment_id"));
  const amount = Number(formData.get("amount"));
  const method = readText(formData, "method");
  const note = readText(formData, "note");
  const methods = ["UPI", "Card", "Net banking", "Cash", "Internet"];
  const back = `payment-${paymentId}`;
  if (!session.isOwner) billingGo(current.id, { tab: "payment", error: "Only the desk owner can change a recorded payment." });
  const was = one<{ method: string }>("SELECT method FROM payments WHERE id = ? AND customer_id = ?", paymentId, current.id)?.method;
  if (!Number.isInteger(amount) || amount <= 0) billingGo(current.id, { tab: "payment", line: back, error: "Enter the payment in whole rupees." });
  if (!methods.includes(method) && method !== was) billingGo(current.id, { tab: "payment", line: back, error: "Choose a payment method." });
  if (note.length > 200) billingGo(current.id, { tab: "payment", line: back, error: "Keep the payment note short." });
  const rest = readText(formData, "rest");
  const result = correctPayment(current, paymentId, { amount, method, note }, rest === "due" || rest === "waived" ? rest : "", session.name);
  if (!result.ok) billingGo(current.id, { tab: "payment", line: back, error: result.error });
  refresh();
  billingGo(current.id, { tab: "payment", notice: result.notice });
}

export async function cancelRecordedPayment(formData: FormData) {
  const session = await requireRole("admin");
  const current = billingCustomer(session.providerId, formData);
  const paymentId = Number(formData.get("payment_id"));
  const reason = readText(formData, "reason");
  const back = `cancel-${paymentId}`;
  if (!session.isOwner) billingGo(current.id, { tab: "payment", error: "Only the desk owner can cancel a payment." });
  if (reason.length < 3 || reason.length > 200) billingGo(current.id, { tab: "payment", line: back, error: "Give a short reason for cancelling this payment." });
  const result = cancelPayment(current, session.providerId, paymentId, reason, session.name);
  if (!result.ok) billingGo(current.id, { tab: "payment", line: back, error: result.error });
  refresh();
  const cut = current.disconnect_unpaid && result.renewDate < todayISO() ? " Disconnect on non-pay is on, so the line turns off in the next hourly check unless the bill is paid or promised." : "";
  billingGo(current.id, {
    tab: "payment",
    notice: result.reopened
      ? `Payment cancelled. The bill is open again and the renewal is back to ${formatDate(result.renewDate)}.${cut}`
      : `Payment cancelled. It no longer counts toward the open bill.${cut}`,
  });
}

export async function sendReminder(formData: FormData) {
  const session = await requireRole("admin");
  const id = Number(formData.get("customer_id"));
  const current = getSubscriber(id, session.providerId);
  if (!current) go("/provider/subscriber", { error: "That subscriber was not found." });
  if (!current.reminders) {
    go(`/provider/subscriber/${id}`, { error: "Payment reminders are turned off for this line. Turn them on in the service record to send one." });
  }

  const channel = readText(formData, "channel") || "portal";
  if (channel === "email" && !allows(session.productPlan, "emailReminders")) {
    go(`/provider/subscriber/${id}`, { error: "Email reminders are part of Pro, Ultra, and Premium." });
  }
  if ((channel === "sms" || channel === "whatsapp") && !allows(session.productPlan, "sms")) {
    go(`/provider/subscriber/${id}`, { error: "This desk plan does not include SMS and WhatsApp reminders." });
  }
  if (!["portal", "email", "sms", "whatsapp"].includes(channel)) {
    go(`/provider/subscriber/${id}`, { error: "Choose where the reminder should go." });
  }
  if (channel === "whatsapp" && (readText(formData, "preset") !== "whatsapp" || !whatsAppRemindersReady())) {
    go(`/provider/subscriber/${id}`, { tab: "reminders", error: "Nothing was sent. Use one of the WhatsApp buttons to open the message." });
  }

  const preset = readText(formData, "preset");
  const { balance, bills } = owedBy(current);
  const dates = bills.map((bill) => bill.dueOn);
  if (current.left_on && (preset === "upcoming" || preset === "overdue" || channel === "whatsapp")) {
    go(`/provider/subscriber/${id}`, { tab: "reminders", error: "The ready-made reminders are for a running line. Write your own, or send the final bill from Payments due." });
  }
  if ((preset === "upcoming" || preset === "overdue" || channel === "whatsapp") && balance <= 0) {
    go(`/provider/subscriber/${id}`, { tab: "reminders", error: "Nothing is left to pay on this bill." });
  }
  if (channel === "whatsapp") {
    const dueOn = isDate(current.promise_on) && current.promise_on >= todayISO() ? current.promise_on : current.renew_date;
    const values = whatsAppReminderValues({ name: current.name, isp: session.brandName, balance, plan: current.plan_name, dueOn, bills: dates.length });
    const result = await sendWhatsAppReminders([{ customerId: id, mobile: current.mobile, title: "Payment reminder", values }]);
    refresh();
    if (result.skipped) go(`/provider/subscriber/${id}`, { tab: "reminders", error: "A WhatsApp reminder already went to this subscriber today." });
    if (!result.sent) go(`/provider/subscriber/${id}`, { tab: "reminders", error: `The WhatsApp reminder was not sent. ${result.detail}` });
    go(`/provider/subscriber/${id}`, { tab: "reminders", notice: `WhatsApp reminder sent to ${current.mobile}.` });
  }
  const custom = preset !== "upcoming" && preset !== "overdue";
  const message = custom
    ? { title: readText(formData, "title"), body: readText(formData, "body") }
    : presetReminder(preset, { plan: current.plan_name, renewDate: current.renew_date, balance, dates });
  const problem = reminderProblem(message);
  if (problem) go(`/provider/subscriber/${id}`, { tab: "reminders", error: problem });
  const { title, body } = message;

  if (channel === "email") {
    if (!mailConfigured()) go(`/provider/subscriber/${id}`, { error: "Email is not connected yet, so the reminder was not sent." });
    const mail = renewalMail({ ispName: session.brandName, signoff: session.brandName, title, body });
    const mailed = await sendMail(current.email, mail.subject, mail.text, mail.html);
    if (!mailed.ok) go(`/provider/subscriber/${id}`, { error: "The reminder email could not be sent." });
  }

  recordReminder(id, message, channel, custom);
  refresh();
  const delivery =
    channel === "email"
      ? `Reminder emailed to ${current.email}. A copy is on the subscriber portal.`
      : channel === "portal"
        ? "Reminder is on the subscriber portal."
        : "Message is not connected yet, so this reminder is only on the subscriber portal.";
  go(`/provider/subscriber/${id}`, { tab: "reminders", notice: delivery });
}

/** Staff opened a WhatsApp message from the Reminders tab. Opening the same one again that day adds nothing. */
export async function noteWhatsAppMessage(customerId: number, preset: string, title: string, body: string) {
  const session = await requireRole("admin");
  if (!Number.isInteger(customerId) || !allows(session.productPlan, "sms")) return;
  const current = getSubscriber(customerId, session.providerId);
  if (!current?.reminders || !whatsAppLink(current.mobile, "")) return;
  const custom = preset !== "upcoming" && preset !== "overdue";
  const { balance, bills } = owedBy(current);
  if (!custom && balance <= 0) return;
  const message = custom
    ? { title: String(title ?? "").trim(), body: String(body ?? "").trim() }
    : presetReminder(preset, { plan: current.plan_name, renewDate: current.renew_date, balance, dates: bills.map((bill) => bill.dueOn) });
  if (reminderProblem(message)) return;
  const already = one(
    "SELECT id FROM reminders WHERE customer_id = ? AND channel = 'whatsapp' AND title = ? AND body = ? AND substr(created_at, 1, 10) = ?",
    customerId,
    message.title,
    message.body,
    todayISO(),
  );
  if (already) return;
  recordReminder(customerId, message, "whatsapp", custom);
  refresh();
}

/** Staff tapped the WhatsApp button. The app cannot see whether they pressed Send, so this records only that it was opened. */
export async function noteWhatsAppReminder(customerId: number) {
  const session = await requireRole("admin");
  if (!Number.isInteger(customerId) || !allows(session.productPlan, "sms")) return;
  const row = listDues(session.providerId, session.brandName, customerId)[0];
  if (!row?.whatsappLink) return;
  recordDueReminder(row, "whatsapp");
  refresh();
}

/** The people a Payments due button acts on: one subscriber, or everyone the current filter shows. */
function readDueList(formData: FormData, session: { providerId: number; brandName: string }) {
  const only = Number(formData.get("customer_id") || 0);
  const viewText = readText(formData, "view");
  const view = isDueView(viewText) ? viewText : "all";
  const q = readText(formData, "q");
  const todo = readText(formData, "todo") === "1";
  const page = readText(formData, "page");
  const back: Record<string, string> = {
    ...(view !== "all" ? { view } : {}),
    ...(q ? { q } : {}),
    ...(todo ? { todo: "1" } : {}),
    ...(page && page !== "1" ? { page } : {}),
  };
  const rows = () =>
    only ? listDues(session.providerId, session.brandName, only) : filterDues(listDues(session.providerId, session.brandName), { view, q, todo });
  return { only, back, rows };
}

/** One "WhatsApp all" click sends at most this many, so the page answers in reasonable time. */
const DUE_WHATSAPPS_PER_CLICK = 200;

export async function whatsAppDueReminders(formData: FormData) {
  const session = await requireRole("admin");
  const { only, back, rows } = readDueList(formData, session);
  if (!allows(session.productPlan, "sms")) go("/provider/dues", { ...back, error: "This desk plan does not include WhatsApp reminders." });
  if (!whatsAppRemindersReady()) go("/provider/dues", { ...back, error: "Automatic WhatsApp is not connected yet, so no reminder was sent." });
  // The wording approved by Meta is about keeping the internet on, which is wrong for somebody who has left.
  const ready = whatsAppableDues(rows()).filter((row) => !row.left);
  if (ready.length === 0) {
    go("/provider/dues", { ...back, error: "Nobody here needs a WhatsApp. They were reminded today, their mobile is not valid, or their reminder is on hold." });
  }
  const batch = ready.slice(0, DUE_WHATSAPPS_PER_CLICK);
  const { sent, failed, detail } = await sendWhatsAppReminders(batch.map((row) => dueJob(row, session.brandName)));
  refresh();
  const left = ready.length - batch.length;
  const parts = [
    sent > 0 ? (only ? `WhatsApp reminder sent to ${batch[0].name}.` : `${sent} WhatsApp reminder${sent === 1 ? "" : "s"} sent.`) : "",
    failed > 0 ? `${only ? "The WhatsApp reminder" : failed} could not be sent. ${detail}` : "",
    sent === 0 && failed === 0 ? "They were already reminded on WhatsApp today." : "",
    left > 0 && sent > 0 ? `${left} still to send. Click again for the next group.` : "",
  ].filter(Boolean);
  go("/provider/dues", { ...back, [sent > 0 ? "notice" : "error"]: parts.join(" ") });
}

/** One "email all" click sends at most this many, so the page answers in reasonable time. */
const DUE_EMAILS_PER_CLICK = 500;

export async function emailDueReminders(formData: FormData) {
  const session = await requireRole("admin");
  const { only, back, rows: listed } = readDueList(formData, session);
  if (!allows(session.productPlan, "emailReminders")) go("/provider/dues", { ...back, error: "This desk plan does not include email reminders." });
  if (!mailConfigured()) go("/provider/dues", { ...back, error: "Email is not connected yet, so no reminder was sent." });

  const ready = emailableDues(listed());
  if (ready.length === 0) go("/provider/dues", { ...back, error: "Nobody here needs an email. They were emailed today, or their reminder is on hold." });
  const batch = ready.slice(0, DUE_EMAILS_PER_CLICK);
  const results = await sendMailBatch(
    batch.map((row) => {
      const mail = renewalMail({ ispName: session.brandName, signoff: session.brandName, title: row.title, body: row.body });
      return { to: row.email, subject: mail.subject, text: mail.text, html: mail.html };
    }),
  );
  let sent = 0;
  batch.forEach((row, index) => {
    if (!results[index]?.ok) return;
    recordDueReminder(row, "email");
    sent += 1;
  });
  refresh();
  const failed = batch.length - sent;
  const left = ready.length - batch.length;
  const parts = [
    sent > 0 ? (only ? `Reminder emailed to ${batch[0].email}.` : `${sent} reminder${sent === 1 ? "" : "s"} emailed.`) : "",
    failed > 0 ? `${failed} could not be sent. Try again in a few minutes.` : "",
    left > 0 ? `${left} still to send. Click again for the next group.` : "",
  ].filter(Boolean);
  go("/provider/dues", { ...back, [sent > 0 ? "notice" : "error"]: parts.join(" ") });
}

export async function savePlan(formData: FormData) {
  const session = await requireRole("admin");
  const id = Number(formData.get("plan_id") || 0);
  const name = readText(formData, "name");
  const speed = Number(formData.get("speed_mbps"));
  const price = Number(formData.get("price"));
  const dataCap = readText(formData, "data_cap") || "Unlimited";
  const description = readText(formData, "description");
  let code = (readText(formData, "code") || "").toUpperCase();

  if (name.length < 2) go("/provider/plans", { error: "Enter a plan name." });
  if (!Number.isInteger(speed) || speed <= 0) go("/provider/plans", { error: "Enter the speed in Mbps." });
  if (!Number.isInteger(price) || price <= 0) go("/provider/plans", { error: "Enter the monthly price in rupees." });
  if (description.length < 8) go("/provider/plans", { error: "Add a short description of who the plan is for." });

  const clash = one<{ id: number }>(
    "SELECT id FROM plans WHERE provider_id = ? AND name = ? AND id != ?",
    session.providerId,
    name,
    id,
  );
  if (clash) go("/provider/plans", { error: "A plan with that name already exists." });

  if (!code) {
    code = nextFreeCatalogueCode(session.providerId, "RC");
  } else if (!/^RC\d{3,}$/.test(code)) {
    go("/provider/plans", { error: `Code ${code} is invalid. Plans must start with RC and have at least 3 digits, like RC001.` });
  } else if (codeTaken(session.providerId, code, "plans", id)) {
    const suggestion = nextFreeCatalogueCode(session.providerId, "RC");
    go("/provider/plans", { error: `Code ${code} is already in use. Try ${suggestion}.` });
  }

  if (id) {
    if (!one("SELECT id FROM plans WHERE id = ? AND provider_id = ?", id, session.providerId)) {
      go("/provider/plans", { error: "That plan was not found." });
    }
    // Subscribers without a price of their own follow the catalogue. Their days up to today keep the old price.
    const followers = many<{ id: number }>("SELECT id FROM customers WHERE plan_id = ? AND plan_amount = 0", id).flatMap((row) => {
      const person = getSubscriber(row.id, session.providerId);
      if (!person || person.price === price) return [];
      const next = { planId: id, name, amount: cycleAmount(price, person.bill_cycle), cycle: person.bill_cycle, taxIncluded: person.plan_tax_included !== 0, taxPercent: person.plan_tax_percent, activated: person.installation_date };
      return [{ id: row.id, change: planChange(person, next, todayISO()) }];
    });
    trackBilling(subscribersOnPlan(id), `${session.name} (catalogue)`, () => {
      for (const follower of followers) keepPlanParts(follower.id, follower.change);
      run(
        "UPDATE plans SET name = ?, speed_mbps = ?, price = ?, data_cap = ?, description = ?, code = ? WHERE id = ? AND provider_id = ?",
        name,
        speed,
        price,
        dataCap,
        description,
        code,
        id,
        session.providerId,
      );
    });
  } else {
    run(
      "INSERT INTO plans (provider_id, name, speed_mbps, price, data_cap, description, code) VALUES (?, ?, ?, ?, ?, ?, ?)",
      session.providerId,
      name,
      speed,
      price,
      dataCap,
      description,
      code,
    );
  }

  refresh();
  go("/provider/plans", { notice: id ? "Plan updated." : "Plan added to the catalogue." });
}

export async function payBill(formData: FormData) {
  const session = await requireRole("customer");
  if (!allows(session.productPlan, "onlinePay")) {
    go("/subscriber/pay", { error: "Online renewal is not on this desk plan. Pay the office for now." });
  }
  const current = getSubscriberByUserId(session.uid);
  if (!current) go("/subscriber", { error: "No service line is linked to this login." });

  const promoCode = readText(formData, "promo");
  const bill = subscriberBill(session.providerId, current, promoCode);
  if (bill.payable === 0) {
    // A promo covers the whole bill, so there is no money to collect or to check.
    if (one("SELECT id FROM upi_claims WHERE customer_id = ? AND status = 'pending'", current.id)) {
      go("/subscriber/pay", { error: "A UPI payment is already waiting for your provider." });
    }
    return finishSubscriberBill(session.providerId, current, bill, { method: "Promo", note: "Paid from the subscriber portal" });
  }
  const instrument = readGatewayPayment(formData);
  if (!instrument.ok) go("/subscriber/pay", { promo: promoCode, error: instrument.error });
  if (instrument.payment.method === "Auto-pay") {
    go("/subscriber/pay", { promo: promoCode, error: "Auto-pay uses a method saved in Settings. Choose a card, UPI, or net banking for this bill." });
  }
  const { payment } = instrument;
  if (!collectOptions(getProvider(session.providerId)).gateway) {
    go("/subscriber/pay", { promo: promoCode, error: "Card and net banking are not on for this connection yet." });
  }

  const result = collectSubscriberPayment(current.id, { ...payment, amount: bill.payable });
  if (!result.ok) go("/subscriber/pay", { promo: bill.promoName, notice: "gateway" });
  return finishSubscriberBill(session.providerId, current, bill, {
    method: payment.method,
    note: payment.detail ? `Payer reference: ${payment.detail}` : "Paid from the subscriber portal",
  });
}

async function finishSubscriberBill(providerId: number, current: BillableSubscriber, bill: ReturnType<typeof subscriberBill>, paid: { method: string; note: string }): Promise<never> {
  const paymentId = settleSubscriberBill(current, {
    amount: bill.payable,
    method: paid.method,
    reference: makeRef(),
    note: [paid.note, bill.promoName ? `Promo ${bill.promoName}` : ""].filter(Boolean).join(". "),
    lineItems: bill.lineItems,
    advance: bill.advance,
    promoId: bill.promoId,
  });
  closeDue(current.id, providerId, "Closed by the payment");

  if (current.status !== "active" && !current.left_on) await syncNetworkLine(providerId, current, true, { quietIfIdle: true });
  refresh();
  go(`/subscriber/receipt/${paymentId}`);
}

type BillableSubscriber = NonNullable<ReturnType<typeof getSubscriberByUserId>>;

function subscriberBill(providerId: number, current: BillableSubscriber, promoCode: string, paidAlready = "") {
  const { open: built, balance } = owedBy(current);
  const { due } = built;
  if (balance <= 0) go("/subscriber/pay", { error: "Nothing is due on this line." });
  let promoName = "";
  let promoId = 0;
  let off = 0;
  if (promoCode) {
    // A promo is for one bill, the oldest.
    const promo = checkPromo(current, providerId, promoCode, built);
    if (!promo.ok) go("/subscriber/pay", { error: `${promo.error}${paidAlready}` });
    ({ name: promoName, id: promoId, off } = promo);
  }
  const lines = off > 0 ? [...built.lines, { description: `${promoName} promo`, amount: -off }] : built.lines;
  const payable = balance - off;
  return { payable, promoName, promoId, ...payWith(lines, due - off, built.partPaid, payable) };
}

function settleSubscriberBill(
  current: BillableSubscriber,
  input: { amount: number; method: string; reference: string; note: string; lineItems: string; advance: number; promoId: number },
) {
  const today = todayISO();
  const periodEnd = renewalAfterPayment(current, today);
  const periodStart = current.renew_date;
  const db = getDb();
  let paymentId = 0;
  db.exec("BEGIN");
  try {
    const inserted = run(
      `INSERT INTO payments
        (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items, promo_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'full', ?, ?)`,
      current.id,
      input.amount,
      input.method,
      input.reference,
      nowStamp(),
      periodStart,
      periodEnd,
      input.note,
      input.lineItems,
      input.promoId,
    );
    paymentId = Number(inserted.lastInsertRowid);
    closeBill(current, today, periodEnd, paymentId, input.advance);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return paymentId;
}

export async function sendUpiPayment(formData: FormData) {
  const session = await requireRole("customer");
  const current = getSubscriberByUserId(session.uid);
  if (!current) go("/subscriber", { error: "No service line is linked to this login." });
  const provider = getProvider(session.providerId);
  if (!collectOptions(provider).upi) go("/subscriber/pay", { error: "UPI is not on for this connection. Pay at the office." });
  const promoCode = readText(formData, "promo");
  const utr = readText(formData, "utr").replace(/\s+/g, "");
  if (!/^\d{12}$/.test(utr)) go("/subscriber/pay", { promo: promoCode, error: "Enter the 12-digit UPI reference from your UPI app." });
  const waiting = one(
    "SELECT id FROM upi_claims WHERE customer_id = ? AND status = 'pending' AND renew_date = ?",
    current.id,
    current.renew_date,
  );
  if (waiting) go("/subscriber/pay", { error: "A UPI payment for this bill is already waiting for your provider." });
  if (one("SELECT id FROM upi_claims WHERE provider_id = ? AND utr = ? AND status <> 'rejected'", session.providerId, utr)) {
    go("/subscriber/pay", { promo: promoCode, error: "That UPI reference has already been sent." });
  }
  if (referenceUsed(session.providerId, utr)) {
    go("/subscriber/pay", { promo: promoCode, error: "Your provider has already recorded that UPI reference. Look under your receipts, or ask them." });
  }
  const bill = subscriberBill(session.providerId, current, promoCode, ` If you have already paid, call ${session.brandName} with UPI reference ${utr}.`);
  if (bill.payable <= 0) go("/subscriber/pay", { promo: promoCode, error: "Nothing is left to pay with this promo, so no UPI payment is needed." });
  run(
    `INSERT INTO upi_claims (provider_id, customer_id, amount, utr, line_items, promo_name, promo_id, renew_date, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    session.providerId,
    current.id,
    bill.payable,
    utr,
    bill.lineItems,
    bill.promoName,
    bill.promoId,
    current.renew_date,
    nowStamp(),
  );
  refresh();
  go("/subscriber/pay", { notice: `UPI reference ${utr} was sent to ${session.brandName}. ${current.left_on ? "Your final bill is settled" : "The renewal moves"} when they confirm the money arrived.` });
}

export async function confirmUpiPayment(formData: FormData) {
  const session = await requireRole("admin");
  const claim = getUpiClaim(Number(formData.get("claim_id")), session.providerId);
  if (!claim || claim.status !== "pending") go("/provider", { error: "That UPI payment was already handled." });
  const current = getSubscriber(claim.customer_id, session.providerId);
  if (!current) go("/provider", { error: "That subscriber was not found." });
  if (current.renew_date !== claim.renew_date) {
    go("/provider", {
      error: `${claim.customer_name}'s line was renewed after this UPI payment was sent. Check the bank, then reject it or record it on the subscriber.`,
    });
  }
  const { gap } = claimCheck(current, claim);
  // The page showed how this payment compares with the bill. If that moved since, the desk looks again before deciding.
  if (Number(formData.get("gap")) !== gap) {
    refresh();
    go("/provider", { error: `${claim.customer_name}'s bill changed just now. Check the UPI payment again, then confirm.` });
  }
  const { kind, left } = settleClaim(current, claim, session.name);
  const line = kind === "full" && current.status !== "active" && !current.left_on ? await syncNetworkLine(session.providerId, current, true, { quietIfIdle: true }) : null;
  const still = line?.state === "error" ? ` The line is not on yet. ${line.detail}` : "";
  refresh();
  if (kind === "partial") {
    const cut = current.disconnect_unpaid && current.status === "active" && current.renew_date < todayISO() ? " Disconnect on non-pay is on, so the line turns off unless the rest is paid or promised." : "";
    go("/provider", {
      notice: `${formatInr(claim.amount)} from ${claim.customer_name} confirmed as a part payment. ${formatInr(left)} is still due, so the renewal did not move.${cut}`,
    });
  }
  const extra = gap < 0 ? ` It was ${formatInr(-gap)} more than they owe, and that is kept for later bills.` : "";
  go("/provider", { notice: `${formatInr(claim.amount)} from ${claim.customer_name} confirmed. ${current.left_on ? "The final bill is paid" : "The renewal moved"} and the receipt is issued.${extra}${left > 0 ? ` ${formatInr(left)} is still due for later bills.` : ""}${still}` });
}

export async function rejectUpiPayment(formData: FormData) {
  const session = await requireRole("admin");
  const claim = getUpiClaim(Number(formData.get("claim_id")), session.providerId);
  if (!claim || claim.status !== "pending") go("/provider", { error: "That UPI payment was already handled." });
  run("UPDATE upi_claims SET status = 'rejected', decided_at = ?, decided_by = ? WHERE id = ?", nowStamp(), session.name, claim.id);
  refresh();
  go("/provider", { notice: `UPI reference ${claim.utr} from ${claim.customer_name} was rejected. The renewal is unchanged.` });
}

const UPI_ID = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z][a-zA-Z0-9.-]{1,63}$/;
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const PAN = /^[A-Z]{5}\d{4}[A-Z]$/;

export async function saveCollectUpi(formData: FormData) {
  const session = await requireRole("admin");
  if (!session.isOwner) go("/provider/settings", { error: "Only the owner can change how subscribers pay." });
  const upi = readText(formData, "collect_upi").replace(/\s+/g, "");
  const payee = readText(formData, "collect_payee");
  if (upi && !UPI_ID.test(upi)) go("/provider/settings", { error: "Enter a UPI ID such as harbourfiber@okhdfcbank." });
  if (upi && (payee.length < 2 || payee.length > 60)) go("/provider/settings", { error: "Enter the payee name shown in the UPI app." });
  run("UPDATE providers SET collect_upi = ?, collect_payee = ? WHERE id = ?", upi, upi ? payee : "", session.providerId);
  refresh();
  go("/provider/settings", {
    notice: upi ? "UPI saved. Subscribers now see UPI and cash on the Pay page." : "UPI removed. Subscribers no longer see UPI.",
  });
}

export async function saveCollectBank(formData: FormData) {
  const session = await requireRole("admin");
  if (!session.isOwner) go("/provider/settings", { error: "Only the owner can change how subscribers pay." });
  const provider = getProvider(session.providerId);
  if (!provider) go("/provider/settings", { error: "This desk was not found." });
  const holder = readText(formData, "bank_holder");
  const typed = readText(formData, "bank_account").replace(/\s+/g, "");
  const confirm = readText(formData, "bank_account_confirm").replace(/\s+/g, "");
  const ifsc = readText(formData, "bank_ifsc").replace(/\s+/g, "").toUpperCase();
  const pan = readText(formData, "bank_pan").replace(/\s+/g, "").toUpperCase();
  if (holder.length < 2 || holder.length > 80) go("/provider/settings", { error: "Enter the account holder name as the bank shows it." });
  if (!typed && !provider.bank_account) go("/provider/settings", { error: "Enter the bank account number." });
  if (typed) {
    if (!/^\d{9,18}$/.test(typed)) go("/provider/settings", { error: "The account number is 9 to 18 digits." });
    if (typed !== confirm) go("/provider/settings", { error: "Type the same account number in both boxes." });
  }
  if (!IFSC.test(ifsc)) go("/provider/settings", { error: "Enter the 11-character IFSC, such as HDFC0001234." });
  if (!PAN.test(pan)) go("/provider/settings", { error: "Enter the 10-character PAN, such as ABCDE1234F." });
  const account = typed || provider.bank_account;
  const changed = account !== provider.bank_account || ifsc !== provider.bank_ifsc || holder !== provider.bank_holder || pan !== provider.bank_pan;
  if (!changed) go("/provider/settings", { notice: "Nothing changed in the bank account." });
  run(
    "UPDATE providers SET bank_holder = ?, bank_account = ?, bank_ifsc = ?, bank_pan = ?, bank_status = 'pending', bank_changed_at = ? WHERE id = ?",
    holder,
    seal(account),
    ifsc,
    seal(pan),
    nowStamp(),
    session.providerId,
  );
  await mailBankChange(session.providerId, session.brandName, `${maskAccount(account)} · ${ifsc}`);
  refresh();
  go("/provider/settings", {
    notice: "Bank account saved. Cards and net banking turn on for subscribers after the payment gateway approves it.",
  });
}

export async function removeCollectBank() {
  const session = await requireRole("admin");
  if (!session.isOwner) go("/provider/settings", { error: "Only the owner can change how subscribers pay." });
  run(
    "UPDATE providers SET bank_holder = '', bank_account = '', bank_ifsc = '', bank_pan = '', bank_status = '', bank_changed_at = ? WHERE id = ?",
    nowStamp(),
    session.providerId,
  );
  await mailBankChange(session.providerId, session.brandName, "removed");
  refresh();
  go("/provider/settings", { notice: "Bank account removed. Subscribers no longer see cards or net banking." });
}

async function mailBankChange(providerId: number, brandName: string, detail: string) {
  if (!mailConfigured()) return;
  const owner = one<{ email: string }>("SELECT email FROM users WHERE provider_id = ? AND is_owner = 1 ORDER BY id LIMIT 1", providerId);
  if (!owner) return;
  const body =
    detail === "removed"
      ? "The bank account for subscriber payments was removed from this desk. If you did not do this, sign in and check Settings."
      : `The bank account for subscriber payments on this desk was changed to ${detail}. If you did not do this, sign in and check Settings.`;
  const mail = renewalMail({ ispName: brandName, signoff: "Zignal Connect", title: "Payout bank account changed", body });
  try {
    await sendMail(owner.email, mail.subject, mail.text, mail.html);
  } catch (error) {
    console.error("bank change mail", error instanceof Error ? error.message : "failed");
  }
}

export async function requestDeskClose(formData: FormData) {
  const session = await requireRole("admin");
  if (!session.isOwner) go("/provider/settings", { error: "Only the owner of this desk can close it." });
  const quitOn = readText(formData, "quit_on");
  const reason = readText(formData, "reason").replace(/\s+/g, " ");
  const password = String(formData.get("password") ?? "");
  const today = todayISO();
  const latest = latestQuitDate();
  if (!isDate(quitOn) || quitOn < today || quitOn > latest) {
    go("/provider/settings", { error: "Choose a quit date from today through the next year." });
  }
  if (reason.length < 4 || reason.length > 400) {
    go("/provider/settings", { error: "Write a short reason for closing the desk." });
  }
  const user = one<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = ?", session.uid);
  if (!user || !verifyPassword(password, user.password_hash)) {
    go("/provider/settings", { error: "That password does not match." });
  }
  const current = one<{ quit_on: string; closed_at: string }>("SELECT quit_on, closed_at FROM providers WHERE id = ?", session.providerId);
  if (current?.closed_at) go("/provider/settings", { error: "This desk is already closed." });
  if (current?.quit_on && current.quit_on <= today) {
    go("/provider/settings", { error: "The quit date has arrived. This desk can no longer be changed or re-opened." });
  }
  run("UPDATE providers SET quit_on = ?, quit_reason = ? WHERE id = ?", quitOn, reason, session.providerId);
  const quit = settleDesk(session.providerId);
  if (quit.phase === "closed") {
    refresh();
    await clearSession();
    redirect(`/?error=${encodeURIComponent(`This desk closed on ${formatDate(quit.closedAt)}. Sign-in has stopped.`)}`);
  }
  refresh();
  const count = quit.open.length;
  go("/provider/settings", {
    notice:
      count === 0
        ? `Quit is set for ${formatDate(quitOn)}. Payments due by that day are already closed.`
        : `Quit is set for ${formatDate(quitOn)}. Close ${count} payment${count === 1 ? "" : "s"} before that day. The desk stays open until then.`,
  });
}

export async function reopenDesk(formData: FormData) {
  const session = await requireRole("admin");
  if (!session.isOwner) go("/provider/settings", { error: "Only the owner of this desk can re-open it." });
  const password = String(formData.get("password") ?? "");
  const user = one<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = ?", session.uid);
  if (!user || !verifyPassword(password, user.password_hash)) {
    go("/provider/settings", { error: "That password does not match." });
  }
  const today = todayISO();
  const current = one<{ quit_on: string; closed_at: string }>("SELECT quit_on, closed_at FROM providers WHERE id = ?", session.providerId);
  if (current?.closed_at) go("/provider/settings", { error: "This desk is already closed." });
  if (!current?.quit_on) go("/provider/settings", { error: "This desk is not set to close." });
  if (current.quit_on <= today) {
    go("/provider/settings", { error: "The quit date has arrived. This desk can no longer be re-opened." });
  }
  run("UPDATE providers SET quit_on = '', quit_reason = '' WHERE id = ?", session.providerId);
  refresh();
  go("/provider/settings", { notice: "This desk is open again. The close request has been taken back." });
}

export async function changePassword(formData: FormData) {
  const session = await requireRole("customer");
  const currentPassword = String(formData.get("current_password") ?? "");
  const nextPassword = String(formData.get("new_password") ?? "");
  const confirm = String(formData.get("confirm_password") ?? "");
  const user = one<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = ?", session.uid);
  if (!user || !verifyPassword(currentPassword, user.password_hash)) {
    go("/subscriber", { error: "The current password does not match." });
  }
  const problem = passwordProblem(nextPassword, "subscriber");
  if (problem) go("/subscriber", { error: problem });
  if (nextPassword === currentPassword) go("/subscriber", { error: "Choose a password that is different from the current one." });
  if (nextPassword !== confirm) go("/subscriber", { error: "The new password and confirmation do not match." });
  savePassword(session.uid, "desk", nextPassword);
  await setSession(session.uid);
  refresh();
  go("/subscriber", { notice: "Password updated. Other devices are signed out." });
}

export async function registerProvider(
  _previous: { error: string } | null,
  formData: FormData,
): Promise<{ error: string }> {
  const isp = readText(formData, "isp_name");
  const name = readText(formData, "name");
  const email = readText(formData, "email").toLowerCase();
  const password = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm_password") ?? "");
  const phone = readText(formData, "support_phone").replace(/\s+/g, "");
  const logo = readText(formData, "logo_letter").toUpperCase();
  const gstin = cleanGstin(readText(formData, "gstin"));
  const address = readText(formData, "address");
  const city = readText(formData, "city");
  const state = readText(formData, "state");
  const country = readText(formData, "country");
  const pincode = readText(formData, "pincode").replace(/\s+/g, "");
  const plan = readText(formData, "product_plan");
  const term: BillTerm = isBillTerm(readText(formData, "billing_term")) ? (readText(formData, "billing_term") as BillTerm) : "monthly";
  const base = Number(readText(formData, "subscriber_base"));
  if (isp.length < 2) return { error: "Enter your ISP name." };
  if (!isGstin(gstin)) return { error: "Enter a 15-character GSTIN, or leave it blank if you are not registered for GST." };
  if (name.length < 2) return { error: "Enter your name." };
  if (!/^\S+@\S+\.\S+$/.test(email)) return { error: "Enter a valid email." };
  const weak = passwordProblem(password, "desk");
  if (weak) return { error: weak };
  if (password !== confirm) return { error: "Type the same password in both boxes." };
  if (!/^[A-Z]{2}$/.test(logo)) return { error: "Enter a 2-letter logo." };
  if (address.length < 3) return { error: "Enter the office address." };
  if (address.length > 160) return { error: "Keep the office address shorter." };
  if (!/^\d{6}$/.test(pincode)) return { error: "Enter a 6-digit PIN code." };
  if (city.length < 2) return { error: "Enter the city." };
  if (!state || !isIndianState(state)) return { error: "Choose a state." };
  if (country.length < 2 || country.length > 40) return { error: "Enter the country." };
  const otpVia = readText(formData, "otp_via") === "whatsapp" ? "whatsapp" : "email";
  if (phone && !/^[6-9]\d{9}$/.test(phone)) return { error: "Enter a 10-digit support number, or leave it blank." };
  if (otpVia === "whatsapp" && !/^[6-9]\d{9}$/.test(phone)) return { error: "Enter the 10-digit WhatsApp number for the sign-in code." };
  if (!Number.isSafeInteger(base) || base < 1) {
    return { error: "Enter how many subscribers you have, as a whole number." };
  }
  if (!isProductPlan(plan)) return { error: "Choose Pro, Ultra, or Premium." };
  if (base > CATALOG.ultra.customers && planFamily(plan) !== "premium") {
    return { error: "A book above 1,000 subscribers is on Premium." };
  }
  if (base > CATALOG.premium_30000.customers) {
    if (plan !== "premium_30000") return { error: "A book above 1,000 subscribers is on Premium." };
  } else if (!planFitsBase(plan, base)) {
    const fit = CATALOG[minimumPlan(base)];
    return {
      error: `${CATALOG[plan].label} holds ${limitLabel(CATALOG[plan].customers)} subscribers. A book of ${base} needs ${fit.label}.`,
    };
  }
  const taken = one<{ id: number; email_verified: number; provider_id: number | null }>(
    "SELECT id, email_verified, provider_id FROM users WHERE email = ?",
    email,
  );
  // A desk that was never confirmed has no data and nobody can sign in to it, so the real owner may take over that email.
  if (taken && taken.email_verified === 1) return { error: "That email is already used for a login." };
  // The owner confirms the email by link before the desk opens. A dev machine with no mail account skips that step.
  const mailReady = mailConfigured();
  if (!mailReady && process.env.NODE_ENV === "production") {
    return { error: "Email is not connected on the server yet, so the confirmation link cannot be sent. Please try again later." };
  }
  const ip = await clientIp();
  if (ip) {
    if (isBlocked(`signup:i:${ip}`, SIGNUPS_PER_IP, HOUR)) return { error: "Too many desks were opened from this connection. Try again in an hour, or write to support@zignalconnect.com." };
    addHit(`signup:i:${ip}`);
  }

  const trialEnds = addDays(todayISO(), CATALOG[plan].trialDays);
  const db = getDb();
  let userId = 0;
  let providerId = 0;
  db.exec("BEGIN");
  try {
    if (taken) {
      run("DELETE FROM email_confirms WHERE user_id = ?", taken.id);
      run("DELETE FROM password_resets WHERE user_id = ?", taken.id);
      run("DELETE FROM users WHERE id = ?", taken.id);
      if (taken.provider_id) {
        run("DELETE FROM providers WHERE id = ? AND NOT EXISTS (SELECT 1 FROM users WHERE provider_id = ?)", taken.provider_id, taken.provider_id);
      }
    }
    const provider = run(
      `INSERT INTO providers
        (name, product_plan, support_phone, logo_letter, created_at, subscriber_base, trial_ends, gstin, address, city, state, country, pincode, billing_term, otp_via)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      isp,
      plan,
      phone,
      logo,
      nowStamp(),
      base,
      trialEnds,
      gstin,
      address,
      city,
      state,
      country,
      pincode,
      term,
      otpVia,
    );
    providerId = Number(provider.lastInsertRowid);
    const user = run(
      "INSERT INTO users (email, password_hash, role, name, created_at, provider_id, is_owner, email_verified) VALUES (?, ?, 'admin', ?, ?, ?, 1, ?)",
      email,
      hashPassword(password),
      name,
      nowStamp(),
      providerId,
      mailReady ? 0 : 1,
    );
    userId = Number(user.lastInsertRowid);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  if (!mailReady) {
    await setSession(userId);
    await finishSignup(userId);
    redirect("/provider?welcome=1");
  }
  const sent = await sendConfirmLink(userId, email, isp, name);
  if (!sent.ok) {
    return { error: "The confirmation email could not be sent. Check the address, then try again." };
  }
  redirect("/confirm?sent=1");
}

/** Emails the owner a link that opens the desk. The link works once, for 24 hours. */
async function sendConfirmLink(userId: number, email: string, ispName: string, ownerName: string) {
  const token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  run("DELETE FROM email_confirms WHERE user_id = ?", userId);
  run("INSERT INTO email_confirms (user_id, token_hash, expires_at) VALUES (?, ?, ?)", userId, tokenHash, Date.now() + 24 * 60 * 60 * 1000);
  const mail = confirmEmailMail({ ispName, ownerName, link: `${siteOrigin()}/confirm/${token}` });
  const sent = await sendMail(email, mail.subject, mail.text, mail.html);
  if (!sent.ok) run("DELETE FROM email_confirms WHERE token_hash = ?", tokenHash);
  return sent;
}

/** Posts the welcome note and email once a desk is open, and returns the notice for the first screen. */
async function finishSignup(userId: number) {
  const owner = one<{ email: string; name: string; provider_id: number }>("SELECT email, name, provider_id FROM users WHERE id = ?", userId);
  const desk = owner ? getProvider(owner.provider_id) : undefined;
  if (!owner || !desk) return "Your desk is open.";
  const chosen = CATALOG[desk.product_plan];
  const term: BillTerm = isBillTerm(desk.billing_term) ? desk.billing_term : "monthly";
  const termLabel = BILL_TERMS.find((item) => item.id === term)?.label ?? "Monthly";
  const planFee = termQuote(chosen.price, term).due;
  const added = getPlatformProfile().gstin ? gstAdded(planFee) : null;
  const fee = added ? `${formatInr(planFee)} + GST ${formatInr(added.tax)}` : formatInr(planFee);
  const welcomeTitle = "Welcome to Zignal Connect";
  const welcomeBody = `Your desk for ${desk.name} is open on ${chosen.label} ${termLabel.toLowerCase()}. The trial runs until ${formatDate(desk.trial_ends)}. The first desk fee of ${fee} is booked for that day. No card is charged during the trial. Add or import your internet plans before you import subscribers. Sign in with ${owner.email} and the password you chose.`;
  try {
    postDeskWelcome(desk.id, welcomeTitle, welcomeBody);
  } catch (error) {
    console.error("desk welcome note", error instanceof Error ? error.message : "failed");
  }
  const welcome = deskWelcomeMail({
    ispName: desk.name,
    ownerName: owner.name,
    email: owner.email,
    plan: `${chosen.label} · ${termLabel}`,
    trialEnds: formatDate(desk.trial_ends),
    fee,
  });
  await sendMail(owner.email, welcome.subject, welcome.text, welcome.html);
  return `${chosen.label} ${termLabel.toLowerCase()} trial runs until ${formatDate(desk.trial_ends)}. You registered ${desk.subscriber_base} subscribers and can add up to ${limitLabel(chosen.customers)} during the trial.`;
}

export async function confirmEmail(formData: FormData) {
  const token = readText(formData, "token");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const row = one<{ id: number; user_id: number; expires_at: number }>("SELECT id, user_id, expires_at FROM email_confirms WHERE token_hash = ?", tokenHash);
  if (!row || row.expires_at < Date.now()) {
    if (row) run("DELETE FROM email_confirms WHERE id = ?", row.id);
    go("/confirm", { error: "That confirmation link has expired or was already used. Ask for a new one below." });
  }
  run("UPDATE users SET email_verified = 1 WHERE id = ?", row.user_id);
  run("DELETE FROM email_confirms WHERE user_id = ?", row.user_id);
  refresh();
  await setSession(row.user_id);
  await finishSignup(row.user_id);
  redirect("/provider?welcome=1");
}

export async function resendConfirmation(formData: FormData) {
  const email = readText(formData, "email").toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) go("/confirm", { error: "Enter the email you signed up with." });
  if (!mailConfigured()) go("/confirm", { error: "Email is not connected on the server yet. Please try again later." });
  // Same answer whether or not the email has a waiting desk, and the same limits as a password reset.
  const ip = await clientIp();
  const ipKey = ip ? `confirm:i:${ip}` : "";
  if (ipKey && isBlocked(ipKey, RESET_PER_IP, HOUR)) go("/confirm", { error: "Too many requests from this connection. Try again in an hour." });
  if (ipKey) addHit(ipKey);
  const emailKey = `confirm:e:${email}`;
  const tooOften = isBlocked(emailKey, RESET_PER_EMAIL, HOUR);
  addHit(emailKey);
  if (tooOften) go("/confirm", { sent: "1" });
  const owner = one<{ id: number; name: string; provider_id: number }>(
    "SELECT id, name, provider_id FROM users WHERE email = ? AND email_verified = 0 AND is_owner = 1",
    email,
  );
  const desk = owner ? one<{ name: string }>("SELECT name FROM providers WHERE id = ?", owner.provider_id) : undefined;
  if (owner && desk) void sendConfirmLink(owner.id, email, desk.name, owner.name).catch(() => undefined);
  go("/confirm", { sent: "1" });
}

function sheetEmail(row: SheetRow) {
  return (row.cells.email ?? "").trim().toLowerCase();
}

function sheetUserId(row: SheetRow) {
  return normalizeUserId(row.cells.userId ?? "");
}

function rowsFor(rows: SheetRow[], userId: string) {
  return rows.filter((row) => sheetUserId(row) === userId);
}

function dated(value: string) {
  if (blankChargeAmount(value)) return "";
  return normalizeDate(value) ?? "invalid";
}

export async function importCustomers(formData: FormData) {
  const session = await requireRole("admin");
  const upload = formData.get("workbook");
  if (!(upload instanceof File) || upload.size === 0) go("/provider/import", { error: "Choose the customer workbook." });
  if (upload.name.toLowerCase().endsWith(".csv") || upload.type.includes("csv")) {
    go("/provider/import", { error: "Customer import is an Excel file with Account, Internet plan, One-time charge, and Discount tabs. Download the template." });
  }
  // Optional: the UPI ID subscribers pay. Left blank, whatever the desk already has is kept.
  const collectUpi = readText(formData, "collect_upi").replace(/\s+/g, "");
  const collectPayee = readText(formData, "collect_payee") || session.brandName;
  if (collectUpi) {
    if (!session.isOwner) go("/provider/import", { error: "Only the owner can set the UPI ID. Leave it blank, or ask the owner to import." });
    if (!UPI_ID.test(collectUpi)) go("/provider/import", { error: "Enter a UPI ID such as harbourfiber@okhdfcbank, or leave it blank." });
    if (collectPayee.length < 2 || collectPayee.length > 60) go("/provider/import", { error: "Enter the payee name shown in the UPI app, 2 to 60 characters." });
  }
  const parsed = await readCustomerWorkbook(Buffer.from(await upload.arrayBuffer()));
  if (!parsed.ok) go("/provider/import", { error: parsed.error });
  if (parsed.accounts.length + parsed.plans.length + parsed.charges.length + parsed.discounts.length === 0) {
    go("/provider/import", { error: "There are no rows to import." });
  }

  const usage = getUsage(session.providerId);
  const paused = trialBlock(usage);
  if (paused) go("/provider/import", { error: paused });
  const plans = many<{ id: number; name: string; price: number }>(
    "SELECT id, name, price FROM plans WHERE provider_id = ? AND listed = 1",
    session.providerId,
  );
  const planByName = new Map(plans.map((plan) => [plan.name.toLowerCase(), plan]));
  const chargeByName = new Map(
    many<{ name: string; kind: string; amount: number; tax_included: number; tax_percent: number }>(
      "SELECT name, kind, amount, tax_included, tax_percent FROM charge_catalogue WHERE provider_id = ?",
      session.providerId,
    ).map((charge) => [charge.name.toLowerCase(), charge]),
  );
  const discountByName = new Map(
    many<{ name: string; applies_to: string; frequency: string; mode: string; value: number }>(
      "SELECT name, applies_to, frequency, mode, value FROM discount_catalogue WHERE provider_id = ?",
      session.providerId,
    ).map((discount) => [discount.name.toLowerCase(), discount]),
  );
  const accountIds = new Set(parsed.accounts.map((row) => sheetUserId(row)).filter(Boolean));
  const seen = new Set<string>();
  const seenEmails = new Set<string>();
  let slots = usage.trial.active ? Number.POSITIVE_INFINITY : usage.overflowSlots;
  const issues: { line: number; message: string }[] = [];
  const changes: { line: number; message: string }[] = [];
  const seenLines = new Map<string, string>();
  const boxed = hasBox(session.providerId);
  let tellNetwork = false;
  let imported = 0;
  let updated = 0;
  let unchanged = 0;
  const today = todayISO();
  const welcomes: number[] = [];
  const db = getDb();
  let batchId = 0;

  type DeskCustomer = {
    customerId: number;
    email: string;
    planId: number;
    planCycle: string;
    billCycle: string;
    installation: string;
    renewal: string;
    billDay: number;
  };

  function findOnDesk(userId: string): DeskCustomer | null {
    const row = one<{
      email: string;
      customer_id: number;
      plan_id: number;
      bill_day: number;
      plan_cycle: string | null;
      bill_cycle: string | null;
      installation_date: string | null;
      renew_date: string | null;
    }>(
      `SELECT lower(u.email) AS email, c.id AS customer_id, c.plan_id, c.plan_cycle, c.bill_cycle, c.installation_date, c.renew_date, c.bill_day
       FROM customers c
       JOIN users u ON u.id = c.user_id
       WHERE u.provider_id = ? AND u.role = 'customer' AND lower(c.user_code) = ?`,
      session.providerId,
      userId,
    );
    if (!row) return null;
    return {
      customerId: row.customer_id,
      email: row.email,
      planId: row.plan_id,
      planCycle: row.plan_cycle || row.bill_cycle || "monthly",
      billCycle: row.bill_cycle || "monthly",
      installation: row.installation_date || today,
      renewal: row.renew_date || "",
      billDay: row.bill_day,
    };
  }

  db.exec("BEGIN");
  try {
    const loose = [
      ["Internet plan", parsed.plans],
      ["One-time charge", parsed.charges],
      ["Discount", parsed.discounts],
    ] as const;
    for (const [label, rows] of loose) {
      for (const row of rows) {
        const userId = sheetUserId(row);
        if (!userId) {
          issues.push({ line: row.line, message: `${label}, row ${row.line}: Add the subscriber's user_id.` });
          continue;
        }
        if (!accountIds.has(userId) && !findOnDesk(userId)) {
          issues.push({
            line: row.line,
            message: `${label}, row ${row.line}: ${userId} is not on this desk. Add an Account row with this user_id to create the subscriber.`,
          });
        }
      }
    }

    const jobs = [...parsed.accounts];
    const queued = new Set(accountIds);
    for (const rows of [parsed.plans, parsed.charges, parsed.discounts]) {
      for (const child of rows) {
        const childId = sheetUserId(child);
        if (!childId || queued.has(childId)) continue;
        if (!findOnDesk(childId)) continue;
        queued.add(childId);
        jobs.push({ line: 0, cells: { userId: childId } });
      }
    }

    for (const row of jobs) {
      const userId = sheetUserId(row);
      const email = sheetEmail(row);
      const name = (row.cells.name ?? "").trim();
      const mobile = (row.cells.mobile ?? "").replace(/\s+/g, "");
      const address = (row.cells.address ?? "").trim();
      const city = (row.cells.city ?? "").trim();
      const pincode = (row.cells.pincode ?? "").replace(/\s+/g, "");
      const notes = (row.cells.notes ?? "").trim();
      const area = (row.cells.area ?? "").trim();
      const billCycle = billCycleFromImport(row.cells.billCycle ?? "");
      const reminders = remindersFromImport(row.cells.reminders ?? "");
      const accountCategory = accountCategoryFromImport(row.cells.accountCategory ?? "");
      const disconnectUnpaid = remindersFromImport(row.cells.disconnectUnpaid ?? "no");
      const invoiceTax = parseChargeTax(row.cells.invoiceTax ?? "");
      const accountInstalled = dated(row.cells.installation ?? "");
      const accountRenewal = dated(row.cells.renewal ?? "");
      const planRows = rowsFor(parsed.plans, userId);
      const chargeRows = rowsFor(parsed.charges, userId);
      const discountRows = rowsFor(parsed.discounts, userId);
      const found = userId && isValidUserId(userId) ? findOnDesk(userId) : null;
      const sameAccount = Boolean(found && (row.line === 0 || !email || found.email === email));
      const existing = sameAccount ? found : null;
      const problems: { line: number; message: string }[] = [];
      const fail = (line: number, message: string) => problems.push({ line, message });

      if (!userId) fail(row.line, `Account, row ${row.line}: user_id is missing. Use one such as ${suggestUserId(session.providerId, name || "user")}.`);
      else if (!isValidUserId(userId)) fail(row.line, `Account, row ${row.line}: user_id ${userId} is not valid. ${USER_ID_RULE}`);
      else if (seen.has(userId)) fail(row.line, `Account, row ${row.line}: user_id ${userId} is already on this file.`);
      else if (found && !sameAccount) {
        fail(row.line, `Account, row ${row.line}: user_id ${userId} is already used by another subscriber. Try ${suggestUserId(session.providerId, userId)}.`);
      } else if (!existing) {
        if (seenEmails.has(email)) fail(row.line, `Account, row ${row.line}: That email is already on this file.`);
        else if (email && one("SELECT id FROM users WHERE lower(email) = ?", email)) fail(row.line, `Account, row ${row.line}: That email is already used.`);
      }
      const lineName = (row.cells.lineName ?? "").trim();
      const person = existing ? getSubscriber(existing.customerId, session.providerId) : undefined;
      if (person?.left_on && planRows.length > 0) fail(row.line, `Account, row ${row.line}: ${person.name} has left, so no plan can be added. Bring them back first.`);
      const account = person && row.line > 0 ? accountUpdate(person, session.providerId, row.cells, allows(session.productPlan, "areas"), dated) : null;
      for (const error of account?.errors ?? []) fail(row.line, `Account, row ${row.line}: ${error}`);
      if (lineName && problems.length === 0) {
        const other = seenLines.get(lineName.toLowerCase());
        if (other) fail(row.line, `Account, row ${row.line}: PPPoE username ${lineName} is already on this file for ${other}.`);
        else seenLines.set(lineName.toLowerCase(), userId);
      }
      if (!existing && problems.length === 0) {
        if (lineName && !LINE_NAME.test(lineName)) fail(row.line, `Account, row ${row.line}: ${LINE_NAME_RULE}`);
        const owner = lineName ? lineNameOwner(session.providerId, lineName) : undefined;
        if (owner) fail(row.line, `Account, row ${row.line}: PPPoE username ${lineName} is already on ${owner.name}.`);
        if (name.length < 2) fail(row.line, `Account, row ${row.line}: Name is missing.`);
        if (!/^\S+@\S+\.\S+$/.test(email)) fail(row.line, `Account, row ${row.line}: Email is not valid.`);
        if (!/^[6-9]\d{9}$/.test(mobile)) fail(row.line, `Account, row ${row.line}: Mobile must be a 10-digit number.`);
        if (address.length < 4 || city.length < 2) fail(row.line, `Account, row ${row.line}: Address and city are required.`);
        if (!/^\d{6}$/.test(pincode)) fail(row.line, `Account, row ${row.line}: PIN code must be 6 digits.`);
        if (billCycle === "invalid") fail(row.line, `Account, row ${row.line}: Bill cycle must be weekly, bi-weekly, monthly, quarterly, bi-annual, or annual.`);
        if (reminders === "invalid") fail(row.line, `Account, row ${row.line}: Send payment reminder must be yes or no.`);
        if (accountCategory === "invalid") fail(row.line, `Account, row ${row.line}: Choose an account category from the list.`);
        if (disconnectUnpaid === "invalid") fail(row.line, `Account, row ${row.line}: Disconnect on non pay must be yes or no.`);
        if (!invoiceTax.ok) fail(row.line, `Account, row ${row.line}: Invoice tax is a percent such as 18, or blank when tax is already included.`);
        if (accountInstalled === "invalid" || accountRenewal === "invalid") fail(row.line, `Account, row ${row.line}: Dates must be YYYY-MM-DD or DD/MM/YYYY.`);
        if (notes.length > 500) fail(row.line, `Account, row ${row.line}: Keep notes under 500 characters.`);
        if (planRows.length === 0) fail(row.line, `Account, row ${row.line}: Add ${userId} on the Internet plan tab. The plan must already be in the catalogue.`);
      }

      const preparedPlans: { planId: number; cycle: string; amount: number; taxIncluded: boolean; taxPercent: number; activation: string; renewal: string }[] = [];
      for (const planRow of planRows) {
        const planName = (planRow.cells.name ?? "").trim();
        const cataloguePlan = planByName.get(planName.toLowerCase());
        const cycleText = (planRow.cells.frequency ?? "").trim();
        const cycleBase = existing ? existing.billCycle : billCycle === "invalid" ? "monthly" : billCycle;
        const cycle = cycleText ? billCycleFromImport(cycleText) : cycleBase;
        const amountBlank = blankChargeAmount(planRow.cells.amount ?? "");
        const amount = amountBlank ? (cataloguePlan && cycle !== "invalid" ? cycleAmount(cataloguePlan.price, cycle) : 0) : wholeUnits(planRow.cells.amount ?? "");
        const tax = parseChargeTax(planRow.cells.tax ?? "");
        const activation = dated(planRow.cells.activation ?? "");
        const renewal = dated(planRow.cells.renewal ?? "");
        if (!cataloguePlan) fail(planRow.line, `Internet plan, row ${planRow.line}: No catalogue plan named "${planName}". Add it on the Catalogue page first.`);
        else if (cycle === "invalid") fail(planRow.line, `Internet plan, row ${planRow.line}: Frequency must be weekly, bi-weekly, monthly, quarterly, bi-annual, or annual.`);
        else if (!amount) fail(planRow.line, `Internet plan, row ${planRow.line}: Amount is whole rupees. Leave it blank to use the catalogue price.`);
        else if (!tax.ok) fail(planRow.line, `Internet plan, row ${planRow.line}: Tax is a percent such as 18, or blank when tax is already included.`);
        else if (activation === "invalid" || renewal === "invalid") fail(planRow.line, `Internet plan, row ${planRow.line}: Dates must be YYYY-MM-DD or DD/MM/YYYY.`);
        else {
          const start = activation || (accountInstalled !== "invalid" ? accountInstalled : "") || existing?.installation || today;
          // The account's renewal date belongs to its main plan. An extra plan on another cycle has its own.
          const first = preparedPlans[0];
          const bill = existing ? { renews: existing.renewal, cycle: existing.planCycle, day: existing.billDay } : first && { renews: first.renewal, cycle: first.cycle, day: billDay(first.renewal, first.activation) };
          const shared = !bill || bill.cycle === cycle ? (accountRenewal !== "invalid" ? accountRenewal : "") : "";
          const typedRenewal = renewal || shared;
          preparedPlans.push({
            planId: cataloguePlan.id,
            cycle,
            amount,
            taxIncluded: tax.taxIncluded,
            taxPercent: tax.taxPercent,
            activation: start,
            renewal: typedRenewal || (bill ? firstRenewal(start, cycle, bill) : renewalAfterInstallation(start, cycle)),
          });
        }
      }

      const preparedCharges: { kind: string; label: string; amount: number; taxIncluded: number; taxPercent: number; activation: string }[] = [];
      for (const chargeRow of chargeRows) {
        const chargeName = (chargeRow.cells.name ?? "").trim();
        const catalogueCharge = chargeByName.get(chargeName.toLowerCase());
        const amountBlank = blankChargeAmount(chargeRow.cells.amount ?? "");
        const amount = amountBlank ? catalogueCharge?.amount ?? 0 : wholeUnits(chargeRow.cells.amount ?? "");
        const taxBlank = blankChargeAmount(chargeRow.cells.tax ?? "");
        const tax = taxBlank ? null : parseChargeTax(chargeRow.cells.tax ?? "");
        const activation = dated(chargeRow.cells.activation ?? "");
        if (!catalogueCharge) fail(chargeRow.line, `One-time charge, row ${chargeRow.line}: No catalogue charge named "${chargeName}". Add it on the Catalogue page first.`);
        else if (!["router", "installation", "service", "other"].includes(catalogueCharge.kind)) fail(chargeRow.line, `One-time charge, row ${chargeRow.line}: That catalogue charge has no type.`);
        else if (!amount) fail(chargeRow.line, `One-time charge, row ${chargeRow.line}: Amount is whole rupees. Leave it blank to use the catalogue amount.`);
        else if (tax && !tax.ok) fail(chargeRow.line, `One-time charge, row ${chargeRow.line}: Tax is a percent such as 18, or blank to use the catalogue tax.`);
        else if (activation === "invalid") fail(chargeRow.line, `One-time charge, row ${chargeRow.line}: Activation date must be YYYY-MM-DD or DD/MM/YYYY.`);
        else preparedCharges.push({
          kind: catalogueCharge.kind,
          label: catalogueCharge.name,
          amount,
          taxIncluded: tax ? (tax.taxIncluded ? 1 : 0) : catalogueCharge.tax_included,
          taxPercent: tax ? tax.taxPercent : catalogueCharge.tax_percent,
          activation: activation || (accountInstalled !== "invalid" ? accountInstalled : "") || existing?.installation || today,
        });
      }

      const preparedDiscounts: { name: string; appliesTo: string; mode: string; frequency: string; value: number }[] = [];
      for (const discountRow of discountRows) {
        const discountName = (discountRow.cells.name ?? "").trim();
        const catalogueDiscount = discountByName.get(discountName.toLowerCase());
        if (!catalogueDiscount) {
          fail(discountRow.line, `Discount, row ${discountRow.line}: No catalogue discount named "${discountName}". Add it on the Catalogue page first.`);
          continue;
        }
        if (catalogueDiscount.applies_to.startsWith("plan:") && !plans.some((plan) => `plan:${plan.id}` === catalogueDiscount.applies_to)) {
          fail(discountRow.line, `Discount, row ${discountRow.line}: ${catalogueDiscount.name} applies to a plan that is no longer on the catalogue.`);
          continue;
        }
        preparedDiscounts.push({
          name: catalogueDiscount.name,
          appliesTo: catalogueDiscount.applies_to,
          mode: catalogueDiscount.mode,
          frequency: catalogueDiscount.frequency === "once" ? "once" : "recurring",
          value: catalogueDiscount.value,
        });
      }

      const main = preparedPlans[0];
      const installationDate = main?.activation || (accountInstalled !== "invalid" ? accountInstalled : "") || today;
      const renewDate = main?.renewal || (accountRenewal !== "invalid" ? accountRenewal : "");
      if (!existing && installationDate && renewDate && renewDate < installationDate) {
        fail(row.line, `Account, row ${row.line}: The renewal date is on or after the activation date.`);
      }
      if (!existing && slots <= 0 && problems.length === 0) {
        fail(row.line, `Account, row ${row.line}: ${usage.catalog.label} includes ${limitLabel(usage.customerCap)} subscribers, with overflow up to ${limitLabel(usage.overflowCap)}. Upgrade to import the rest.`);
      }
      if (problems.length > 0) {
        issues.push(...problems);
        if (userId) seen.add(userId);
        continue;
      }

      if (existing) {
        const before = billingSnapshot(existing.customerId);
        const done = [...(account?.update.changed ?? [])];
        if (person && account && done.length > 0) {
          saveAccountUpdate(person, account.update);
          const next = account.update.values.line_name;
          // A line that is off here was never turned off on the network without a username. A new username replaces one that was told.
          if (boxed && next !== person.line_name && (person.status !== "active" || person.line_name)) {
            keepLineError({ id: person.id, line_name: next }, person.status === "active", "The username came from an import and the network has not been told yet.");
            tellNetwork = true;
          }
        }
        const heldPlans = new Set(
          many<{ plan_id: number; bill_cycle: string }>(
            "SELECT plan_id, bill_cycle FROM customer_extra_plans WHERE customer_id = ?",
            existing.customerId,
          ).map((line) => `${line.plan_id}:${line.bill_cycle}`),
        );
        heldPlans.add(`${existing.planId}:${existing.planCycle}`);
        const heldCharges = new Set(
          many<{ label: string }>("SELECT label FROM customer_charges WHERE customer_id = ?", existing.customerId).map((line) => line.label.toLowerCase()),
        );
        const heldDiscounts = new Set(
          many<{ name: string }>("SELECT name FROM customer_discounts WHERE customer_id = ?", existing.customerId).map((line) => line.name.toLowerCase()),
        );
        for (const extra of preparedPlans) {
          const key = `${extra.planId}:${extra.cycle}`;
          if (heldPlans.has(key)) continue;
          run(
            "INSERT INTO customer_extra_plans (customer_id, plan_id, bill_cycle, amount, tax_included, tax_percent, label, activated_on, renews_on) VALUES (?, ?, ?, ?, ?, ?, '', ?, ?)",
            existing.customerId,
            extra.planId,
            extra.cycle,
            extra.amount,
            extra.taxIncluded ? 1 : 0,
            extra.taxPercent,
            extra.activation || existing.installation,
            extra.renewal || existing.renewal,
          );
          heldPlans.add(key);
          done.push(`Internet plan ${plans.find((plan) => plan.id === extra.planId)?.name ?? ""} added`);
        }
        for (const charge of preparedCharges) {
          if (heldCharges.has(charge.label.toLowerCase())) continue;
          run(
            "INSERT INTO customer_charges (customer_id, kind, label, frequency, bill_cycle, amount, tax_included, tax_percent, activated_on) VALUES (?, ?, ?, 'once', '', ?, ?, ?, ?)",
            existing.customerId,
            charge.kind,
            charge.label,
            charge.amount,
            charge.taxIncluded,
            charge.taxPercent,
            charge.activation,
          );
          heldCharges.add(charge.label.toLowerCase());
          done.push(`Charge ${charge.label} added`);
        }
        for (const discount of preparedDiscounts) {
          if (heldDiscounts.has(discount.name.toLowerCase())) continue;
          run(
            "INSERT INTO customer_discounts (customer_id, name, applies_to, mode, frequency, value) VALUES (?, ?, ?, ?, ?, ?)",
            existing.customerId,
            discount.name,
            discount.appliesTo,
            discount.mode,
            discount.frequency,
            discount.value,
          );
          heldDiscounts.add(discount.name.toLowerCase());
          done.push(`Discount ${discount.name} added`);
        }
        recordBillingChanges(existing.customerId, before, `${session.name} (import)`);
        seen.add(userId);
        const kept = account?.update.kept ?? [];
        const line = row.line || Math.min(...[...planRows, ...chargeRows, ...discountRows].map((child) => child.line));
        if (done.length > 0 || kept.length > 0) {
          const keptNote = kept.length > 0 ? ` Different in the file but not changed: ${kept.join(", ")}. Change those on the subscriber's page.` : "";
          changes.push({ line, message: `${person?.name ?? userId} (${userId}): ${done.length > 0 ? done.join("; ") : "Nothing changed"}.${keptNote}` });
        }
        if (done.length > 0) updated += 1;
        else unchanged += 1;
        continue;
      }

      if (!main || !invoiceTax.ok || billCycle === "invalid" || reminders === "invalid" || accountCategory === "invalid" || disconnectUnpaid === "invalid") continue;

      const user = run(
        "INSERT INTO users (email, password_hash, role, name, created_at, provider_id, is_owner) VALUES (?, ?, 'customer', ?, ?, ?, 0)",
        email,
        // No password opens the account until the welcome email goes out with one.
        "",
        name,
        nowStamp(),
        session.providerId,
      );
      const customer = run(
        `INSERT INTO customers
          (user_id, user_code, mobile, address, city, pincode, status, plan_id, renew_date, installation_date, notes, area, bill_cycle, reminders, account_category, disconnect_unpaid,
           plan_frequency, plan_tax_included, plan_tax_percent, invoice_tax_included, invoice_tax_percent, plan_amount, plan_cycle, plan_label, line_name)
         VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'recurring', ?, ?, ?, ?, ?, ?, '', ?)`,
        Number(user.lastInsertRowid),
        userId,
        mobile,
        address,
        city,
        pincode,
        main.planId,
        renewDate,
        installationDate,
        notes.slice(0, 500),
        allows(session.productPlan, "areas") ? area.slice(0, 80) : "",
        main.cycle,
        reminders ? 1 : 0,
        accountCategory,
        disconnectUnpaid ? 1 : 0,
        main.taxIncluded ? 1 : 0,
        main.taxPercent,
        invoiceTax.taxIncluded ? 1 : 0,
        invoiceTax.taxPercent,
        main.amount,
        main.cycle,
        lineName,
      );
      leaveOverdueLineOn(Number(customer.lastInsertRowid));
      const placedPlans = new Set([`${main.planId}:${main.cycle}`]);
      for (const extra of preparedPlans.slice(1)) {
        const key = `${extra.planId}:${extra.cycle}`;
        if (placedPlans.has(key)) continue;
        run(
          "INSERT INTO customer_extra_plans (customer_id, plan_id, bill_cycle, amount, tax_included, tax_percent, label, activated_on, renews_on) VALUES (?, ?, ?, ?, ?, ?, '', ?, ?)",
          Number(customer.lastInsertRowid),
          extra.planId,
          extra.cycle,
          extra.amount,
          extra.taxIncluded ? 1 : 0,
          extra.taxPercent,
          extra.activation || installationDate,
          extra.renewal || renewDate,
        );
        placedPlans.add(key);
      }
      const placedCharges = new Set<string>();
      for (const charge of preparedCharges) {
        const key = charge.label.toLowerCase();
        if (placedCharges.has(key)) continue;
        run(
          "INSERT INTO customer_charges (customer_id, kind, label, frequency, bill_cycle, amount, tax_included, tax_percent, activated_on) VALUES (?, ?, ?, 'once', '', ?, ?, ?, ?)",
          Number(customer.lastInsertRowid),
          charge.kind,
          charge.label,
          charge.amount,
          charge.taxIncluded,
          charge.taxPercent,
          charge.activation,
        );
        placedCharges.add(key);
      }
      const placedDiscounts = new Set<string>();
      for (const discount of preparedDiscounts) {
        const key = discount.name.toLowerCase();
        if (placedDiscounts.has(key)) continue;
        run(
          "INSERT INTO customer_discounts (customer_id, name, applies_to, mode, frequency, value) VALUES (?, ?, ?, ?, ?, ?)",
          Number(customer.lastInsertRowid),
          discount.name,
          discount.appliesTo,
          discount.mode,
          discount.frequency,
          discount.value,
        );
        placedDiscounts.add(key);
      }
      postOnboardingMessage(Number(customer.lastInsertRowid), session.providerId);
      welcomes.push(Number(user.lastInsertRowid));
      seen.add(userId);
      seenEmails.add(email);
      imported += 1;
      slots -= 1;
    }
    const batch = run(
      "INSERT INTO import_batches (provider_id, created_at, imported, updated, skipped, kind) VALUES (?, ?, ?, ?, ?, 'customers')",
      session.providerId,
      nowStamp(),
      imported,
      updated,
      issues.length,
    );
    batchId = Number(batch.lastInsertRowid);
    for (const userId of welcomes) queueWelcome(userId, session.providerId, batchId);
    for (const issue of issues) {
      run("INSERT INTO import_issues (batch_id, line, message) VALUES (?, ?, ?)", batchId, issue.line, issue.message);
    }
    for (const change of changes) {
      run("INSERT INTO import_issues (batch_id, line, message, kind) VALUES (?, ?, ?, 'change')", batchId, change.line, change.message);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  if (tellNetwork) await retryLines({ providerId: session.providerId });
  if (welcomes.length > 0) startWelcomes();
  if (imported > 0) syncDeskOverflow(session.providerId);
  if (collectUpi) run("UPDATE providers SET collect_upi = ?, collect_payee = ? WHERE id = ?", collectUpi, collectPayee, session.providerId);
  refresh();
  revalidatePath("/subscriber/pay");
  const after = getUsage(session.providerId);
  const upgradeNote =
    after.trial.active && after.customers > after.overflowCap
      ? ` ${after.catalog.label} holds ${limitLabel(after.customerCap)} subscribers and will not cover this book of ${after.customers}. Upgrade to ${planForBook(after.customers)}. The trial keeps every subscriber until ${formatDate(after.trial.ends)}.`
      : "";
  const upiNote = collectUpi ? ` UPI ${collectUpi} saved. Subscribers now see its QR code on their Pay page.` : "";
  const summary = [`Imported ${imported}`, ...(updated ? [`Updated ${updated}`] : []), ...(unchanged ? [`${unchanged} already up to date`] : []), `Skipped ${issues.length}`].join(". ");
  const welcomeNote =
    welcomes.length === 0
      ? ""
      : mailConfigured()
        ? " A welcome email with a private password is on its way to each new subscriber. This page shows who has not got theirs."
        : " Email is not connected yet, so the welcome emails are waiting.";
  go("/provider/import", {
    notice: `${summary}.${upiNote}${welcomeNote}${upgradeNote}`,
    batch: String(batchId),
  });
}

/** "Send again" for everybody on this desk whose welcome email did not get through. */
export async function resendWelcomes() {
  const session = await requireRole("admin");
  if (!mailConfigured()) go("/provider/import", { error: "Email is not connected yet, so no welcome email can be sent." });
  const count = retryWelcomes({ providerId: session.providerId });
  startWelcomes();
  refresh();
  go("/provider/import", { notice: count > 0 ? "The missing welcome emails are being sent again. Open this page again in a few minutes to see the result." : "No welcome email is missing." });
}

export async function importPayments(formData: FormData) {
  const session = await requireRole("admin");
  const upload = formData.get("workbook");
  if (!(upload instanceof File) || upload.size === 0) go("/provider/payments", { error: "Choose the payment workbook." });
  if (upload.name.toLowerCase().endsWith(".csv") || upload.type.includes("csv")) {
    go("/provider/payments", { error: "Payment import is an Excel file. Download the template." });
  }
  const parsed = await readPaymentWorkbook(Buffer.from(await upload.arrayBuffer()));
  if (!parsed.ok) go("/provider/payments", { error: parsed.error });
  if (parsed.rows.length === 0) go("/provider/payments", { error: "There are no payment rows to import." });

  const { batchId, imported, held, skipped, turnedOn } = importPaymentRows(session.providerId, session.name, parsed.rows);

  let networkMisses = 0;
  let missesInARow = 0;
  for (const customerId of turnedOn) {
    const person = getSubscriber(customerId, session.providerId);
    if (!person) continue;
    if (missesInARow >= MISS_LIMIT && person.line_name) {
      // The box is down. The rest is left to the hourly run, so the import does not wait for each line.
      keepLineError(person, true, "The network box did not answer for other lines, so this line was not tried.");
      networkMisses += 1;
      continue;
    }
    const line = await syncNetworkLine(session.providerId, person, true, { quietIfIdle: true });
    const missed = line.state === "error";
    missesInARow = missed && person.line_name ? missesInARow + 1 : 0;
    if (missed) networkMisses += 1;
  }
  refresh();
  const networkNote = networkMisses ? ` ${networkMisses} line${networkMisses === 1 ? "" : "s"} not on yet on the network.` : "";
  go("/provider/payments", {
    notice: `Recorded ${imported}. Skipped ${skipped}.${held ? ` ${held} ${held === 1 ? "row waits" : "rows wait"} for your answer below.` : ""}${networkNote}`,
    batch: String(batchId),
  });
}

/** Records a row the import held back, after somebody at the desk has read why. */
export async function recordHeldPayment(formData: FormData) {
  const session = await requireRole("admin");
  const done = recordHeld(session.providerId, Number(formData.get("held_id")), readText(formData, "token"), session.name);
  if (!done.ok) {
    refresh();
    go("/provider/payments", { error: done.error });
  }
  const line = done.kind === "full" && done.person.status !== "active" && !done.person.left_on ? await syncNetworkLine(session.providerId, done.person, true, { quietIfIdle: true }) : null;
  const still = line?.state === "error" ? ` The line is not on yet. ${line.detail}` : "";
  refresh();
  go("/provider/payments", { notice: `${formatInr(done.amount)} from ${done.person.name} recorded.${still}` });
}

export async function skipHeldPayments(formData: FormData) {
  const session = await requireRole("admin");
  const upTo = Number(formData.get("up_to") || 0);
  const count = skipHeld(session.providerId, session.name, upTo ? { upTo } : { id: Number(formData.get("held_id")) });
  refresh();
  go("/provider/payments", count > 0 ? { notice: `${count} ${count === 1 ? "row" : "rows"} skipped. Nothing was recorded for ${count === 1 ? "it" : "them"}.` } : { error: "That row was already answered." });
}

export async function importPlans(formData: FormData) {
  const session = await requireRole("admin");
  const parsed = parsePlanCsv(readText(formData, "csv"));
  if (parsed.error) go("/provider/plans", { error: parsed.error });
  if (parsed.rows.length === 0) go("/provider/plans", { error: "There are no plan rows in that file." });

  const existing = many<{ name: string }>("SELECT name FROM plans WHERE provider_id = ?", session.providerId);
  const names = new Set(existing.map((plan) => plan.name.toLowerCase()));
  const issues: { line: number; message: string }[] = [];
  let imported = 0;
  const db = getDb();
  let batchId = 0;

  db.exec("BEGIN");
  try {
    for (const row of parsed.rows) {
      const speed = wholeUnits(row.speed);
      const price = wholeUnits(row.price);
      const name = row.name.trim();
      let message = "";
      if (name.length < 2) message = "Name is missing.";
      else if (names.has(name.toLowerCase())) message = "A plan with that name already exists.";
      else if (!speed) message = "Speed must be a whole number of Mbps.";
      else if (!price) message = "Price must be a whole number of rupees.";
      else if (row.description.trim().length < 8) message = "Add a short description of who the plan is for.";
      if (message) {
        issues.push({ line: row.line, message });
        continue;
      }
      run(
        "INSERT INTO plans (provider_id, name, speed_mbps, price, data_cap, description) VALUES (?, ?, ?, ?, ?, ?)",
        session.providerId,
        name,
        speed,
        price,
        row.data.trim() || "Unlimited",
        row.description.trim(),
      );
      names.add(name.toLowerCase());
      imported += 1;
    }
    const batch = run(
      "INSERT INTO import_batches (provider_id, created_at, imported, skipped, kind) VALUES (?, ?, ?, ?, 'plans')",
      session.providerId,
      nowStamp(),
      imported,
      issues.length,
    );
    batchId = Number(batch.lastInsertRowid);
    for (const issue of issues) {
      run("INSERT INTO import_issues (batch_id, line, message) VALUES (?, ?, ?)", batchId, issue.line, issue.message);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  refresh();
  go("/provider/plans", {
    notice: `Added ${imported}. Skipped ${issues.length}.`,
    batch: String(batchId),
  });
}

const CHARGE_KIND_IMPORT: Record<string, "router" | "installation" | "service" | "other"> = {
  router: "router",
  "router charge": "router",
  installation: "installation",
  "installation charge": "installation",
  service: "service",
  "service charge": "service",
  other: "other",
  "other charge": "other",
};

function catalogueTab(formData: FormData) {
  const tab = readText(formData, "tab");
  return tab === "charge" || tab === "discount" ? tab : "plan";
}

export async function saveChargeCatalogue(formData: FormData) {
  const session = await requireRole("admin");
  const id = Number(formData.get("charge_id") || 0);
  const back = { tab: "charge", ...(id ? { edit: String(id) } : {}) };
  const name = readText(formData, "name");
  const kind = CHARGE_KIND_IMPORT[readText(formData, "kind").toLowerCase()];
  const amount = Number(formData.get("amount"));
  const tax = readBillTax(String(formData.get("tax") ?? "included"), String(formData.get("tax_percent") ?? ""));
  let code = (readText(formData, "code") || "").toUpperCase();
  if (name.length < 2 || name.length > 40) go("/provider/plans", { ...back, error: "Name the one-time charge in a few words." });
  if (!kind) go("/provider/plans", { ...back, error: "Choose Router, Installation, Service, or Other." });
  if (!Number.isInteger(amount) || amount <= 0) go("/provider/plans", { ...back, error: "Enter the amount in whole rupees." });
  if (!tax.ok) go("/provider/plans", { ...back, error: "Tax is a percent such as 18, or included." });
  const clash = one<{ id: number }>(
    "SELECT id FROM charge_catalogue WHERE provider_id = ? AND name = ? AND id != ?",
    session.providerId,
    name,
    id,
  );
  if (clash) go("/provider/plans", { ...back, error: "A one-time charge with that name already exists." });
  if (!code) {
    code = nextFreeCatalogueCode(session.providerId, "NRC");
  } else if (!/^NRC\d{3,}$/.test(code)) {
    go("/provider/plans", { ...back, error: `Code ${code} is invalid. One-time charges must start with NRC and have at least 3 digits, like NRC001.` });
  } else if (codeTaken(session.providerId, code, "charge_catalogue", id)) {
    const suggestion = nextFreeCatalogueCode(session.providerId, "NRC");
    go("/provider/plans", { ...back, error: `Code ${code} is already in use. Try ${suggestion}.` });
  }
  if (id) {
    if (!one("SELECT id FROM charge_catalogue WHERE id = ? AND provider_id = ?", id, session.providerId)) {
      go("/provider/plans", { tab: "charge", error: "That one-time charge was not found." });
    }
    run(
      "UPDATE charge_catalogue SET name = ?, kind = ?, amount = ?, tax_included = ?, tax_percent = ?, code = ? WHERE id = ? AND provider_id = ?",
      name,
      kind,
      amount,
      tax.taxIncluded ? 1 : 0,
      tax.taxPercent,
      code,
      id,
      session.providerId,
    );
  } else {
    run(
      "INSERT INTO charge_catalogue (provider_id, name, kind, amount, tax_included, tax_percent, code) VALUES (?, ?, ?, ?, ?, ?, ?)",
      session.providerId,
      name,
      kind,
      amount,
      tax.taxIncluded ? 1 : 0,
      tax.taxPercent,
      code,
    );
  }
  refresh();
  go("/provider/plans", { tab: "charge", notice: id ? "One-time charge updated." : "One-time charge added to the catalogue." });
}

export async function saveDiscountCatalogue(formData: FormData) {
  const session = await requireRole("admin");
  const id = Number(formData.get("discount_id") || 0);
  const back = { tab: "discount", ...(id ? { edit: String(id) } : {}) };
  const name = readText(formData, "name");
  const applies = readText(formData, "applies_to");
  const oneTime = applies === "router" || applies === "installation" || applies === "service";
  const frequency = oneTime ? "once" : readText(formData, "frequency");
  const mode = readText(formData, "mode");
  const value = Number(formData.get("value"));
  const online = readText(formData, "online") === "1" ? 1 : 0;
  let code = (readText(formData, "code") || "").toUpperCase();
  const planId = applies.startsWith("plan:") ? Number(applies.slice(5)) : 0;
  if (name.length < 2 || name.length > 40) go("/provider/plans", { ...back, error: "Name the promo or discount in a few words." });
  if (planId) {
    if (!one("SELECT id FROM plans WHERE id = ? AND provider_id = ?", planId, session.providerId)) {
      go("/provider/plans", { ...back, error: "Choose an internet plan that is still on the catalogue." });
    }
  } else if (!["router", "installation", "service", "invoice"].includes(applies)) {
    go("/provider/plans", { ...back, error: "Choose what the discount applies to." });
  }
  if (frequency !== "once" && frequency !== "recurring") {
    go("/provider/plans", { ...back, error: "Choose one time, or always with the internet plan." });
  }
  if (mode !== "amount" && mode !== "percent") go("/provider/plans", { ...back, error: "Choose an amount or a percent." });
  if (!Number.isInteger(value) || value <= 0 || (mode === "percent" && value > 100)) {
    go("/provider/plans", { ...back, error: "Enter a whole number of rupees, or a percent up to 100." });
  }
  const clash = one<{ id: number }>(
    "SELECT id FROM discount_catalogue WHERE provider_id = ? AND name = ? AND id != ?",
    session.providerId,
    name,
    id,
  );
  if (clash) go("/provider/plans", { ...back, error: "A promo or discount with that name already exists." });
  if (online && one("SELECT id FROM discount_catalogue WHERE provider_id = ? AND lower(name) = lower(?) AND online = 1 AND id != ?", session.providerId, name, id)) {
    go("/provider/plans", { ...back, error: "Subscribers can already use a promo code with that name. Capital letters make no difference." });
  }
  if (!code) {
    code = nextFreeCatalogueCode(session.providerId, "DSC");
  } else if (!/^DSC\d{3,}$/.test(code)) {
    go("/provider/plans", { ...back, error: `Code ${code} is invalid. Discounts must start with DSC and have at least 3 digits, like DSC001.` });
  } else if (codeTaken(session.providerId, code, "discount_catalogue", id)) {
    const suggestion = nextFreeCatalogueCode(session.providerId, "DSC");
    go("/provider/plans", { ...back, error: `Code ${code} is already in use. Try ${suggestion}.` });
  }
  if (id) {
    if (!one("SELECT id FROM discount_catalogue WHERE id = ? AND provider_id = ?", id, session.providerId)) {
      go("/provider/plans", { tab: "discount", error: "That promo or discount was not found." });
    }
    run(
      "UPDATE discount_catalogue SET name = ?, applies_to = ?, frequency = ?, mode = ?, value = ?, code = ?, online = ? WHERE id = ? AND provider_id = ?",
      name,
      applies,
      frequency,
      mode,
      value,
      code,
      online,
      id,
      session.providerId,
    );
  } else {
    run(
      "INSERT INTO discount_catalogue (provider_id, name, applies_to, frequency, mode, value, code, online) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      session.providerId,
      name,
      applies,
      frequency,
      mode,
      value,
      code,
      online,
    );
  }
  refresh();
  go("/provider/plans", { tab: "discount", notice: id ? "Promo or discount updated." : "Promo or discount added to the catalogue." });
}

function discountAppliesFromImport(value: string, plans: Map<string, number>) {
  const key = value.trim().toLowerCase();
  const fixed: Record<string, string> = {
    router: "router",
    "router charge": "router",
    installation: "installation",
    "installation charge": "installation",
    service: "service",
    "service charge": "service",
    invoice: "invoice",
    "full invoice": "invoice",
  };
  if (fixed[key]) return fixed[key];
  const planId = plans.get(key);
  return planId ? `plan:${planId}` : "";
}

function discountModeFromImport(value: string) {
  const key = value.trim().toLowerCase().replace(/\s+/g, "");
  if (["amount", "rupee", "rupees", "rs", "₹"].includes(key)) return "amount";
  if (["percent", "percentage", "%", "%age", "pct"].includes(key)) return "percent";
  return "";
}

function discountTimingFromImport(value: string, applies: string) {
  const locked = applies === "router" || applies === "installation" || applies === "service";
  const key = value.trim().toLowerCase();
  if (!key || key === "null" || key === "na" || key === "n/a") return locked ? "once" : "recurring";
  if (["once", "one-time", "one time", "onetime"].includes(key)) return "once";
  if (["recurring", "always", "always with internet plan", "always with plan"].includes(key)) return locked ? "invalid" : "recurring";
  return "invalid";
}

export async function importCatalogue(formData: FormData) {
  const session = await requireRole("admin");
  const upload = formData.get("workbook");
  const pasted = readText(formData, "csv");
  let plans: SheetRow[] = [];
  let charges: SheetRow[] = [];
  let discounts: SheetRow[] = [];

  if (upload instanceof File && upload.size > 0) {
    const bytes = Buffer.from(await upload.arrayBuffer());
    const csv = upload.name.toLowerCase().endsWith(".csv") || upload.type.includes("csv");
    if (csv) {
      const parsed = parsePlanCsv(bytes.toString("utf8"));
      if (parsed.error) go("/provider/plans", { error: parsed.error });
      plans = parsed.rows.map((row) => ({
        line: row.line,
        cells: { name: row.name, speed: row.speed, price: row.price, data: row.data, description: row.description },
      }));
    } else {
      const parsed = await readCatalogueWorkbook(bytes);
      if (!parsed.ok) go("/provider/plans", { error: parsed.error });
      plans = parsed.plans;
      charges = parsed.charges;
      discounts = parsed.discounts;
    }
  } else if (pasted) {
    const parsed = parsePlanCsv(pasted);
    if (parsed.error) go("/provider/plans", { error: parsed.error });
    plans = parsed.rows.map((row) => ({
      line: row.line,
      cells: { name: row.name, speed: row.speed, price: row.price, data: row.data, description: row.description },
    }));
  } else {
    go("/provider/plans", { error: "Choose the catalogue spreadsheet, or paste a plan CSV." });
  }

  if (plans.length + charges.length + discounts.length === 0) {
    go("/provider/plans", { error: "The file has no rows to import." });
  }

  const planNames = new Set(many<{ name: string }>("SELECT name FROM plans WHERE provider_id = ?", session.providerId).map((plan) => plan.name.toLowerCase()));
  const chargeNames = new Set(many<{ name: string }>("SELECT name FROM charge_catalogue WHERE provider_id = ?", session.providerId).map((item) => item.name.toLowerCase()));
  const discountNames = new Set(many<{ name: string }>("SELECT name FROM discount_catalogue WHERE provider_id = ?", session.providerId).map((item) => item.name.toLowerCase()));
  const planIds = new Map(many<{ id: number; name: string }>("SELECT id, name FROM plans WHERE provider_id = ?", session.providerId).map((plan) => [plan.name.toLowerCase(), plan.id]));
  const issues: { line: number; message: string }[] = [];
  let imported = 0;
  const db = getDb();
  let batchId = 0;

  db.exec("BEGIN");
  try {
    for (const row of plans) {
      const name = row.cells.name.trim();
      const speed = wholeUnits(row.cells.speed);
      const price = wholeUnits(row.cells.price);
      let code = (row.cells.code ?? "").trim().toUpperCase();
      let message = "";
      if (name.length < 2) message = "Name is missing.";
      else if (planNames.has(name.toLowerCase())) message = "A plan with that name already exists.";
      else if (!speed) message = "Speed must be a whole number of Mbps.";
      else if (!price) message = "Price must be a whole number of rupees.";
      else if ((row.cells.description ?? "").trim().length < 8) message = "Add a short description of who the plan is for.";
      if (!code) {
        code = nextFreeCatalogueCode(session.providerId, "RC");
      } else if (!/^RC\d{3,}$/.test(code)) {
        message = `Code ${code} is invalid. Plans must start with RC and have at least 3 digits, like RC001.`;
      } else if (codeTaken(session.providerId, code, "plans")) {
        const suggestion = nextFreeCatalogueCode(session.providerId, "RC");
        message = `Code ${code} is already in use. Try ${suggestion}.`;
      }
      if (message) {
        issues.push({ line: row.line, message: `Internet Plan, row ${row.line}: ${message}` });
        continue;
      }
      const inserted = run(
        "INSERT INTO plans (provider_id, name, speed_mbps, price, data_cap, description, code) VALUES (?, ?, ?, ?, ?, ?, ?)",
        session.providerId,
        name,
        speed,
        price,
        (row.cells.data ?? "").trim() || "Unlimited",
        row.cells.description.trim(),
        code,
      );
      planNames.add(name.toLowerCase());
      planIds.set(name.toLowerCase(), Number(inserted.lastInsertRowid));
      imported += 1;
    }
    for (const row of charges) {
      const name = row.cells.name.trim();
      const kind = CHARGE_KIND_IMPORT[row.cells.type.trim().toLowerCase()];
      const amount = wholeUnits(row.cells.amount);
      const tax = parseChargeTax(row.cells.tax ?? "");
      let code = (row.cells.code ?? "").trim().toUpperCase();
      let message = "";
      if (name.length < 2 || name.length > 40) message = "Name the one-time charge in a few words.";
      else if (chargeNames.has(name.toLowerCase())) message = "A one-time charge with that name already exists.";
      else if (!kind) message = "Type must be router, installation, service, or other.";
      else if (!amount) message = "Amount must be a whole number of rupees.";
      else if (!tax.ok) message = "Tax is a percent such as 18, or blank when the amount already includes tax.";
      if (!code) {
        code = nextFreeCatalogueCode(session.providerId, "NRC");
      } else if (!/^NRC\d{3,}$/.test(code)) {
        message = `Code ${code} is invalid. One-time charges must start with NRC and have at least 3 digits, like NRC001.`;
      } else if (codeTaken(session.providerId, code, "charge_catalogue")) {
        const suggestion = nextFreeCatalogueCode(session.providerId, "NRC");
        message = `Code ${code} is already in use. Try ${suggestion}.`;
      }
      if (message) {
        issues.push({ line: row.line, message: `One-time charge, row ${row.line}: ${message}` });
        continue;
      }
      run(
        "INSERT INTO charge_catalogue (provider_id, name, kind, amount, tax_included, tax_percent, code) VALUES (?, ?, ?, ?, ?, ?, ?)",
        session.providerId,
        name,
        kind,
        amount,
        tax.ok && !tax.taxIncluded ? 0 : 1,
        tax.ok ? tax.taxPercent : 0,
        code,
      );
      chargeNames.add(name.toLowerCase());
      imported += 1;
    }
    for (const row of discounts) {
      const name = row.cells.name.trim();
      const applies = discountAppliesFromImport(row.cells.applies, planIds);
      const timing = applies ? discountTimingFromImport(row.cells.frequency ?? "", applies) : "invalid";
      const mode = discountModeFromImport(row.cells.mode);
      const value = wholeUnits(String(row.cells.value).replace(/%/g, ""));
      let code = (row.cells.code ?? "").trim().toUpperCase();
      let message = "";
      if (name.length < 2 || name.length > 40) message = "Name the promo or discount in a few words.";
      else if (discountNames.has(name.toLowerCase())) message = "A promo or discount with that name already exists.";
      else if (!applies) message = "Applies to an internet plan, router, installation, service, or the full invoice.";
      else if (timing === "invalid") message = "Frequency is one time, or always with the internet plan. A one-time charge can only take a one-time discount.";
      else if (!mode) message = "Mode is amount or percent.";
      else if (!value || (mode === "percent" && value > 100)) message = "Value is a whole number of rupees, or a percent up to 100.";
      if (!code) {
        code = nextFreeCatalogueCode(session.providerId, "DSC");
      } else if (!/^DSC\d{3,}$/.test(code)) {
        message = `Code ${code} is invalid. Discounts must start with DSC and have at least 3 digits, like DSC001.`;
      } else if (codeTaken(session.providerId, code, "discount_catalogue")) {
        const suggestion = nextFreeCatalogueCode(session.providerId, "DSC");
        message = `Code ${code} is already in use. Try ${suggestion}.`;
      }
      if (message) {
        issues.push({ line: row.line, message: `Promo & Discounts, row ${row.line}: ${message}` });
        continue;
      }
      run(
        "INSERT INTO discount_catalogue (provider_id, name, applies_to, frequency, mode, value, code) VALUES (?, ?, ?, ?, ?, ?, ?)",
        session.providerId,
        name,
        applies,
        timing,
        mode,
        value,
        code,
      );
      discountNames.add(name.toLowerCase());
      imported += 1;
    }
    const batch = run(
      "INSERT INTO import_batches (provider_id, created_at, imported, skipped, kind) VALUES (?, ?, ?, ?, 'catalogue')",
      session.providerId,
      nowStamp(),
      imported,
      issues.length,
    );
    batchId = Number(batch.lastInsertRowid);
    for (const issue of issues) {
      run("INSERT INTO import_issues (batch_id, line, message) VALUES (?, ?, ?)", batchId, issue.line, issue.message);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  refresh();
  go("/provider/plans", {
    tab: catalogueTab(formData),
    notice: `Added ${imported}. Skipped ${issues.length}.`,
    batch: String(batchId),
  });
}

export async function inviteStaff(formData: FormData) {
  const session = await requireRole("admin");
  if (!session.isOwner) go("/provider/team", { error: "Only the desk owner can add staff." });
  const usage = getUsage(session.providerId);
  const name = readText(formData, "name");
  const email = readText(formData, "email").toLowerCase();
  const mobile = readText(formData, "mobile").replace(/\s+/g, "");
  if (name.length < 2) go("/provider/team", { error: "Enter the staff member's name." });
  if (!/^[6-9]\d{9}$/.test(mobile)) go("/provider/team", { error: "Enter a 10-digit mobile number." });
  if (!/^\S+@\S+\.\S+$/.test(email)) go("/provider/team", { error: "Enter a valid email." });
  if (one("SELECT id FROM users WHERE email = ?", email)) go("/provider/team", { error: "That email is already used for a login." });
  if (!mailConfigured()) go("/provider/team", { error: "Email is not connected yet, so the password link cannot be sent. Try again once it is." });
  // Nobody knows this starting password. The staff member sets their own from the emailed link.
  const created = run(
    "INSERT INTO users (email, password_hash, role, name, created_at, provider_id, is_owner, mobile) VALUES (?, ?, 'admin', ?, ?, ?, 0, ?)",
    email,
    hashPassword(crypto.randomBytes(24).toString("hex")),
    name,
    nowStamp(),
    session.providerId,
    mobile,
  );
  const sent = await mailResetLink({
    userId: Number(created.lastInsertRowid),
    kind: "desk",
    email,
    ispName: session.brandName,
    signoff: session.brandName,
    intro: `${session.brandName} added you to its Zignal Connect desk.`,
    minutes: 3 * 24 * 60,
  });
  refresh();
  const over = usage.staff + 1 > usage.staffCap;
  const overNote = over ? ` This login is above the ${limitLabel(usage.staffCap)} included on ${usage.catalog.label}, at ₹10 per month.` : "";
  go("/provider/team", {
    notice: sent.ok
      ? `${name} was added. A link to set a password was sent to ${email}. It works for 3 days.${overNote}`
      : `${name} was added, but the email could not be sent. Use "Send password link" on the list to try again.${overNote}`,
  });
}

/**
 * Closes a staff login at once and frees its email. The row stays without a desk, so their name is still on
 * old complaints and support messages. Provider 0 is no desk, and a blank one would be adopted by a migration.
 */
export async function removeStaff(formData: FormData) {
  const session = await requireRole("admin");
  if (!session.isOwner) go("/provider/team", { error: "Only the desk owner can remove staff." });
  const person = one<{ id: number; name: string; email: string; is_owner: number }>(
    "SELECT id, name, email, is_owner FROM users WHERE id = ? AND provider_id = ? AND role = 'admin'",
    Number(formData.get("staff_id")),
    session.providerId,
  );
  if (!person || person.is_owner) go("/provider/team", { error: "That staff login was not found." });
  const db = getDb();
  let moved = 0;
  db.exec("BEGIN");
  try {
    savePassword(person.id, "desk", crypto.randomBytes(24).toString("hex"));
    run("UPDATE users SET provider_id = 0, mobile = '', email = ? WHERE id = ?", `removed-${person.id}@staff.invalid`, person.id);
    moved = Number(run("UPDATE complaints SET assignee_id = ? WHERE assignee_id = ? AND status IN ('open', 'in_progress')", session.uid, person.id).changes);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  syncDeskOverflow(session.providerId);
  refresh();
  const complaints = moved > 0 ? ` ${moved} open complaint${moved === 1 ? " is" : "s are"} now assigned to you.` : "";
  go("/provider/team", { notice: `${person.name} was removed and is signed out everywhere.${complaints}` });
}

export async function reissueStaffPassword(formData: FormData) {
  const session = await requireRole("admin");
  if (!session.isOwner) go("/provider/team", { error: "Only the desk owner can send a staff password link." });
  const id = Number(formData.get("staff_id"));
  const person = one<{ id: number; name: string; email: string; is_owner: number }>(
    "SELECT id, name, email, is_owner FROM users WHERE id = ? AND provider_id = ? AND role = 'admin'",
    id,
    session.providerId,
  );
  if (!person || person.is_owner) go("/provider/team", { error: "That staff login was not found." });
  if (!mailConfigured()) go("/provider/team", { error: "Email is not connected yet, so the password link cannot be sent." });
  if (isBlocked(`reset:e:${person.email}`, RESET_PER_EMAIL, HOUR)) {
    go("/provider/team", { error: "A link was already sent to this address a few times in the last hour. Try again later." });
  }
  addHit(`reset:e:${person.email}`);
  const sent = await mailResetLink({
    userId: person.id,
    kind: "desk",
    email: person.email,
    ispName: session.brandName,
    signoff: session.brandName,
    fromProvider: true,
    minutes: 3 * 24 * 60,
  });
  go("/provider/team", {
    notice: sent.ok ? `A link to set a password was sent to ${person.email}. It works for 3 days.` : `The email to ${person.email} could not be sent. Try again in a little while.`,
  });
}

export async function openUpgradeCheckout(formData: FormData) {
  const session = await requireRole("admin");
  if (!session.isOwner) go("/provider/upgrade", { error: "Only the desk owner can change the plan." });
  const requested = readText(formData, "product_plan");
  const term: BillTerm = isBillTerm(readText(formData, "billing_term")) ? (readText(formData, "billing_term") as BillTerm) : "monthly";
  const usage = getUsage(session.providerId);
  let nextPlan: ProductPlan;
  let subscriberBase = usage.subscriberBase;
  if (requested === "premium") {
    const base = Number(readText(formData, "subscriber_base"));
    const quote = quotePremium(base);
    if (!quote.ok) go("/provider/upgrade", { error: quote.error });
    nextPlan = quote.plan;
    subscriberBase = base;
  } else if (requested === "pro" || requested === "ultra") {
    nextPlan = requested;
  } else {
    go("/provider/upgrade", { error: "Choose Pro, Ultra, or Premium." });
  }
  const nextCustomers = customerLimit(nextPlan);
  if (usage.customers > nextCustomers) {
    go("/provider/upgrade", {
      error: `${CATALOG[nextPlan].label} holds ${limitLabel(nextCustomers)} customers. This desk has ${usage.customers}.`,
    });
  }
  const currentTerm: BillTerm = usage.provider?.billing_term && isBillTerm(usage.provider.billing_term) ? usage.provider.billing_term : "monthly";
  const sameOffer = nextPlan === usage.plan && subscriberBase === usage.subscriberBase && term === currentTerm;
  const provider = usage.provider;
  const paid = provider ? deskTerm(provider) : null;
  if (sameOffer && paid && !paid.renewable) {
    go("/provider/upgrade", { error: `This plan is paid until ${formatDate(paid.paidUntil)}. You can renew it in the last ${RENEW_DAYS} days.` });
  }
  const platform = getPlatformProfile();
  const quote = termQuote(CATALOG[nextPlan].price, term);
  const amount = quote.due;
  const taxed = platform.gstin ? gstAdded(amount) : { tax: 0, total: amount };
  const mode = platform.gstin ? gstMode(platform.state, provider?.state ?? "") : "none";
  const termLabel = BILL_TERMS.find((item) => item.id === term)?.label ?? "Monthly";
  const label = `${requested === "premium" ? "Premium" : CATALOG[nextPlan].label} · ${termLabel}`;
  const inserted = run(
    `INSERT INTO upgrade_orders (
      provider_id, product_plan, subscriber_base, plan_label, plan_amount, tax, total, gst_mode, status, created_at, billing_term
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    session.providerId,
    nextPlan,
    subscriberBase,
    label,
    amount,
    taxed.tax,
    taxed.total,
    mode,
    nowStamp(),
    term,
  );
  redirect(`/provider/upgrade/pay/${Number(inserted.lastInsertRowid)}`);
}

export async function applyUpgradePromo(formData: FormData) {
  const session = await requireRole("admin");
  const id = Number(readText(formData, "order_id"));
  const order = one<UpgradeOrder>("SELECT * FROM upgrade_orders WHERE id = ?", id);
  if (!order || order.provider_id !== session.providerId) go("/provider/upgrade", { error: "That payment was not found." });
  if (!session.isOwner) go(`/provider/upgrade/pay/${id}/checkout`, { error: "Only the desk owner can pay for a plan." });
  if (order.status === "paid") redirect("/provider/upgrade");
  if (order.desk_payment_id) go(`/provider/upgrade/pay/${id}/checkout`, { error: "A promo code works on a plan, not on an invoice." });
  const coupon = findPlanCoupon(readText(formData, "promo"));
  if (!coupon) go(`/provider/upgrade/pay/${id}/checkout`, { error: "That promo code is not active." });
  if (coupon.provider_id > 0 && coupon.provider_id !== order.provider_id) {
    go(`/provider/upgrade/pay/${id}/checkout`, { error: "That promo code is not for this desk." });
  }
  if (coupon.provider_id > 0) {
    const used = one<{ id: number }>(
      "SELECT id FROM upgrade_orders WHERE provider_id = ? AND id <> ? AND lower(promo_code) = ? AND promo_off > 0",
      order.provider_id,
      order.id,
      coupon.code.toLowerCase(),
    );
    if (used) go(`/provider/upgrade/pay/${id}/checkout`, { error: "This promo code has already been used on this desk." });
  }
  const off = promoOff(order.plan_amount, coupon.mode, coupon.value);
  const net = Math.max(0, order.plan_amount - off);
  const added = getPlatformProfile().gstin ? gstAdded(net) : { tax: 0, total: net };
  run(
    "UPDATE upgrade_orders SET promo_code = ?, promo_off = ?, tax = ?, total = ? WHERE id = ?",
    coupon.code,
    off,
    added.tax,
    net + added.tax + off,
    order.id,
  );
  refresh();
  go(`/provider/upgrade/pay/${id}/checkout`, { notice: `Promo ${coupon.code} takes ${formatInr(off)} off this payment.` });
}

export async function clearUpgradePromo(formData: FormData) {
  const session = await requireRole("admin");
  const id = Number(readText(formData, "order_id"));
  const order = one<UpgradeOrder>("SELECT * FROM upgrade_orders WHERE id = ?", id);
  if (!order || order.provider_id !== session.providerId || !session.isOwner || order.desk_payment_id) go("/provider/upgrade", { error: "That payment was not found." });
  const restored = getPlatformProfile().gstin ? gstAdded(order.plan_amount) : { tax: 0, total: order.plan_amount };
  run(
    "UPDATE upgrade_orders SET promo_code = '', promo_off = 0, tax = ?, total = ? WHERE id = ?",
    restored.tax,
    restored.total,
    order.id,
  );
  refresh();
  redirect(`/provider/upgrade/pay/${id}/checkout`);
}

export async function applySubscriberPromo(formData: FormData) {
  const session = await requireRole("customer");
  if (!allows(session.productPlan, "onlinePay")) go("/subscriber/pay", { error: "Online renewal is not on this desk plan. Pay the office for now." });
  const current = getSubscriberByUserId(session.uid);
  if (!current) go("/subscriber", { error: "No service line is linked to this login." });
  const promo = checkPromo(current, session.providerId, readText(formData, "promo"), openBill(current));
  if (!promo.ok) go("/subscriber/pay", { error: promo.error });
  go("/subscriber/pay", { promo: promo.name, notice: `Promo ${promo.name} is ready on this payment.` });
}

export async function savePlanCoupon(formData: FormData) {
  await requireOperator();
  const code = readText(formData, "code").toUpperCase().replace(/\s+/g, "");
  const mode = readText(formData, "mode");
  const value = Number(formData.get("value"));
  if (!/^[A-Z0-9]{3,20}$/.test(code)) go("/zignal/settings", { error: "Use 3 to 20 letters or numbers for the promo code." });
  if (mode !== "amount" && mode !== "percent") go("/zignal/settings", { error: "Choose rupees or percent." });
  if (mode === "percent" && (!Number.isInteger(value) || value < 1 || value > 100)) {
    go("/zignal/settings", { error: "A percent promo is a whole number from 1 to 100." });
  }
  if (mode === "amount" && (!Number.isInteger(value) || value < 1)) {
    go("/zignal/settings", { error: "Enter the promo in whole rupees." });
  }
  const providerId = Number(formData.get("provider_id"));
  if (!Number.isInteger(providerId) || providerId < 0) go("/zignal/settings", { error: "Choose an ISP, or leave the code open to every desk." });
  const desk = providerId > 0 ? getProvider(providerId) : undefined;
  if (providerId > 0 && !desk) go("/zignal/settings", { error: "That ISP was not found." });
  if (one("SELECT id FROM plan_coupons WHERE lower(code) = ?", code.toLowerCase())) {
    go("/zignal/settings", { error: "That promo code already exists." });
  }
  run(
    "INSERT INTO plan_coupons (code, mode, value, active, created_at, provider_id) VALUES (?, ?, ?, 1, ?, ?)",
    code,
    mode,
    value,
    nowStamp(),
    providerId,
  );
  refresh();
  go("/zignal/settings", {
    notice: desk ? `Promo ${code} is ready for ${desk.name}. That desk can use it once.` : `Promo ${code} is ready for any desk.`,
  });
}

export async function retirePlanCoupon(formData: FormData) {
  await requireOperator();
  const id = Number(formData.get("coupon_id"));
  run("UPDATE plan_coupons SET active = 0, deactivated_at = ? WHERE id = ? AND active = 1", nowStamp(), id);
  refresh();
  go("/zignal/settings", { notice: "Promo turned off." });
}

export async function backUpDatabase() {
  await requireOperator();
  let problem = "";
  try {
    await backUpNow();
  } catch (error) {
    problem = error instanceof Error ? error.message : "Unknown problem.";
  }
  refresh();
  if (problem) go("/zignal/settings", { error: `The backup did not finish. ${problem}` });
  go("/zignal/settings", { notice: "Backup made." });
}

export async function restorePlanCoupon(formData: FormData) {
  await requireOperator();
  const id = Number(formData.get("coupon_id"));
  run("UPDATE plan_coupons SET active = 1, deactivated_at = '' WHERE id = ? AND active = 0", id);
  refresh();
  go("/zignal/settings", { notice: "Promo turned on." });
}

export async function payUpgrade(formData: FormData) {
  const session = await requireRole("admin");
  const id = Number(readText(formData, "order_id"));
  const order = one<UpgradeOrder>("SELECT * FROM upgrade_orders WHERE id = ?", id);
  if (!order || order.provider_id !== session.providerId) go("/provider/upgrade", { error: "That payment was not found." });
  if (!session.isOwner) go(`/provider/upgrade/pay/${id}`, { error: "Only the desk owner can pay for a plan." });
  if (order.status === "paid") redirect("/provider/upgrade?notice=Plan%20updated.");
  // Anything above zero is paid in Razorpay Checkout (see /api/razorpay). Only a fully discounted order is settled here.
  if (orderPayable(order) > 0) {
    go(`/provider/upgrade/pay/${id}/checkout`, { error: "Use the Pay button to complete this payment." });
  }
  markUpgradePaid(order.id);
  refresh();
  redirect("/provider/upgrade?notice=Plan%20updated.");
}

const COMPLAINT_CATEGORIES = ["no_internet", "slow", "drops", "other"] as const;

export async function raiseComplaint(formData: FormData) {
  const session = await requireRole("customer");
  const current = getSubscriberByUserId(session.uid);
  if (!current) go("/subscriber/complaints", { error: "No service line is linked to this login." });

  const category = readText(formData, "category");
  const details = readText(formData, "details");
  if (!COMPLAINT_CATEGORIES.includes(category as (typeof COMPLAINT_CATEGORIES)[number])) {
    go("/subscriber/complaints", { error: "Choose the kind of problem." });
  }
  if (details.length < 8) go("/subscriber/complaints", { error: "Describe what is happening, in a sentence or two." });
  if (details.length > 500) go("/subscriber/complaints", { error: "Keep the complaint under 500 characters." });

  const stamp = nowStamp();
  const saved = run(
    `INSERT INTO complaints
      (customer_id, category, details, status, provider_note, created_at, updated_at, sla_hours)
     VALUES (?, ?, ?, 'open', '', ?, ?, ?)`,
    current.id,
    category,
    details,
    stamp,
    stamp,
    slaHoursFor(category),
  );
  refresh();
  const code = complaintCode(Number(saved.lastInsertRowid));
  go("/subscriber/complaints", { notice: `Complaint ${code} sent to your provider. You can follow it on this page.` });
}

const CHAT_COMPLAINTS: Record<string, { category: "slow" | "no_internet"; details: string }> = {
  slow: { category: "slow", details: "Internet is slow. Raised from the subscriber chat." },
  not_working: { category: "no_internet", details: "Internet is not working. Raised from the subscriber chat." },
  down: { category: "no_internet", details: "Internet is down. Raised from the subscriber chat." },
};

export async function raiseChatComplaint(kind: string) {
  const session = await requireRole("customer");
  const current = getSubscriberByUserId(session.uid);
  if (!current) return { ok: false as const, error: "No service line is linked to this login." };
  const ticket = CHAT_COMPLAINTS[kind];
  if (!ticket) return { ok: false as const, error: "Choose one of the connection questions." };

  const open = one<{ id: number }>(
    `SELECT id FROM complaints
     WHERE customer_id = ? AND category = ? AND details = ? AND status NOT IN ('closed', 'cancelled', 'duplicate')
     ORDER BY id DESC LIMIT 1`,
    current.id,
    ticket.category,
    ticket.details,
  );
  if (open) {
    return { ok: true as const, code: complaintCode(open.id), opened: false };
  }

  const stamp = nowStamp();
  const saved = run(
    `INSERT INTO complaints
      (customer_id, category, details, status, provider_note, created_at, updated_at, sla_hours)
     VALUES (?, ?, ?, 'open', '', ?, ?, ?)`,
    current.id,
    ticket.category,
    ticket.details,
    stamp,
    stamp,
    slaHoursFor(ticket.category),
  );
  refresh();
  return { ok: true as const, code: complaintCode(Number(saved.lastInsertRowid)), opened: true };
}

export async function updateComplaint(formData: FormData) {
  const session = await requireRole("admin");
  const id = Number(formData.get("complaint_id"));
  const status = readText(formData, "status");
  const note = readText(formData, "provider_note");
  const assigneeId = Number(formData.get("assignee_id") || 0);
  if (!isComplaintStatus(status)) {
    go("/provider/complaints", { error: "Choose a status." });
  }
  if (note.length > 400) go("/provider/complaints", { error: "Keep the note under 400 characters." });
  if (status === "in_progress" && !assigneeId) {
    go("/provider/complaints", { error: "Choose who will work on this complaint." });
  }
  if (assigneeId) {
    const staff = one(
      "SELECT id FROM users WHERE id = ? AND provider_id = ? AND role = 'admin'",
      assigneeId,
      session.providerId,
    );
    if (!staff) go("/provider/complaints", { error: "That assignee is not on this desk." });
  }
  const ticket = one<{ id: number; resolved_at: string }>(
    `SELECT k.id, k.resolved_at
     FROM complaints k
     JOIN customers c ON c.id = k.customer_id
     JOIN users u ON u.id = c.user_id
     WHERE k.id = ? AND u.provider_id = ?`,
    id,
    session.providerId,
  );
  if (!ticket) go("/provider/complaints", { error: "That complaint was not found." });
  const now = nowStamp();
  const resolvedAt = complaintIsFinished(status) ? ticket.resolved_at || now : "";
  run(
    "UPDATE complaints SET status = ?, provider_note = ?, assignee_id = ?, resolved_at = ?, updated_at = ? WHERE id = ?",
    status,
    note,
    assigneeId || null,
    resolvedAt,
    now,
    id,
  );
  refresh();
  go("/provider/complaints", { notice: "Complaint updated." });
}

export async function saveBrand(formData: FormData) {
  const session = await requireRole("admin");
  if (!session.isOwner) go("/provider/upgrade", { error: "Only the desk owner can change the ISP name." });
  const name = readText(formData, "isp_name");
  const phone = readText(formData, "support_phone").replace(/\s+/g, "");
  const logo = readText(formData, "logo_letter").slice(0, 2).toUpperCase();
  const gstin = cleanGstin(readText(formData, "gstin"));
  const address = readText(formData, "address");
  const city = readText(formData, "city");
  const state = readText(formData, "state");
  const country = readText(formData, "country");
  const pincode = readText(formData, "pincode").replace(/\s+/g, "");
  if (name.length < 2) go("/provider/upgrade", { error: "Enter your ISP name." });
  if (!isGstin(gstin)) go("/provider/upgrade", { error: "Enter a 15-character GSTIN, or leave it blank if you are not registered for GST." });
  if (pincode && !/^\d{6}$/.test(pincode)) go("/provider/upgrade", { error: "Enter a 6-digit PIN code." });
  if (phone && !/^[6-9]\d{9}$/.test(phone)) go("/provider/upgrade", { error: "Enter a 10-digit support number, or leave it blank." });
  if (!isIndianState(state)) go("/provider/upgrade", { error: "Choose a state." });
  if (address.length > 160) go("/provider/upgrade", { error: "Keep the address shorter." });
  if (country.length > 40) go("/provider/upgrade", { error: "Keep the country name shorter." });
  const currentLogo = one<{ logo_letter: string }>("SELECT logo_letter FROM providers WHERE id = ?", session.providerId);
  run(
    "UPDATE providers SET name = ?, support_phone = ?, logo_letter = ?, gstin = ?, address = ?, city = ?, state = ?, country = ?, pincode = ? WHERE id = ?",
    name,
    phone,
    allows(session.productPlan, "logo") ? logo : (currentLogo?.logo_letter ?? ""),
    gstin,
    address,
    city,
    state,
    country,
    pincode,
    session.providerId,
  );
  refresh();
  go("/provider/upgrade", { notice: "ISP details saved. New subscriber receipts use this GSTIN and address." });
}

export async function saveDeskMail(formData: FormData) {
  await requireOperator();
  const on = String(formData.get("desk_mail_on") ?? "") === "0" ? 0 : 1;
  const soonTitle = readText(formData, "soon_title");
  const soonBody = readText(formData, "soon_body");
  const dueTitle = readText(formData, "due_title");
  const dueBody = readText(formData, "due_body");
  if (soonTitle.length < 3 || dueTitle.length < 3 || soonTitle.length > 80 || dueTitle.length > 80) {
    go("/zignal/mail", { error: "Each title needs a few words, and no more than 80 characters." });
  }
  if (soonBody.length < 3 || dueBody.length < 3 || soonBody.length > 400 || dueBody.length > 400) {
    go("/zignal/mail", { error: "Each message needs a few words, and no more than 400 characters." });
  }
  run(
    `UPDATE platform_profile
     SET desk_mail_on = ?, desk_soon_title = ?, desk_soon_body = ?, desk_due_title = ?, desk_due_body = ?
     WHERE id = 1`,
    on,
    soonTitle,
    soonBody,
    dueTitle,
    dueBody,
  );
  refresh();
  go("/zignal/mail", { notice: "Desk mail saved." });
}

export async function sendDeskMail(formData: FormData) {
  await requireOperator();
  const target = readText(formData, "provider_id");
  const channel = readText(formData, "channel");
  const title = readText(formData, "title");
  const body = readText(formData, "body");
  const back = deskReturn(formData);
  if (channel !== "email") go(back, { error: "Email is the only medium connected. Message and WhatsApp are not connected yet." });
  if (title.length < 3 || body.length < 3) go(back, { error: "A note needs a title and a message." });
  if (title.length > 80 || body.length > 400) go(back, { error: "That note is too long." });
  if (!mailConfigured()) go(back, { error: "Email is not connected yet, so the note was not sent." });
  const ids = target === "all" ? listOpenDesks().map((desk) => desk.id) : [Number(target)];
  if (ids.length === 0 || ids.some((id) => !Number.isInteger(id) || id <= 0)) {
    go(back, { error: "Choose a desk." });
  }
  let sent = 0;
  let detail = "The note could not be sent.";
  for (const id of ids) {
    const result = await sendDeskNote(id, title, body);
    if (result.ok) sent += 1;
    else if (result.detail) detail = result.detail;
  }
  refresh();
  if (sent === 0) go(back, { error: detail });
  go(back, { notice: sent === 1 ? "The note was sent to 1 desk." : `The note was sent to ${sent} desks.` });
}

export async function savePlatformProfile(formData: FormData) {
  await requireOperator();
  const name = readText(formData, "legal_name");
  const gstin = cleanGstin(readText(formData, "gstin"));
  const address = readText(formData, "address");
  const city = readText(formData, "city");
  const state = readText(formData, "state");
  const phone = readText(formData, "phone").replace(/\s+/g, "");
  const email = readText(formData, "email");
  if (name.length < 2) go("/zignal/settings", { error: "Enter the legal name for receipts." });
  if (!isGstin(gstin)) go("/zignal/settings", { error: "Enter a 15-character GSTIN, or leave it blank." });
  if (!isIndianState(state)) go("/zignal/settings", { error: "Choose a state." });
  if (address.length > 160) go("/zignal/settings", { error: "Keep the address shorter." });
  if (phone && !/^[0-9]{8,15}$/.test(phone)) go("/zignal/settings", { error: "Enter a phone number, or leave it blank." });
  if (email && !/^\S+@\S+\.\S+$/.test(email)) go("/zignal/settings", { error: "Enter a valid email, or leave it blank." });
  run(
    `UPDATE platform_profile
     SET legal_name = ?, gstin = ?, address = ?, city = ?, state = ?, phone = ?, email = ?
     WHERE id = 1`,
    name,
    gstin,
    address,
    city,
    state,
    phone,
    email,
  );
  refresh();
  go("/zignal/settings", { notice: "Receipt details saved. Desk fees issued from now on use them." });
}

function deskReturn(formData: FormData) {
  const back = readText(formData, "return_to");
  if (/^\/zignal\/provider\/\d+(\?[A-Za-z0-9_=&-]*)?$/.test(back)) return back;
  return "/zignal/mail";
}

export async function saveDeskPromise(formData: FormData) {
  await requireOperator();
  const id = Number(formData.get("provider_id"));
  const back = `/zignal/provider/${id}?tab=invoice`;
  const provider = Number.isInteger(id) ? getProvider(id) : undefined;
  if (!provider || provider.closed_at) go(back, { error: "That desk is closed." });
  const dueOn = lateDeskFee(id) || nextDeskFeeDate(provider);
  if (!isDate(dueOn)) go(back, { error: "This desk has no fee date yet." });
  const date = readText(formData, "promise_on");
  const window = promiseWindow(dueOn, todayISO());
  if (!isDate(date) || date < window.earliest || date > window.latest) {
    go(back, { error: "Pick a promise date within 14 days after the desk fee date." });
  }
  run("UPDATE providers SET promise_on = ? WHERE id = ?", date, id);
  refresh();
  go(back, { notice: `Promise saved. Pay by ${formatDate(date)}. The desk fee date stays ${formatDate(dueOn)}.` });
}

export async function cancelDeskPromise(formData: FormData) {
  await requireOperator();
  const id = Number(formData.get("provider_id"));
  const back = `/zignal/provider/${id}?tab=invoice`;
  const provider = Number.isInteger(id) ? getProvider(id) : undefined;
  if (!provider?.promise_on) go(back, { error: "There is no promise on this desk." });
  run("UPDATE providers SET promise_on = '' WHERE id = ?", id);
  refresh();
  go(back, { notice: "Promise removed. The desk fee date is unchanged." });
}

const DESK_FEE_METHODS = ["UPI", "Bank transfer", "Cash", "Other"];

function deskFeeBack(formData: FormData) {
  const requested = readText(formData, "return_to");
  return /^\/zignal\/provider\/\d+(\?[A-Za-z0-9_=&-]*)?$/.test(requested) ? requested : "/zignal/revenue";
}

type OpenDeskFee = { id: number; provider_id: number; paid_at: string; voided_at: string; reported_at: string };

function deskFee(formData: FormData) {
  return one<OpenDeskFee>("SELECT id, provider_id, paid_at, voided_at, reported_at FROM desk_payments WHERE id = ?", Number(formData.get("desk_payment_id")));
}

/** Zignal records money it has received from an ISP. */
export async function confirmDeskPayment(formData: FormData) {
  await requireOperator();
  const back = deskFeeBack(formData);
  const method = readText(formData, "method");
  const reference = readText(formData, "reference") || makeRef();
  const row = deskFee(formData);
  if (!row || row.voided_at) go(back, { error: "That desk fee was not found." });
  if (!DESK_FEE_METHODS.includes(method)) go(back, { error: "Choose how this desk fee was paid." });
  if (reference.length > 80) go(back, { error: "Keep the reference short." });
  if (!row.paid_at) payDeskInvoice(row.id, method, reference);
  refresh();
  go(`/zignal/receipt/${row.id}`);
}

/** An ISP says it has paid outside the app. It counts once Zignal has checked that the money arrived. */
export async function reportDeskPayment(formData: FormData) {
  const session = await requireRole("admin");
  const back = "/provider/revenue";
  if (!session.isOwner) go(back, { error: "Only the desk owner can report a payment to Zignal." });
  const method = readText(formData, "method");
  const reference = readText(formData, "reference");
  const row = deskFee(formData);
  if (!row || row.voided_at || row.provider_id !== session.providerId) go(back, { error: "That desk fee was not found." });
  if (!DESK_FEE_METHODS.includes(method)) go(back, { error: "Choose how this desk fee was paid." });
  if (!reference && method !== "Cash") go(back, { error: "Enter the UPI or bank reference, so Zignal can find the payment." });
  if (reference.length > 80) go(back, { error: "Keep the reference short." });
  if (row.paid_at) go(back, { notice: "This invoice is already paid." });
  run(
    "UPDATE desk_payments SET reported_at = ?, reported_method = ?, reported_reference = ?, report_note = '' WHERE id = ? AND paid_at = ''",
    nowStamp(),
    method,
    reference,
    row.id,
  );
  refresh();
  go(back, { notice: "Zignal will check the payment. The receipt is ready once it is confirmed." });
}

export async function rejectDeskPayment(formData: FormData) {
  await requireOperator();
  const back = deskFeeBack(formData);
  const row = deskFee(formData);
  if (!row || row.paid_at || !row.reported_at) go(back, { error: "There is no reported payment on that invoice." });
  run(
    "UPDATE desk_payments SET reported_at = '', report_note = ? WHERE id = ?",
    `Zignal did not find the payment you reported on ${formatDate(row.reported_at.slice(0, 10))}. Check the reference and send it again.`,
    row.id,
  );
  refresh();
  go(back, { notice: "The invoice is open again. The ISP sees that the payment was not found." });
}

/** For invoices written before online payments closed them. */
export async function dropDoubleDeskFee(formData: FormData) {
  await requireOperator();
  const back = deskFeeBack(formData);
  const dropped = dropDoubleFee(Number(formData.get("desk_payment_id")));
  if (!dropped) go(back, { error: "That invoice is not for days that were also paid online." });
  refresh();
  go(back, { notice: dropped.left > 0 ? "The plan fee was taken off. The invoice is now for extra subscribers and staff only." : "The invoice was cancelled. The days were already paid online." });
}

export async function payInvoiceOnline(formData: FormData) {
  const session = await requireRole("admin");
  const back = "/provider/revenue";
  if (!session.isOwner) go(back, { error: "Only the desk owner can pay Zignal." });
  const order = openInvoiceOrder(Number(formData.get("desk_payment_id")), session.providerId);
  if (!order) go(back, { error: "That invoice is not open any more." });
  redirect(`/provider/upgrade/pay/${order}/checkout`);
}

export async function saveDeskAgent(formData: FormData) {
  await requireOperator();
  const id = Number(formData.get("provider_id"));
  const back = `/zignal/provider/${id}?tab=account`;
  const provider = Number.isInteger(id) ? getProvider(id) : undefined;
  if (!provider) go(back, { error: "That desk was not found." });
  const name = readText(formData, "agent_name").slice(0, 80);
  const rateText = readText(formData, "agent_rate");
  const rate = rateText === "" ? 0 : Number(rateText);
  if (!Number.isInteger(rate) || rate < 0 || rate > 1000000) {
    go(back, { error: "The monthly commission is a whole number of rupees, or leave it blank for the rate card." });
  }
  run("UPDATE providers SET agent_name = ?, agent_rate = ? WHERE id = ?", name, rate, id);
  refresh();
  go(back, { notice: name ? `${name} is the agent on this desk.` : "The agent was removed from this desk." });
}

export async function markAgentCommissionPaid(formData: FormData) {
  await requireOperator();
  const id = Number(formData.get("commission_id"));
  const requested = readText(formData, "return_to");
  const back = /^\/zignal\/(agents|provider\/\d+(\?[A-Za-z0-9_=&-]*)?)$/.test(requested) ? requested : "/zignal/agents";
  const row = one<{ id: number; paid_at: string }>("SELECT id, paid_at FROM agent_commissions WHERE id = ?", id);
  if (!row) go(back, { error: "That commission was not found." });
  if (!row.paid_at) run("UPDATE agent_commissions SET paid_at = ? WHERE id = ?", nowStamp(), id);
  refresh();
  go(back, { notice: "Commission marked paid to the agent." });
}


export async function raiseSupport(formData: FormData) {
  const session = await requireRole("admin");
  const mobile = readText(formData, "mobile").replace(/\s+/g, "");
  const message = readText(formData, "message");
  const priority = readText(formData, "priority");
  const topic = readText(formData, "topic");
  if (!/^[6-9]\d{9}$/.test(mobile)) go("/provider/support", { error: "Enter a 10-digit mobile so Zignal Connect can call you." });
  if (!SUPPORT_PRIORITIES.some((item) => item.value === priority)) go("/provider/support", { error: "Choose a priority." });
  if (!SUPPORT_TOPICS.some((item) => item.value === topic)) go("/provider/support", { error: "Choose what this message is about." });
  if (message.length < 8) go("/provider/support", { error: "Describe the concern in a sentence or two." });
  if (message.length > 800) go("/provider/support", { error: "Keep the message under 800 characters." });
  const stamp = nowStamp();
  run(
    `INSERT INTO support_requests (provider_id, user_id, mobile, message, status, reply, created_at, updated_at, priority, topic)
     VALUES (?, ?, ?, ?, 'new', '', ?, ?, ?, ?)`,
    session.providerId,
    session.uid,
    mobile,
    message,
    stamp,
    stamp,
    priority,
    topic,
  );
  refresh();
  go("/provider/support", { notice: "Sent to Zignal Connect. You can follow the reply on this page." });
}

export async function addSupportFollowup(formData: FormData) {
  const session = await requireRole("admin");
  const id = Number(formData.get("request_id"));
  const message = readText(formData, "message");
  if (message.length < 2) go("/provider/support", { error: "Write a follow-up." });
  if (message.length > 800) go("/provider/support", { error: "Keep the follow-up under 800 characters." });
  const ticket = one<{ id: number; status: string }>(
    "SELECT id, status FROM support_requests WHERE id = ? AND provider_id = ?",
    id,
    session.providerId,
  );
  if (!ticket) go("/provider/support", { error: "That message was not found." });
  const stamp = nowStamp();
  run(
    "INSERT INTO support_followups (request_id, user_id, message, created_at) VALUES (?, ?, ?, ?)",
    id,
    session.uid,
    message,
    stamp,
  );
  if (supportIsFinished(ticket.status)) {
    run("UPDATE support_requests SET status = 'new', resolved_at = '', updated_at = ? WHERE id = ?", stamp, id);
  } else {
    run("UPDATE support_requests SET updated_at = ? WHERE id = ?", stamp, id);
  }
  refresh();
  redirect(`/provider/support?${new URLSearchParams({ notice: "Follow-up added." }).toString()}#sup-${id}`);
}

export async function replySupport(formData: FormData) {
  await requireOperator();
  const id = Number(formData.get("request_id"));
  const status = readText(formData, "status");
  const reply = readText(formData, "reply");
  if (!SUPPORT_STATUSES.some((item) => item.value === status)) {
    go("/zignal/support", { error: "Choose a status.", ticket: String(id) });
  }
  if (reply.length > 800) go("/zignal/support", { error: "Keep the reply under 800 characters.", ticket: String(id) });
  const ticket = one<{ id: number; resolved_at: string }>("SELECT id, resolved_at FROM support_requests WHERE id = ?", id);
  if (!ticket) go("/zignal/support", { error: "That message was not found." });
  const stamp = nowStamp();
  const resolvedAt = supportIsFinished(status) ? ticket.resolved_at || stamp : "";
  run(
    "UPDATE support_requests SET status = ?, reply = ?, updated_at = ?, resolved_at = ? WHERE id = ?",
    status,
    reply,
    stamp,
    resolvedAt,
    id,
  );
  refresh();
  go("/zignal/support", { notice: "Reply saved. The provider can see it on Zignal support." });
}

function readTheme(value: string) {
  return value === "dark" ? "dark" : value === "light" ? "light" : "";
}

export async function saveDeskSettings(formData: FormData) {
  const session = await requireRole("admin");
  const name = readText(formData, "name");
  const mobile = readText(formData, "mobile").replace(/\s+/g, "");
  const theme = readTheme(readText(formData, "theme"));
  if (name.length < 2) go("/provider/settings", { error: "Enter your name." });
  if (mobile && !/^[6-9]\d{9}$/.test(mobile)) go("/provider/settings", { error: "Enter a 10-digit mobile, or leave it blank." });
  if (!theme) go("/provider/settings", { error: "Choose light or dark." });
  const otpVia = session.isOwner && readText(formData, "otp_via") === "whatsapp" ? "whatsapp" : "email";
  if (session.isOwner && otpVia === "whatsapp" && !/^[6-9]\d{9}$/.test(mobile)) {
    go("/provider/settings", { error: "WhatsApp needs the 10-digit mobile above." });
  }
  run("UPDATE users SET name = ?, mobile = ?, theme = ? WHERE id = ? AND provider_id = ?", name, mobile, theme, session.uid, session.providerId);
  if (session.isOwner) run("UPDATE providers SET otp_via = ? WHERE id = ?", otpVia, session.providerId);
  refresh();
  go("/provider/settings", { notice: "Settings saved." });
}

export async function saveLineLink(formData: FormData) {
  const session = await requireRole("admin");
  if (!session.isOwner) go("/provider/settings", { error: "Only the owner can connect the network box." });
  const current = getProvider(session.providerId);
  if (!current) go("/provider/settings", { error: "This desk was not found." });
  const kind = readText(formData, "line_kind");
  if (kind !== "" && kind !== "mikrotik" && kind !== "radius") {
    go("/provider/settings", { error: "Choose MikroTik, RADIUS, or not connected." });
  }
  if (!kind) {
    run("UPDATE providers SET line_kind = '' WHERE id = ?", session.providerId);
    run("UPDATE customers SET line_error = '' WHERE user_id IN (SELECT id FROM users WHERE provider_id = ?)", session.providerId);
    refresh();
    go("/provider/settings", { notice: "Network box disconnected. Line status on the desk still saves." });
  }
  const host = readText(formData, "line_host");
  if (!/^[A-Za-z0-9.-]{1,253}$/.test(host) || host.includes("..") || host.startsWith(".") || host.endsWith(".")) {
    go("/provider/settings", { error: "Enter the router or database address." });
  }
  // Only a box saved before encryption was available may stay as it is, and only at the same address.
  const encrypted = readText(formData, "line_tls") !== "0";
  const sameBox = current.line_kind === kind && current.line_host === host;
  if (!encrypted && (!sameBox || current.line_tls)) {
    go("/provider/settings", { error: "A new network box needs an encrypted connection. Choose Encrypted." });
  }
  const portRaw = readText(formData, "line_port");
  const port = portRaw ? Number(portRaw) : kind === "radius" ? 3306 : encrypted ? 8729 : 8728;
  if (encrypted && kind === "mikrotik" && port === 8728) {
    go("/provider/settings", { error: "Port 8728 is not encrypted. Use the router's api-ssl port, which is 8729 unless you changed it." });
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) go("/provider/settings", { error: "Enter a port between 1 and 65535." });
  const user = readText(formData, "line_user");
  if (user.length < 1 || user.length > 64) go("/provider/settings", { error: "Enter the login name for the network box." });
  const secretInput = String(formData.get("line_secret") ?? "");
  const secret = secretInput || current.line_secret;
  if (!secret) go("/provider/settings", { error: "Enter the password for the network box." });
  if (secret.length > 200) go("/provider/settings", { error: "That password is too long." });
  const database = kind === "radius" ? readText(formData, "line_db") : current.line_db;
  if (kind === "radius" && !/^[A-Za-z0-9_]{1,64}$/.test(database)) {
    go("/provider/settings", { error: "Enter the RADIUS database name using letters, numbers, and underscore." });
  }
  const coaInput = String(formData.get("line_coa") ?? "");
  const coa = kind === "radius" ? coaInput || current.line_coa : current.line_coa;
  if (coa.length > 200) go("/provider/settings", { error: "That disconnect secret is too long." });
  // Beside RADIUS: the router that ends sessions which are already online. Leaving its address empty takes it out.
  const dropHost = kind === "radius" ? readText(formData, "drop_host") : "";
  const drop: LineBox | null = dropHost
    ? {
        kind: "mikrotik",
        host: dropHost,
        port: Number(readText(formData, "drop_port") || 8729),
        user: readText(formData, "drop_user"),
        secret: String(formData.get("drop_secret") ?? "") || current.line_drop_secret,
        database: "",
        coaSecret: "",
        encrypted: true,
        cert: "",
      }
    : null;
  if (drop) {
    if (!/^[A-Za-z0-9.-]{1,253}$/.test(drop.host) || drop.host.includes("..") || drop.host.startsWith(".") || drop.host.endsWith(".")) {
      go("/provider/settings", { error: "Enter the address of the router." });
    }
    if (!Number.isInteger(drop.port) || drop.port < 1 || drop.port > 65535) go("/provider/settings", { error: "Enter a router port between 1 and 65535." });
    if (drop.port === 8728) go("/provider/settings", { error: "Port 8728 is not encrypted. Use the router's api-ssl port, which is 8729 unless you changed it." });
    if (drop.user.length < 1 || drop.user.length > 64) go("/provider/settings", { error: "Enter the login name for the router." });
    if (!drop.secret) go("/provider/settings", { error: "Enter the password for the router." });
    if (drop.secret.length > 200) go("/provider/settings", { error: "That router password is too long." });
    const shown = await readCert(drop);
    if ("error" in shown) go("/provider/settings", { error: `Nothing was saved. ${shown.error}` });
    drop.cert = shown.cert;
    const sameRouter = current.line_drop_host === drop.host && current.line_drop_port === drop.port;
    if (sameRouter && current.line_drop_cert && current.line_drop_cert !== drop.cert && formData.get("trust_new") !== "yes") {
      go("/provider/settings", {
        error: "Nothing was saved. The router now shows a different certificate. If you replaced it, tick \"Trust its new certificate\" and save again. If you did not, someone may be posing as your router.",
      });
    }
    const problem = await testLogin(drop, true);
    if (problem) go("/provider/settings", { error: `Nothing was saved. ${problem}` });
  }
  let cert = "";
  if (encrypted) {
    const box: LineBox = { kind, host, port, user, secret, database, coaSecret: coa, encrypted, cert };
    const shown = await readCert(box);
    if ("error" in shown) go("/provider/settings", { error: `Nothing was saved. ${shown.error}` });
    cert = shown.cert;
    if (sameBox && current.line_port === port && current.line_cert && current.line_cert !== cert && formData.get("trust_new") !== "yes") {
      go("/provider/settings", {
        error: "Nothing was saved. This box now shows a different certificate. If you replaced it, tick \"Trust its new certificate\" and save again. If you did not, someone may be posing as your box.",
      });
    }
    const problem = await testLogin({ ...box, cert });
    if (problem) go("/provider/settings", { error: `Nothing was saved. ${problem}` });
  }
  run(
    `UPDATE providers
     SET line_kind = ?, line_host = ?, line_port = ?, line_user = ?, line_secret = ?, line_db = ?, line_coa = ?, line_tls = ?, line_cert = ?,
         line_drop_host = ?, line_drop_port = ?, line_drop_user = ?, line_drop_secret = ?, line_drop_cert = ?
     WHERE id = ?`,
    kind,
    host,
    port,
    user,
    seal(secret),
    database,
    seal(coa),
    encrypted ? 1 : 0,
    cert,
    drop?.host ?? "",
    drop?.port ?? 0,
    drop?.user ?? "",
    drop ? seal(drop.secret) : "",
    drop?.cert ?? "",
    session.providerId,
  );
  refresh();
  if (!encrypted) go("/provider/settings", { notice: "Network box saved. Its connection is still not encrypted." });
  go("/provider/settings", {
    notice:
      kind === "mikrotik"
        ? "MikroTik connected and encrypted. Active, Paused, and Disconnect on a subscriber use this router when a PPPoE username is filled in."
        : `RADIUS connected and encrypted. Active allows the next login. Paused and Disconnect block it${
            drop ? ", and the router drops whoever is online." : coa ? "." : ". Somebody who is already online stays online until you add the router login."
          }`,
  });
}

export async function saveReminderMessages(formData: FormData) {
  const session = await requireRole("admin");
  if (!session.isOwner) go("/provider/settings", { error: "Only the owner can edit reminder messages." });
  const soonTitle = readText(formData, "soon_title");
  const soonBody = readText(formData, "soon_body");
  const dueTitle = readText(formData, "due_title");
  const dueBody = readText(formData, "due_body");
  if (soonTitle.length < 3 || dueTitle.length < 3) go("/provider/settings", { error: "Each reminder needs a title." });
  if (soonBody.length < 3 || dueBody.length < 3) go("/provider/settings", { error: "Each reminder needs a message." });
  if ([soonTitle, dueTitle].some((value) => value.length > 80) || [soonBody, dueBody].some((value) => value.length > 400)) {
    go("/provider/settings", { error: "Keep each title under 80 characters and each message under 400." });
  }
  run(
    `UPDATE providers
     SET reminder_soon_title = ?, reminder_soon_body = ?, reminder_due_title = ?, reminder_due_body = ?
     WHERE id = ?`,
    soonTitle,
    soonBody,
    dueTitle,
    dueBody,
    session.providerId,
  );
  // Only when the switch was on the page, so saving without it never turns the daily WhatsApp off.
  if (formData.has("whatsapp_auto")) {
    run("UPDATE providers SET whatsapp_auto = ? WHERE id = ?", readText(formData, "whatsapp_auto") === "1" ? 1 : 0, session.providerId);
  }
  refresh();
  go("/provider/settings", { notice: "Reminder messages saved. A line that is already paid does not receive one." });
}

const DESK_PAY_METHODS = ["credit_card", "debit_card", "upi", "net_banking", "auto_pay"] as const;
const DESK_PAY_VIA = ["credit_card", "debit_card", "upi"] as const;

function looksLikeFullCard(value: string) {
  return /^\d{13,19}$/.test(value.replace(/\s+/g, ""));
}

export async function saveDeskPayment(formData: FormData) {
  const session = await requireRole("admin");
  if (!session.isOwner) go("/provider/settings", { error: "Only the owner can save a payment method." });
  const method = readText(formData, "method");
  if (!DESK_PAY_METHODS.includes(method as (typeof DESK_PAY_METHODS)[number])) {
    go("/provider/settings", { error: "Choose a payment option." });
  }
  const viaInput = readText(formData, "via");
  const via = method === "auto_pay" ? viaInput : "";
  if (method === "auto_pay" && !DESK_PAY_VIA.includes(via as (typeof DESK_PAY_VIA)[number])) {
    go("/provider/settings", { error: "Choose credit card, debit card, or UPI for auto-pay." });
  }
  const instrument = method === "auto_pay" ? via : method;
  const holder = readText(formData, "holder");
  const last4 = readText(formData, "last4").replace(/\s+/g, "");
  const expiry = readText(formData, "expiry");
  const upi = readText(formData, "upi").replace(/\s+/g, "");
  const bank = readText(formData, "bank");
  if ([holder, last4, expiry, upi, bank].some(looksLikeFullCard)) {
    go("/provider/settings", { error: "Enter only the last 4 digits. The full card number is not saved." });
  }
  let detail = "";
  let savedHolder = "";
  let savedExpiry = "";
  if (instrument === "credit_card" || instrument === "debit_card") {
    if (!/^\d{4}$/.test(last4)) go("/provider/settings", { error: "Enter the last 4 digits of the card." });
    if (expiry && !/^(0[1-9]|1[0-2])\/\d{2}$/.test(expiry)) {
      go("/provider/settings", { error: "Enter the expiry as MM/YY, or leave it blank." });
    }
    if (holder && holder.length < 2) go("/provider/settings", { error: "Enter the name on the card." });
    if (holder.length > 60) go("/provider/settings", { error: "Keep the name on the card under 60 characters." });
    detail = last4;
    savedHolder = holder;
    savedExpiry = expiry;
  } else if (instrument === "upi") {
    if (!/^[a-zA-Z0-9._-]{2,40}@[a-zA-Z]{2,40}$/.test(upi)) {
      go("/provider/settings", { error: "Enter a UPI ID such as name@okbank." });
    }
    detail = upi;
  } else {
    if (bank.length < 2 || bank.length > 60) go("/provider/settings", { error: "Enter the bank name." });
    if (holder.length > 60) go("/provider/settings", { error: "Keep the account name under 60 characters." });
    detail = bank;
    savedHolder = holder;
  }
  run(
    "UPDATE providers SET pay_method = ?, pay_via = ?, pay_holder = ?, pay_detail = ?, pay_expiry = ? WHERE id = ?",
    method,
    via,
    savedHolder,
    detail,
    savedExpiry,
    session.providerId,
  );
  refresh();
  go("/provider/settings", { notice: "Payment preference saved. Nothing was charged." });
}

export async function changeDeskPassword(formData: FormData) {
  const session = await requireRole("admin");
  const currentPassword = String(formData.get("current_password") ?? "");
  const nextPassword = String(formData.get("new_password") ?? "");
  const confirm = String(formData.get("confirm_password") ?? "");
  const user = one<{ password_hash: string; is_owner: number }>("SELECT password_hash, is_owner FROM users WHERE id = ?", session.uid);
  if (!user || !verifyPassword(currentPassword, user.password_hash)) {
    go("/provider/settings", { error: "The current password does not match." });
  }
  const problem = passwordProblem(nextPassword, "desk");
  if (problem) go("/provider/settings", { error: problem });
  if (nextPassword === currentPassword) go("/provider/settings", { error: "Choose a password that is different from the current one." });
  if (nextPassword !== confirm) go("/provider/settings", { error: "The new password and confirmation do not match." });
  savePassword(session.uid, "desk", nextPassword);
  await setSession(session.uid);
  refresh();
  go("/provider/settings", { notice: "Password updated. Other devices are signed out." });
}

export async function saveOperatorSettings(formData: FormData) {
  const session = await requireOperator();
  const name = readText(formData, "name");
  const theme = readTheme(readText(formData, "theme"));
  if (name.length < 2) go("/zignal/settings", { error: "Enter your name." });
  if (!theme) go("/zignal/settings", { error: "Choose light or dark." });
  run("UPDATE platform_admins SET name = ?, theme = ? WHERE id = ?", name, theme, session.uid);
  refresh();
  go("/zignal/settings", { notice: "Settings saved." });
}

export async function changeOperatorPassword(formData: FormData) {
  const session = await requireOperator();
  const currentPassword = String(formData.get("current_password") ?? "");
  const nextPassword = String(formData.get("new_password") ?? "");
  const confirm = String(formData.get("confirm_password") ?? "");
  const user = one<{ password_hash: string }>("SELECT password_hash FROM platform_admins WHERE id = ?", session.uid);
  if (!user || !verifyPassword(currentPassword, user.password_hash)) {
    go("/zignal/settings", { error: "The current password does not match." });
  }
  const problem = passwordProblem(nextPassword, "desk");
  if (problem) go("/zignal/settings", { error: problem });
  if (nextPassword === currentPassword) go("/zignal/settings", { error: "Choose a password that is different from the current one." });
  if (nextPassword !== confirm) go("/zignal/settings", { error: "The new password and confirmation do not match." });
  savePassword(session.uid, "operator", nextPassword);
  await setSession(session.uid, "operator");
  refresh();
  go("/zignal/settings", { notice: "Password updated. Other devices are signed out." });
}

const OFFERS_PER_DAY = 3;

export async function sendOffer(formData: FormData) {
  const session = await requireRole("admin");
  const back = "/provider/offers";
  if (!allows(session.productPlan, "offers")) go(back, { error: "Offers are not on this desk plan." });
  const title = readText(formData, "title");
  const body = String(formData.get("body") ?? "").replace(/\r\n/g, "\n").trim();
  const validUntil = readText(formData, "valid_until");
  const planId = Number(formData.get("plan_id") || 0);
  const discountId = Number(formData.get("discount_id") || 0);
  const byEmail = formData.get("by_email") === "1";
  if (title.length < 3 || title.length > 80) go(back, { error: "Give the offer a title of 3 to 80 characters." });
  if (body.length < 10 || body.length > 600) go(back, { error: "Write the offer message in 10 to 600 characters." });
  if (validUntil && (!isDate(validUntil) || validUntil < todayISO())) go(back, { error: "Choose a valid-until date from today on, or leave it blank." });

  const plan = planId
    ? one<{ id: number; name: string; speed_mbps: number; price: number }>(
        "SELECT id, name, speed_mbps, price FROM plans WHERE id = ? AND provider_id = ?",
        planId,
        session.providerId,
      )
    : undefined;
  if (planId && !plan) go(back, { error: "That plan is not in your catalogue." });
  const discount = discountId
    ? one<{ id: number; name: string; mode: string; value: number }>(
        "SELECT id, name, mode, value FROM discount_catalogue WHERE id = ? AND provider_id = ?",
        discountId,
        session.providerId,
      )
    : undefined;
  if (discountId && !discount) go(back, { error: "That discount is not in your catalogue." });

  if (offersSentToday(session.providerId) >= OFFERS_PER_DAY) {
    go(back, { error: `Up to ${OFFERS_PER_DAY} offers can go out in a day, so subscribers are not flooded. Try again tomorrow.` });
  }
  if (byEmail && !mailConfigured()) go(back, { error: "Email is not connected yet. Untick email to post the offer on the portal only." });

  const audience = readAudience((key) => formData.getAll(key).map(String));
  const matched = offerAudience(session.providerId, audience);
  const targets = matched.filter((person) => !person.offers_opt_out);
  if (targets.length === 0) {
    go(back, {
      error: matched.length > 0 ? "Everyone in that audience has turned offers off." : "No subscriber matches that audience. Widen the filters.",
    });
  }

  const planLine = plan ? `${plan.name}: ${plan.speed_mbps} Mbps at ${formatInr(plan.price)} a month` : "";
  const discountLine = discount ? `${discount.name}: ${discount.mode === "percent" ? `${discount.value}%` : formatInr(discount.value)} off` : "";
  const offerLine = [planLine, discountLine].filter(Boolean).join(" · ");

  const created = run(
    `INSERT INTO offers (provider_id, title, body, plan_id, discount_id, valid_until, audience, channels, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    session.providerId,
    title,
    body,
    plan?.id ?? 0,
    discount?.id ?? 0,
    validUntil,
    JSON.stringify(audience),
    byEmail ? "portal,email" : "portal",
    session.name,
    nowStamp(),
  );
  const offerId = Number(created.lastInsertRowid);
  const db = getDb();
  const insert = db.prepare("INSERT OR IGNORE INTO offer_recipients (offer_id, customer_id, email_status) VALUES (?, ?, ?)");
  db.exec("BEGIN");
  try {
    for (const person of targets) insert.run(offerId, person.id, byEmail ? "pending" : "skipped");
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  let sent = 0;
  let failed = 0;
  if (byEmail) {
    const origin = siteOrigin();
    const validText = validUntil ? formatDate(validUntil) : "";
    const jobs = targets.map((person) => {
      const mail = offerMail({
        ispName: session.brandName,
        name: person.name,
        title,
        body,
        planLine: offerLine,
        validUntil: validText,
        unsubscribeLink: `${origin}/offers/unsubscribe?t=${encodeURIComponent(offerUnsubscribeToken(person.id))}`,
      });
      return { to: person.email, subject: mail.subject, text: mail.text, html: mail.html };
    });
    const results = await sendMailBatch(jobs);
    const mark = db.prepare("UPDATE offer_recipients SET email_status = ? WHERE offer_id = ? AND customer_id = ?");
    db.exec("BEGIN");
    try {
      results.forEach((result, index) => {
        if (result.ok) sent += 1;
        else failed += 1;
        mark.run(result.ok ? "sent" : "failed", offerId, targets[index].id);
      });
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  run("UPDATE offers SET sent = ?, failed = ? WHERE id = ?", sent, failed, offerId);
  revalidatePath("/provider/offers");
  revalidatePath("/subscriber");

  const skipped = matched.length - targets.length;
  const reach = `${targets.length} subscriber${targets.length === 1 ? "" : "s"}`;
  const parts = [byEmail ? `Offer posted on the portal for ${reach} and emailed to ${sent}.` : `Offer posted on the portal for ${reach}.`];
  if (failed) parts.push(`${failed} email${failed === 1 ? "" : "s"} could not be sent.`);
  if (skipped) parts.push(`${skipped} turned offers off and ${skipped === 1 ? "was" : "were"} skipped.`);
  go(`/provider/offers/${offerId}`, { notice: parts.join(" ") });
}

export async function markOfferInterest(formData: FormData) {
  const session = await requireRole("customer");
  const current = getSubscriberByUserId(session.uid);
  if (!current) go("/subscriber", { error: "No service line is linked to this login." });
  const offerId = Number(formData.get("offer_id"));
  const done = run(
    "UPDATE offer_recipients SET interested_at = ? WHERE offer_id = ? AND customer_id = ? AND interested_at = ''",
    nowStamp(),
    offerId,
    current.id,
  );
  revalidatePath("/subscriber");
  revalidatePath("/provider/offers");
  if (done.changes === 0) go("/subscriber", { notice: "Your interest is already with your provider." });
  go("/subscriber", { notice: `Thanks. ${session.brandName} will get in touch about this offer.` });
}

export async function dismissOffer(formData: FormData) {
  const session = await requireRole("customer");
  const current = getSubscriberByUserId(session.uid);
  if (!current) go("/subscriber", { error: "No service line is linked to this login." });
  run(
    "UPDATE offer_recipients SET dismissed_at = ? WHERE offer_id = ? AND customer_id = ?",
    nowStamp(),
    Number(formData.get("offer_id")),
    current.id,
  );
  revalidatePath("/subscriber");
  go("/subscriber");
}

export async function setOfferOptOut(formData: FormData) {
  const session = await requireRole("customer");
  const current = getSubscriberByUserId(session.uid);
  if (!current) go("/subscriber", { error: "No service line is linked to this login." });
  const off = formData.get("off") === "1";
  run("UPDATE customers SET offers_opt_out = ? WHERE id = ?", off ? 1 : 0, current.id);
  revalidatePath("/subscriber");
  go("/subscriber", {
    notice: off ? "Offers are turned off. Bills and payment reminders still arrive." : "Offers are turned back on.",
  });
}
