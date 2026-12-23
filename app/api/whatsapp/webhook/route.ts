import { whatsAppChallenge, whatsAppSignatureValid } from "@/lib/whatsapp";
import { applyWhatsAppStatuses } from "@/lib/whatsapp-reminders";

export const dynamic = "force-dynamic";

/** Meta calls this once, when the callback address is saved. */
export function GET(request: Request) {
  const challenge = whatsAppChallenge(new URL(request.url).searchParams);
  if (challenge === null) return new Response("Forbidden", { status: 403 });
  return new Response(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
}

/** Meta reports here whether each message was delivered, read, or failed. Replies from subscribers are not kept. */
export async function POST(request: Request) {
  const raw = await request.text();
  if (!whatsAppSignatureValid(raw, request.headers.get("x-hub-signature-256") ?? "")) return new Response("Invalid signature", { status: 401 });
  let event: Parameters<typeof applyWhatsAppStatuses>[0] | null;
  try {
    event = JSON.parse(raw);
  } catch {
    event = null;
  }
  if (!event) return new Response("Bad request", { status: 400 });
  applyWhatsAppStatuses(event);
  return new Response("OK", { status: 200 });
}
