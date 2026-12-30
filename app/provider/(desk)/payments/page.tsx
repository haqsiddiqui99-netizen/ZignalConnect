import Link from "next/link";
import { importPayments, recordHeldPayment, skipHeldPayments } from "@/lib/actions";
import { KeepForm } from "@/components/keep-form";
import { SubmitButton } from "@/components/submit-button";
import { Banner } from "@/components/ui";
import { requireRole } from "@/lib/auth";
import { formatDate, formatInr } from "@/lib/format";
import { listHeldPayments } from "@/lib/payment-import";
import { getImportReport } from "@/lib/queries";

export const metadata = { title: "Import payments" };

export default async function ImportPaymentsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; notice?: string; batch?: string }>;
}) {
  const session = await requireRole("admin");
  const query = await searchParams;
  const report = getImportReport(session.providerId, query.batch ? Number(query.batch) : undefined, "payments");
  const held = listHeldPayments(session.providerId);

  return (
    <>
      <header className="page-head">
        <div>
          <div className="head-line">
            <Link className="btn small" href="/provider/subscriber">
              ← All subscribers
            </Link>
            <h1>Import payments</h1>
          </div>
          <p>Record payments for subscribers who are already on this desk. Each row is one payment.</p>
        </div>
        <a className="btn" href="/provider/payments/template">
          Download template
        </a>
      </header>
      <Banner error={query.error} notice={query.notice} />
      {held.length > 0 ? (
        <article className="card">
          <h2>Check these payments</h2>
          <p className="fine">
            {held.length === 1 ? "This row is" : "These rows are"} not recorded yet. Record {held.length === 1 ? "it" : "one"} only if it is a real, separate payment.
            Until you decide, the subscriber gets no automatic disconnect.
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Subscriber</th>
                  <th>Payment</th>
                  <th>What to check</th>
                  <th>Decide</th>
                </tr>
              </thead>
              <tbody>
                {held.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <Link className="rowlink" href={`/provider/subscriber/${row.customerId}?tab=payment`}>
                        {row.name}
                      </Link>
                      <div className="fine">
                        {row.userCode} · row {row.line}
                      </div>
                    </td>
                    <td>
                      {formatInr(row.amount)} by {row.method}
                      <div className="fine">
                        {formatDate(row.paidOn)}
                        {row.reference ? ` · ${row.reference}` : ""}
                      </div>
                    </td>
                    <td>{row.reasons.length > 0 ? row.reasons.map((reason) => <div key={reason}>{reason}</div>) : "Nothing stands against this row any more."}</td>
                    <td>
                      <div className="claim-actions">
                        <form action={recordHeldPayment}>
                          <input type="hidden" name="held_id" value={row.id} />
                          <input type="hidden" name="token" value={row.token} />
                          <SubmitButton className="btn small" pendingLabel="Recording…">
                            {row.reasons.length > 0 ? "Record anyway" : "Record"}
                          </SubmitButton>
                        </form>
                        <form action={skipHeldPayments}>
                          <input type="hidden" name="held_id" value={row.id} />
                          <SubmitButton className="btn small" pendingLabel="Skipping…">
                            Skip
                          </SubmitButton>
                        </form>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {held.length > 1 ? (
            <form action={skipHeldPayments} className="after-form">
              <input type="hidden" name="up_to" value={held[held.length - 1].id} />
              <SubmitButton className="btn small" pendingLabel="Skipping…">
                Skip all {held.length}
              </SubmitButton>
            </form>
          ) : null}
        </article>
      ) : null}
      <section className="split">
        <article className="card">
          <h2>Upload</h2>
          <KeepForm action={importPayments} className="stack">
            <label className="field">
              <span>Spreadsheet file</span>
              <input name="workbook" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required />
            </label>
            <SubmitButton pendingLabel="Importing…">Import payments</SubmitButton>
          </KeepForm>
          <div className="stack after-form">
            <strong>Use the Payments tab.</strong>
            <ol className="fine info-list">
              <li>user_id finds the subscriber, such as amehta1. When mobile or name is filled in, it has to match that subscriber. A blank user_id can match on mobile alone.</li>
              <li>Source is a dropdown: UPI, Cash, or Internet.</li>
              <li>Payment amount is whole rupees. Date can be YYYY-MM-DD or DD/MM/YYYY, and not in the future.</li>
              <li>Transaction id is stored on the receipt. Leave it blank for cash and a reference is created. The same transaction id is not recorded twice.</li>
              <li>A smaller amount is a part payment and comes off the balance. The payment that clears the balance moves the renewal date, the same as recording it on the subscriber. </li>
              <li>A row waits for your answer when a similar payment is already recorded, the amount is more than what is due, or the date is more than a year old.</li>
              <li>A UPI payment the subscriber already reported is confirmed when its transaction id and amount match.</li>
            </ol>
          </div>
        </article>
        <article className="card">
          <h2>Last import</h2>
          {!report ? (
            <p className="fine">No payments have been imported on this desk yet.</p>
          ) : (
            <>
              <p>
                {report.batch.imported} recorded, {report.batch.skipped} skipped{report.held > 0 ? `, ${report.held} held back for a check` : ""}.
              </p>
              {report.changes.map((change) => (
                <p className="fine" key={`${change.line}-${change.message}`}>
                  {change.message}
                </p>
              ))}
              {report.issues.length === 0 ? (
                <p className="fine">No row was skipped.</p>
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
      </section>
    </>
  );
}
