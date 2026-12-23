import Link from "next/link";
import { requestPasswordReset } from "@/lib/actions";
import { KeepForm } from "@/components/keep-form";
import { Banner } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";

export const metadata = { title: "Forgot password" };

export default async function ForgotPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; sent?: string }>;
}) {
  const { error, sent } = await searchParams;
  return (
    <main className="auth-page">
      <div className="panel-card">
        <h2>Forgot password</h2>
        {sent === "1" ? (
          <p className="fine">
            If that email is on an account, a link to set a new password is on its way. It works once, for 15 minutes. Nothing
            arrived after a few minutes? Check spam, or write to support@zignalconnect.com.
          </p>
        ) : (
          <>
            <p className="fine">Enter the email you use to sign in. A link to set a new password is sent only to that inbox.</p>
            <div style={{ height: 16 }} />
            <Banner error={error} />
            <KeepForm action={requestPasswordReset} className="stack">
              <label className="field">
                <span>Email</span>
                <input name="email" type="email" autoComplete="username" required placeholder="you@example.com" />
              </label>
              <SubmitButton pendingLabel="Sending…">Send reset email</SubmitButton>
            </KeepForm>
          </>
        )}
        <p className="fine" style={{ marginTop: 14 }}>
          <Link href="/">Back to sign in</Link>
        </p>
      </div>
    </main>
  );
}
