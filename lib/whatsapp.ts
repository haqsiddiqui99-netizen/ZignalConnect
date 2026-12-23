import crypto from "node:crypto";
import { whatsAppNumber } from "@/lib/reminder-text";

function setting(name: string) {
  return process.env[name]?.trim() ?? "";
}

/** Meta retires each version about two years after its release. Set WHATSAPP_API_URL to move to a newer one without a code change. */
function apiUrl() {
  return (setting("WHATSAPP_API_URL") || "https://graph.facebook.com/v26.0").replace(/\/+$/, "");
}

function digits(phone: string) {
  const raw = phone.replace(/\D/g, "");
  if (raw.length === 10) return `91${raw}`;
  return raw;
}

export function whatsAppConfigured() {
  return Boolean(setting("WHATSAPP_TOKEN") && setting("WHATSAPP_PHONE_ID"));
}

/** Automatic payment reminders also need the name of the template Meta approved. */
export function whatsAppRemindersReady() {
  return whatsAppConfigured() && Boolean(setting("WHATSAPP_REMINDER_TEMPLATE"));
}

/** `stop` means every other message would fail the same way, so a batch should not go on. */
export type WhatsAppResult = { ok: true; id: string } | { ok: false; stop: boolean; detail: string };

/** Problems with the account, the template, or a limit, rather than with one subscriber's number. */
const ACCOUNT_PROBLEMS: Record<number, string> = {
  0: "The WhatsApp access token is not valid.",
  3: "The WhatsApp access token is not allowed to send messages.",
  4: "WhatsApp's sending limit is reached. Try again later.",
  10: "The WhatsApp access token is not allowed to send messages.",
  190: "The WhatsApp access token has expired.",
  368: "Meta has restricted this WhatsApp account.",
  80007: "WhatsApp's sending limit is reached. Try again later.",
  130429: "WhatsApp's sending limit is reached. Try again later.",
  131005: "The WhatsApp access token is not allowed to send messages.",
  131031: "Meta has restricted this WhatsApp account.",
  131042: "There is a problem with the payment method on the WhatsApp account.",
  131045: "The sending number is not registered with WhatsApp.",
  131048: "WhatsApp's sending limit is reached. Try again later.",
  131057: "The WhatsApp account is under maintenance. Try again later.",
  131064: "WhatsApp's sending limit is reached. Try again later.",
  132000: "The WhatsApp template does not match the one this app expects.",
  132001: "The WhatsApp template is not approved yet, or its name or language is different.",
  132007: "Meta has refused the WhatsApp template.",
  132012: "The WhatsApp template does not match the one this app expects.",
  132015: "Meta has paused the WhatsApp template.",
  132016: "Meta has stopped the WhatsApp template.",
  133010: "The sending number is not registered with WhatsApp.",
};

/** Why one subscriber's message did not arrive, in words for the desk. */
export function whatsAppFailure(code: number) {
  if (code === 131026) return "This number may not be on WhatsApp.";
  if (code === 131030) return "This number is not on the test list of the WhatsApp account.";
  if (code === 131056) return "Too many messages went to this number. Try again later.";
  if (code === 130403) return "This number is blocked on the WhatsApp account.";
  return ACCOUNT_PROBLEMS[code] ?? `WhatsApp did not deliver it (code ${code}).`;
}

async function post(body: object): Promise<WhatsAppResult> {
  let response: Response;
  try {
    response = await fetch(`${apiUrl()}/${setting("WHATSAPP_PHONE_ID")}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${setting("WHATSAPP_TOKEN")}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return { ok: false, stop: true, detail: "WhatsApp could not be reached. Try again in a few minutes." };
  }
  const answer = (await response.json().catch(() => null)) as { messages?: { id?: string }[]; error?: { code?: number } } | null;
  if (response.ok) return { ok: true, id: answer?.messages?.[0]?.id ?? "" };
  const code = Number(answer?.error?.code ?? -1);
  // The code only. Meta's own text can repeat the phone number.
  console.error(`whatsapp refused: http ${response.status} code ${code}`);
  if (response.status >= 500 || code === -1) return { ok: false, stop: true, detail: "WhatsApp is not working right now. Try again in a few minutes." };
  const stop = code in ACCOUNT_PROBLEMS || response.status === 401 || (code >= 200 && code < 300);
  return { ok: false, stop, detail: stop && !(code in ACCOUNT_PROBLEMS) ? ACCOUNT_PROBLEMS[10] : whatsAppFailure(code) };
}

/** Sends the approved payment reminder. `values` are in the order of the template's {{1}}, {{2}}, and so on. */
export async function sendWhatsAppReminder(phone: string, values: string[]): Promise<WhatsAppResult> {
  if (!whatsAppRemindersReady()) return { ok: false, stop: true, detail: "Automatic WhatsApp is not connected yet." };
  const to = whatsAppNumber(phone);
  if (!to) return { ok: false, stop: false, detail: "There is no valid 10-digit mobile number." };
  return post({
    messaging_product: "whatsapp",
    to,
    type: "template",
    template: {
      name: setting("WHATSAPP_REMINDER_TEMPLATE"),
      language: { code: setting("WHATSAPP_REMINDER_LANGUAGE") || "en" },
      components: [{ type: "body", parameters: values.map((text) => ({ type: "text", text })) }],
    },
  });
}

/** Meta signs each callback with the app secret, so nobody else can change a delivery status. */
export function whatsAppSignatureValid(raw: string, header: string) {
  const secret = setting("WHATSAPP_APP_SECRET");
  if (!secret) return false;
  const expected = Buffer.from(`sha256=${crypto.createHmac("sha256", secret).update(raw).digest("hex")}`);
  const given = Buffer.from(header);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/** The answer to Meta's one-time check of the callback address, or null when the token is wrong. */
export function whatsAppChallenge(params: URLSearchParams) {
  const token = setting("WHATSAPP_VERIFY_TOKEN");
  if (!token || params.get("hub.mode") !== "subscribe" || params.get("hub.verify_token") !== token) return null;
  return params.get("hub.challenge") ?? "";
}

/** Sends a sign-in code on WhatsApp when the server has a WhatsApp connection. */
export async function sendWhatsAppCode(
  phone: string,
  code: string,
): Promise<{ ok: true } | { ok: false; reason: "unconfigured" | "failed" }> {
  if (!whatsAppConfigured()) return { ok: false, reason: "unconfigured" };
  const to = digits(phone);
  if (to.length < 11) return { ok: false, reason: "failed" };
  const template = process.env.WHATSAPP_OTP_TEMPLATE?.trim();
  const body = template
    ? {
        messaging_product: "whatsapp",
        to,
        type: "template",
        template: {
          name: template,
          language: { code: "en" },
          components: [{ type: "body", parameters: [{ type: "text", text: code }] }],
        },
      }
    : {
        messaging_product: "whatsapp",
        to,
        type: "text",
        text: {
          preview_url: false,
          body: `Your Zignal Connect sign-in code is ${code}. It works for 10 minutes. If you did not try to sign in, ignore this message.`,
        },
      };
  const sent = await post(body);
  return sent.ok ? { ok: true } : { ok: false, reason: "failed" };
}
