import { confirmDeskPayment, dropDoubleDeskFee, payInvoiceOnline, rejectDeskPayment, reportDeskPayment } from "@/lib/actions";
import { KeepForm } from "@/components/keep-form";
import { SubmitButton } from "@/components/submit-button";
import { formatDate, formatInr, formatStamp } from "@/lib/format";
import type { DeskCharge } from "@/lib/receipts";

function periodLabel(period: string) {
  const [y, m] = period.split("-").map(Number);
  return new Date(y, (m || 1) - 1, 1).toLocaleDateString("en-IN", { month: "short", year: "numeric" });
}

/** What an invoice is for: the days of the plan, or the month of the extra subscribers and staff. */
export function deskFeeFor(charge: Pick<DeskCharge, "period" | "term" | "covers_from" | "covers_to">) {
  if (charge.term && charge.covers_to) return `${formatDate(charge.covers_from)} to ${formatDate(charge.covers_to)}`;
  return periodLabel(charge.period);
}

type Flags = Pick<DeskCharge, "id" | "reported_at" | "reported_method" | "reported_reference" | "twice">;

/** What Zignal should look at on an open invoice: a payment the ISP has reported, or days that were paid twice. */
export function DeskFeeFlags({ charge, back }: { charge: Flags; back: string }) {
  return (
    <>
      {charge.reported_at ? (
        <div className="stack" style={{ margin: "12px 0" }}>
          <p>
            The ISP says it paid by {charge.reported_method} on {formatStamp(charge.reported_at)}
            {charge.reported_reference ? `, reference ${charge.reported_reference}` : ""}. Check that the money arrived, then record it.
          </p>
          <form action={rejectDeskPayment}>
            <input type="hidden" name="desk_payment_id" value={charge.id} />
            <input type="hidden" name="return_to" value={back} />
            <SubmitButton className="btn small" pendingLabel="Saving…">
              Not received
            </SubmitButton>
          </form>
        </div>
      ) : null}
      {charge.twice ? (
        <div className="stack" style={{ margin: "12px 0" }}>
          <p>The ISP also paid online for these days, so this may be charged twice.</p>
          <form action={dropDoubleDeskFee}>
            <input type="hidden" name="desk_payment_id" value={charge.id} />
            <input type="hidden" name="return_to" value={back} />
            <SubmitButton className="btn small" pendingLabel="Saving…">
              Take the plan fee off
            </SubmitButton>
          </form>
        </div>
      ) : null}
    </>
  );
}

function PaymentFields({ charge, action, label }: { charge: DeskCharge; action: Parameters<typeof KeepForm>[0]["action"]; label: string }) {
  return (
    <KeepForm key={`${charge.id}-${charge.reported_at}`} action={action} className="filters">
      <input type="hidden" name="desk_payment_id" value={charge.id} />
      <label className="field">
        <span>Method</span>
        <select name="method" defaultValue={charge.reported_at ? charge.reported_method : "UPI"}>
          <option>UPI</option>
          <option>Bank transfer</option>
          <option>Cash</option>
          <option>Other</option>
        </select>
      </label>
      <label className="field">
        <span>Reference</span>
        <input name="reference" defaultValue={charge.reported_at ? charge.reported_reference : ""} placeholder="UPI or bank reference" />
      </label>
      <SubmitButton className="btn small" pendingLabel="Saving…">
        {label}
      </SubmitButton>
    </KeepForm>
  );
}

export function DeskFeeTable({
  charges,
  viewer,
  online = false,
  empty,
  receiptBase,
}: {
  charges: DeskCharge[];
  /** Zignal records payments. The ISP's owner pays online, or reports a payment for Zignal to confirm. */
  viewer: "zignal" | "owner" | "staff";
  online?: boolean;
  empty: string;
  receiptBase: string;
}) {
  if (charges.length === 0) return <p>{empty}</p>;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>For</th>
            <th>Provider</th>
            <th>Plan</th>
            <th className="num">Amount</th>
            <th>Status</th>
            <th>Receipt</th>
          </tr>
        </thead>
        <tbody>
          {charges.map((charge) => (
            <tr key={charge.id}>
              <td>{deskFeeFor(charge)}</td>
              <td>{charge.provider_name}</td>
              <td>{charge.term && !charge.covers_to ? "Extra subscribers and staff" : charge.plan_label}</td>
              <td className="num">{formatInr(charge.total)}</td>
              <td>
                {charge.paid_at ? (
                  <>
                    Paid {formatStamp(charge.paid_at)}
                    <div className="fine">
                      {charge.method}
                      {charge.reference ? ` · ${charge.reference}` : ""}
                    </div>
                  </>
                ) : viewer === "zignal" ? (
                  <>
                    <DeskFeeFlags charge={charge} back="/zignal/revenue" />
                    <PaymentFields charge={charge} action={confirmDeskPayment} label="Record payment" />
                  </>
                ) : charge.reported_at ? (
                  <>
                    Waiting for Zignal to confirm
                    <div className="fine">
                      {charge.reported_method}
                      {charge.reported_reference ? ` · ${charge.reported_reference}` : ""} · sent {formatStamp(charge.reported_at)}
                    </div>
                  </>
                ) : charge.twice ? (
                  "Already paid online. Zignal is checking this invoice, so do not pay it."
                ) : viewer === "owner" ? (
                  <>
                    {charge.report_note ? <p>{charge.report_note}</p> : null}
                    {online ? (
                      <form action={payInvoiceOnline} style={{ marginBottom: 12 }}>
                        <input type="hidden" name="desk_payment_id" value={charge.id} />
                        <SubmitButton className="btn small" pendingLabel="Opening payment…">
                          Pay online
                        </SubmitButton>
                      </form>
                    ) : null}
                    <PaymentFields charge={charge} action={reportDeskPayment} label="I have paid" />
                  </>
                ) : (
                  "Not paid"
                )}
              </td>
              <td>
                <a href={`${receiptBase}/${charge.id}`}>{charge.paid_at ? "Receipt" : "Invoice"}</a>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
