import { readOfferUnsubscribeToken } from "@/lib/auth";
import { one, run } from "@/lib/db";

function escapeHtml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function page(title: string, body: string, status = 200) {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;background:#f3efe7;font-family:'Segoe UI',Arial,sans-serif;color:#1c1916;">
  <main style="max-width:480px;margin:64px auto;padding:32px;background:#fffdf8;border-radius:16px;">
    <h1 style="margin:0 0 12px;font-family:Georgia,Palatino,serif;font-size:24px;">${escapeHtml(title)}</h1>
    ${body}
  </main>
</body>
</html>`;
  return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

function brandFor(customerId: number) {
  return (
    one<{ name: string }>(
      `SELECT p.name
       FROM customers c JOIN users u ON u.id = c.user_id JOIN providers p ON p.id = u.provider_id
       WHERE c.id = ?`,
      customerId,
    )?.name ?? ""
  );
}

const BAD_LINK = page("This link does not work", "<p>The link is incomplete or has been changed. Sign in to your portal to turn offers off.</p>", 400);

/** Shows a confirm button, so a mail scanner that opens links does not turn offers off on its own. */
export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get("t") ?? "";
  const customerId = readOfferUnsubscribeToken(token);
  if (!customerId) return BAD_LINK;
  const brand = brandFor(customerId) || "your provider";
  return page(
    "Stop offer emails?",
    `<p style="line-height:1.5;color:#6f675e;">You will no longer get new plans and special offers from ${escapeHtml(brand)}. Bills and payment reminders still arrive.</p>
    <form method="post" style="margin-top:20px;">
      <input type="hidden" name="t" value="${escapeHtml(token)}" />
      <button type="submit" style="background:#14261e;color:#f6f1e8;border:0;border-radius:999px;padding:12px 22px;font-size:15px;cursor:pointer;">Stop offers</button>
    </form>`,
  );
}

export async function POST(request: Request) {
  const url = new URL(request.url);
  let token = url.searchParams.get("t") ?? "";
  if (!token) {
    const form = await request.formData().catch(() => null);
    token = String(form?.get("t") ?? "");
  }
  const customerId = readOfferUnsubscribeToken(token);
  if (!customerId) return BAD_LINK;
  run("UPDATE customers SET offers_opt_out = 1 WHERE id = ?", customerId);
  const brand = brandFor(customerId) || "your provider";
  return page(
    "Offers are turned off",
    `<p style="line-height:1.5;color:#6f675e;">You will not get offer emails from ${escapeHtml(brand)} any more. Bills and payment reminders still arrive. You can turn offers back on from your portal.</p>`,
  );
}
