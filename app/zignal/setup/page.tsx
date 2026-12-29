import { redirect } from "next/navigation";
import QRCode from "qrcode";
import { confirmOperatorCode, logout } from "@/lib/actions";
import { getOperatorBeforeCode } from "@/lib/auth";
import { operatorCodeOn, pendingOperatorSecret } from "@/lib/operator-code";
import { recoveryCodes, totpLink } from "@/lib/totp";
import { KeepForm } from "@/components/keep-form";
import { SubmitButton } from "@/components/submit-button";
import { Banner } from "@/components/ui";

export const metadata = { title: "Set up your sign-in code", robots: { index: false } };

export default async function OperatorCodeSetup({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const session = await getOperatorBeforeCode();
  if (!session) redirect("/");
  if (operatorCodeOn(session.uid)) redirect("/zignal");
  const { error } = await searchParams;
  const secret = pendingOperatorSecret(session.uid);
  const qr = await QRCode.toString(totpLink(secret, session.email), { type: "svg", margin: 1, width: 196, color: { dark: "#14261e", light: "#ffffff" } });

  return (
    <main className="app-main" style={{ maxWidth: 720, margin: "0 auto" }}>
      <header className="page-head">
        <div>
          <h1>Set up your sign-in code</h1>
          <p>This login opens every ISP on Zignal Connect, so it needs a code from your phone as well as the password.</p>
        </div>
      </header>
      <Banner error={error} />
      <article className="card">
        <h2>1. Scan this with an authenticator app</h2>
        <p className="fine">Google Authenticator, Microsoft Authenticator and similar apps all work. In the app, add an account and scan the square.</p>
        <div style={{ width: 196 }} role="img" aria-label="QR code for your authenticator app" dangerouslySetInnerHTML={{ __html: qr }} />
        <p className="fine">
          If you cannot scan it, type this key into the app: <code>{secret.match(/.{4}/g)?.join(" ")}</code>
        </p>
      </article>
      <article className="card">
        <h2>2. Save these recovery codes</h2>
        <p className="fine">If you lose your phone, each of these signs you in once in place of the app&apos;s code. They are shown only on this page. Keep them somewhere safe, away from your phone.</p>
        <pre>{recoveryCodes(secret).join("\n")}</pre>
      </article>
      <article className="card">
        <h2>3. Enter the code the app shows</h2>
        <KeepForm action={confirmOperatorCode} className="stack">
          <label className="field">
            <span>6-digit code</span>
            <input name="code" inputMode="numeric" autoComplete="one-time-code" required minLength={6} maxLength={7} />
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input type="checkbox" required style={{ width: "auto" }} /> I have saved the recovery codes
          </label>
          <SubmitButton>Turn on and continue</SubmitButton>
        </KeepForm>
        <form action={logout} style={{ marginTop: 14 }}>
          <button className="linkish" type="submit">
            Sign out
          </button>
        </form>
      </article>
    </main>
  );
}
