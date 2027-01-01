import Link from "next/link";
import { importCustomers, resendWelcomes } from "@/lib/actions";
import { KeepForm } from "@/components/keep-form";
import { SubmitButton } from "@/components/submit-button";
import { Banner } from "@/components/ui";
import { requireRole } from "@/lib/auth";
import { limitLabel, planForBook } from "@/lib/entitlements";
import { formatDate } from "@/lib/format";
import { welcomeReport } from "@/lib/welcome";
import { getImportReport, getProvider, getUsage, listChargeCatalogue, listDiscountCatalogue, listPlans } from "@/lib/queries";

export const metadata = { title: "Import" };

export default async function ImportPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; notice?: string; batch?: string }>;
}) {
  const session = await requireRole("admin");
  const query = await searchParams;
  const usage = getUsage(session.providerId);
  const provider = getProvider(session.providerId);
  const plans = listPlans(session.providerId);
  const charges = listChargeCatalogue(session.providerId);
  const discounts = listDiscountCatalogue(session.providerId);
  const report = getImportReport(session.providerId, query.batch ? Number(query.batch) : undefined);
  const welcome = welcomeReport(session.providerId, report?.batch.id);

  return (
    <>
      <header className="page-head">
        <div>
          <div className="head-line">
            <Link className="btn small" href="/provider/subscriber">
              ← All subscribers
            </Link>
            <h1>Import subscribers</h1>
          </div>
          <p>
            {usage.trial.active
              ? `The first month is free, so this file can bring in the whole list. ${usage.catalog.label} holds ${limitLabel(usage.customerCap)}.`
              : `${usage.customers} of ${limitLabel(usage.customerCap)} used on ${usage.catalog.label}. Overflow allows ${limitLabel(usage.overflowCap)}. ${usage.overflowSlots} can be added from this file.`}
          </p>
          {usage.trial.active && usage.customers > usage.overflowCap ? (
            <p className="fine">
              This book has {usage.customers} subscribers, so {usage.catalog.label} will not cover it. Upgrade to{" "}
              {planForBook(usage.customers)} before {formatDate(usage.trial.ends)}.{" "}
              <Link href="/provider/upgrade">Upgrade</Link>
            </p>
          ) : null}
        </div>
        <a className="btn" href="/provider/import/template">
          Download template
        </a>
      </header>
      <Banner error={query.error} notice={query.notice} />
      <section className="split">
        <article className="card">
          <h2>Upload</h2>
          {plans.length === 0 ? (
            <p className="banner info" style={{ margin: 0 }}>
              Import or add your internet plans before subscribers. The spreadsheet matches plan names from your catalogue.{" "}
              <Link href="/provider/plans">Import plans</Link>
              {" · "}
              <Link href="/provider/plans?tab=plan">Add a plan</Link>
            </p>
          ) : (
            <KeepForm action={importCustomers} className="stack">
              <fieldset className="stack import-pay">
                <legend>How will subscribers pay?</legend>
                {provider?.collect_upi ? (
                  <p className="fine">
                    Subscribers can pay by UPI to <strong>{provider.collect_upi}</strong> or in cash. To change or remove the UPI ID, use{" "}
                    <Link href="/provider/settings">Settings</Link>.
                  </p>
                ) : (
                  <p className="fine">
                    Cash is always shown. Add your business UPI ID and subscribers also get a UPI QR code on their Pay page. Leave it blank and they see cash only. You can add it
                    later in <Link href="/provider/settings">Settings</Link>.
                  </p>
                )}
                {session.isOwner && !provider?.collect_upi ? (
                  <>
                    <label className="field">
                      <span>UPI ID (optional)</span>
                      <input name="collect_upi" placeholder="harbourfiber@okhdfcbank" autoComplete="off" inputMode="email" maxLength={120} />
                    </label>
                    <label className="field">
                      <span>Payee name shown in the UPI app (optional)</span>
                      <input name="collect_payee" placeholder={session.brandName} autoComplete="off" maxLength={60} />
                    </label>
                  </>
                ) : null}
              </fieldset>
              <label className="field">
                <span>Spreadsheet file</span>
                <input name="workbook" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required />
              </label>
              <SubmitButton pendingLabel="Importing…">Import subscribers</SubmitButton>
            </KeepForm>
          )}
          <div className="stack after-form">
            <strong>Use the template tabs.</strong>
            <ol className="fine info-list">
              <li>The file has four tabs: Account, Internet plan, One-time charge, and Discount. The same user_id ties the rows together. Upload it again for a user_id that is already on the desk to add plans, charges, and discounts, and to change the name, mobile, address, city, state, PIN code, area, or PPPoE username. A blank cell changes nothing. Billing and reminder settings of an existing subscriber stay as they are.</li>
              <li>PPPoE username is the subscriber's login on your MikroTik router or RADIUS. Without it, the app cannot turn that line on or off. Each subscriber needs their own. To add them for existing subscribers, fill in user_id and PPPoE username on the Account tab and leave the rest blank.</li>
              <li>Every Account row needs a user_id, unique on this desk, such as amehta1 for Arjun Mehta: 3 to 32 lowercase letters, numbers, and . _ -, starting with a letter. The email is still the portal login.</li>
              <li>Leave state blank if you do not have it. The app fills it in from the PIN code.</li>
              <li>Internet plan names, one-time charge names, and discount names must already be on the Catalogue page. This file does not create them. Those columns, plus bill cycle, account category, send payment reminder, disconnect on non pay, and Internet Plan frequency, are dropdowns in the template. Download the template again after you add a plan, charge, or discount.</li>
              <li>Put one customer on Account. The first Internet plan row for that user_id is the main plan. Another row with the same user_id adds another plan.</li>
              <li>Leave the plan amount blank to use the catalogue price for that frequency. Leave a charge amount or tax blank to use the catalogue charge.</li>
              <li>A discount row needs only the user_id and the catalogue discount name. What it applies to, and the value, come from the catalogue.</li>
              <li>Dates can be YYYY-MM-DD or DD/MM/YYYY. The renewal date is set from the activation date, or the account installation date, plus that plan's frequency. Leave a charge date blank to use the account installation date.</li>
              <li>Bill cycle and Internet Plan frequency are Weekly, Bi-weekly, Monthly, Quarterly, Bi-annual, or Annual. Leave the plan frequency blank to follow the bill cycle. Account category, send payment reminder, and disconnect on non pay are chosen from the dropdown. PIN code is 6 digits.</li>
              <li>Tax on invoice is a dropdown: Included, 5%, 12%, 18%, or 22%. Included means tax is already in the price.</li>
            </ol>
          </div>
          <p className="fine">
            Internet plans this file can use: {plans.map((plan) => plan.name).join(", ") || "none yet"}.
          </p>
          <p className="fine">
            One-time charges: {charges.map((charge) => charge.name).join(", ") || "none yet"}. Discounts: {discounts.map((discount) => discount.name).join(", ") || "none yet"}.{" "}
            <Link href="/provider/plans">Open the catalogue</Link>
          </p>
        </article>
        <div className="stack">
        {welcome.sent + welcome.onTheWay + welcome.missing.length > 0 ? (
          <article className="card" id="welcome">
            <h2>Welcome emails</h2>
            <p className="fine">A new subscriber gets their sign-in details in this email, and nowhere else.</p>
            {welcome.sent > 0 ? <p>{welcome.sent} sent to subscribers from the last import.</p> : null}
            {welcome.onTheWay > 0 ? (
              <p>
                {welcome.onTheWay} {welcome.connected ? "on the way. " : "waiting, because email is not connected yet. "}
                <Link href="/provider/import">Refresh</Link>
              </p>
            ) : null}
            {welcome.missing.length > 0 ? (
              <>
                <p className="banner bad">
                  {welcome.missing.length} {welcome.missing.length === 1 ? "subscriber has" : "subscribers have"} not got their welcome email.{" "}
                  {welcome.stopped > 0 ? "The app stops trying after 3 days. " : "The app keeps trying for 3 days. "}
                  If an address is wrong, correct it on the subscriber&apos;s page and the email goes out again.
                </p>
                <form action={resendWelcomes}>
                  <SubmitButton className="btn small" pendingLabel="Sending…">
                    Send again
                  </SubmitButton>
                </form>
                <div className="table-wrap" style={{ maxHeight: 360, overflowY: "auto" }}>
                  <table>
                    <thead>
                      <tr>
                        <th>Subscriber</th>
                        <th>What happened</th>
                      </tr>
                    </thead>
                    <tbody>
                      {welcome.missing.map((person) => (
                        <tr key={person.customer_id}>
                          <td>
                            <Link className="rowlink" href={`/provider/subscriber/${person.customer_id}`}>
                              {person.name}
                            </Link>
                            <div className="fine">{person.email}</div>
                          </td>
                          <td>{person.problem || "Not sent."}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : null}
          </article>
        ) : null}
        <article className="card">
          <h2>Last import</h2>
          {!report ? (
            <p className="fine">Nothing has been imported on this desk yet.</p>
          ) : (
            <>
              <p>
                {report.batch.imported} added{report.batch.updated ? `, ${report.batch.updated} updated` : ""}, {report.batch.skipped} skipped.
              </p>
              {report.changes.length > 0 ? (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Row</th>
                        <th>What changed</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.changes.map((change) => (
                        <tr key={`${change.line}-${change.message}`}>
                          <td>{change.line}</td>
                          <td>{change.message}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
              {report.issues.length === 0 ? (
                <p className="fine">Every row in that file was accepted.</p>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Row</th>
                        <th>Why it was skipped</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.issues.map((issue) => (
                        <tr key={`${issue.line}-${issue.message}`}>
                          <td>{issue.line}</td>
                          <td>{issue.message}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </article>
        </div>
      </section>
    </>
  );
}
