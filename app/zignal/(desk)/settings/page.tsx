import { backUpDatabase, changeOperatorPassword, resetOperatorCode, restorePlanCoupon, retirePlanCoupon, saveOperatorSettings, savePlanCoupon, savePlatformProfile } from "@/lib/actions";
import { requireOperator } from "@/lib/auth";
import { backupStatus } from "@/lib/backup";
import { KeepForm } from "@/components/keep-form";
import { MIN_PASSWORD, PASSWORD_HINT } from "@/lib/password-rule";
import { SubmitButton } from "@/components/submit-button";
import { Banner } from "@/components/ui";
import { formatInr, formatStamp } from "@/lib/format";
import { getPlatformProfile, listOpenDesks, listPlanCoupons } from "@/lib/queries";
import { INDIAN_STATES } from "@/lib/tax";

export const metadata = { title: "Settings" };

const BACKUP_KIND = { daily: "Daily", manual: "Made by hand", update: "Before an update" };

export default async function OperatorSettings({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; notice?: string }>;
}) {
  const session = await requireOperator();
  const query = await searchParams;
  const company = getPlatformProfile();
  const coupons = listPlanCoupons();
  const desks = listOpenDesks();
  const backups = backupStatus();

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Settings</h1>
          <p>Your name, theme, and password for the Zignal Connect desk.</p>
        </div>
      </header>
      <Banner error={query.error} notice={query.notice} />
      <section className="split">
        <article className="card">
          <h2>Your details</h2>
          <KeepForm action={saveOperatorSettings} className="stack">
            <label className="field">
              <span>Name</span>
              <input name="name" required defaultValue={session.name} />
            </label>
            <label className="field">
              <span>Sign-in email</span>
              <input value={session.email} disabled readOnly />
            </label>
            <label className="field">
              <span>Theme</span>
              <select name="theme" defaultValue={session.theme}>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
            </label>
            <SubmitButton className="btn small">Save details</SubmitButton>
          </KeepForm>
        </article>
        <article className="card">
          <h2>Password</h2>
          <KeepForm action={changeOperatorPassword} className="stack">
            <label className="field">
              <span>Current password</span>
              <input name="current_password" type="password" autoComplete="current-password" required />
            </label>
            <label className="field">
              <span>New password</span>
              <input name="new_password" type="password" autoComplete="new-password" required minLength={MIN_PASSWORD} />
              <span className="fine">{PASSWORD_HINT.desk}</span>
            </label>
            <label className="field">
              <span>Confirm</span>
              <input name="confirm_password" type="password" autoComplete="new-password" required minLength={MIN_PASSWORD} />
            </label>
            <SubmitButton className="btn small">Update password</SubmitButton>
          </KeepForm>
          <details className="add-fold">
            <summary>Set up a new phone</summary>
            <KeepForm action={resetOperatorCode} className="stack">
              <p className="fine">Your sign-in code moves to a new authenticator app. The old app and the old recovery codes stop working.</p>
              <label className="field">
                <span>Current password</span>
                <input name="current_password" type="password" autoComplete="current-password" required />
              </label>
              <SubmitButton className="btn small">Continue</SubmitButton>
            </KeepForm>
          </details>
        </article>
      </section>
      <article className="card" style={{ maxWidth: 720 }}>
        <h2>Database backups</h2>
        <p className="fine">
          A copy of every ISP&apos;s data is made each day and before each update. The last 14 daily copies stay on the server.
        </p>
        {backups.bucket ? null : (
          <p>
            <strong>These copies are only on this server.</strong> If its storage is lost, they are lost too. Set the BACKUP_S3 variables to keep a
            copy outside it. Until then, download one regularly.
          </p>
        )}
        {backups.ownKey ? null : (
          <p>
            <strong>DATA_KEY is not set.</strong> If the server&apos;s storage is lost, bank details and router passwords in a backup cannot be read.
          </p>
        )}
        <form action={backUpDatabase}>
          <SubmitButton className="btn small" pendingLabel="Backing up…">
            Back up now
          </SubmitButton>
        </form>
        {backups.files.length === 0 ? <p className="fine">No backup has been made yet.</p> : null}
        <div className="list" style={{ marginTop: 16 }}>
          {backups.files.map((file) => (
            <div key={file.name} className="reminder">
              <strong>{formatStamp(file.stamp)}</strong>
              <span className="fine" style={{ display: "block" }}>
                {BACKUP_KIND[file.kind]} · {Math.max(1, Math.round(file.size / 1024)).toLocaleString("en-IN")} KB
                {backups.bucket ? (file.sentAt ? " · Also outside the server" : " · Not sent outside the server yet") : ""}
              </span>
              <a href={`/zignal/backup/${file.name}`} download>
                Download
              </a>
            </div>
          ))}
        </div>
        <p className="fine">A backup holds every ISP&apos;s customer details. Keep downloads somewhere private.</p>
      </article>
      <article className="card" style={{ maxWidth: 720 }}>
        <h2>Receipt details</h2>
        <p className="fine">
          These details are printed on the receipt a provider downloads after paying Zignal. Leave GSTIN blank until the
          business is registered. GST is then added on top of new desk fees at 18%.
        </p>
        <KeepForm action={savePlatformProfile} className="stack">
          <label className="field">
            <span>Legal name</span>
            <input name="legal_name" required defaultValue={company.legal_name} />
          </label>
          <label className="field">
            <span>GSTIN</span>
            <input name="gstin" defaultValue={company.gstin} placeholder="22AAAAA0000A1Z5" maxLength={15} />
          </label>
          <label className="field">
            <span>Address</span>
            <input name="address" defaultValue={company.address} />
          </label>
          <div className="row-2">
            <label className="field">
              <span>City</span>
              <input name="city" defaultValue={company.city} />
            </label>
            <label className="field">
              <span>State</span>
              <select name="state" defaultValue={company.state}>
                <option value="">Not set</option>
                {INDIAN_STATES.map((state) => (
                  <option key={state}>{state}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="row-2">
            <label className="field">
              <span>Phone</span>
              <input name="phone" defaultValue={company.phone} />
            </label>
            <label className="field">
              <span>Email</span>
              <input name="email" type="email" defaultValue={company.email} />
            </label>
          </div>
          <SubmitButton className="btn small">Save receipt details</SubmitButton>
        </KeepForm>
      </article>
      <article className="card" style={{ maxWidth: 720 }}>
        <h2>Desk promo codes</h2>
        <p className="fine">
          A provider enters a code on the plan payment page. Choose one ISP to keep it off every other desk. That desk can use it once. Leave it as Any ISP and every desk can use it until you turn it off. Turn on makes an off code work again. A desk that already used a one-ISP code cannot use it a second time.
        </p>
        <KeepForm action={savePlanCoupon} className="stack">
          <div className="row-2">
            <label className="field">
              <span>Code</span>
              <input name="code" required minLength={3} maxLength={20} placeholder="WELCOME10" />
            </label>
            <label className="field">
              <span>Discount</span>
              <input name="value" type="number" min={1} required placeholder="10" />
            </label>
          </div>
          <div className="row-2">
            <label className="field">
              <span>Kind</span>
              <select name="mode" defaultValue="percent">
                <option value="percent">Percent off</option>
                <option value="amount">Rupees off</option>
              </select>
            </label>
            <label className="field">
              <span>ISP</span>
              <select name="provider_id" defaultValue="0">
                <option value="0">Any ISP</option>
                {desks.map((desk) => (
                  <option key={desk.id} value={desk.id}>
                    {desk.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <SubmitButton className="btn small">Add promo</SubmitButton>
        </KeepForm>
        {coupons.length > 0 ? (
          <div className="list" style={{ marginTop: 16 }}>
            {coupons.map((coupon) => (
              <div key={coupon.id} className="reminder">
                <strong>{coupon.code}</strong>
                <span className="fine" style={{ display: "block" }}>
                  {coupon.mode === "percent" ? `${coupon.value}% off` : `${formatInr(coupon.value)} off`}
                  {" · "}
                  {coupon.provider_id > 0 ? `${coupon.provider_name || "One ISP"} · once` : "Any ISP"}
                  {coupon.active ? "" : " · off"}
                </span>
                <span className="fine" style={{ display: "block" }}>
                  Created {coupon.created_at ? formatStamp(coupon.created_at) : "—"}
                  {coupon.deactivated_at ? ` · Turned off ${formatStamp(coupon.deactivated_at)}` : ""}
                </span>
                <span className="fine" style={{ display: "block" }}>
                  {coupon.desks === 0
                    ? "No desk has used this code."
                    : `${coupon.desks} ${coupon.desks === 1 ? "desk" : "desks"} (${coupon.desk_names}) · ${formatInr(coupon.discount)} off${coupon.paid_discount > 0 ? ` · ${formatInr(coupon.paid_discount)} on a paid plan` : " · none paid yet"}`}
                </span>
                <form action={coupon.active ? retirePlanCoupon : restorePlanCoupon} style={{ marginTop: 8 }}>
                  <input type="hidden" name="coupon_id" value={coupon.id} />
                  <SubmitButton className="btn small" pendingLabel="Saving…">
                    {coupon.active ? "Turn off" : "Turn on"}
                  </SubmitButton>
                </form>
              </div>
            ))}
          </div>
        ) : null}
      </article>
    </>
  );
}
