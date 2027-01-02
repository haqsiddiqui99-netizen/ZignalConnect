import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import {
  deleteCustomerCharge,
  deleteCustomerDiscount,
  disconnectExtraPlan,
  cancelPromise,
  cancelRecordedPayment,
  closeCoveredBill,
  recordPayment,
  saveCustomerCharge,
  savePromise,
  saveCustomerDiscount,
  saveExtraPlan,
  saveSubscriberPlan,
  updatePaymentDetails,
} from "@/lib/actions";
import { BILL_CYCLES, billCycleLabel } from "@/lib/bill-cycle";
import { billClock, extraPlanAmount, invoiceFor, lineAsPlan, linePeriods, mainPlanAmount, periodText } from "@/lib/charges";
import { formatDate, formatInr, formatStamp, isDate, todayISO } from "@/lib/format";
import { closedInvoiceView, showsGst, type InvoiceTotals } from "@/lib/tax";
import { lineOwed } from "@/lib/line-change";
import { nextDueText } from "@/lib/off-days";
import { owedOn } from "@/lib/owed";
import { correctionFor } from "@/lib/payment-fix";
import { promiseAllowed, promiseWindow } from "@/lib/promise-pay";
import type { CancelledPayment, CustomerCharge, CustomerDiscount, CustomerExtraPlan, Payment, Subscriber } from "@/lib/queries";
import { KeepForm } from "@/components/keep-form";
import { PlanTerm } from "@/components/plan-term";
import { PaymentAmount } from "@/components/payment-amount";
import { SubmitButton } from "@/components/submit-button";

type PlanOption = { id: number; name: string; speed_mbps: number; price: number };
type ChargeOption = { id: number; name: string };
type OfferOption = { id: number; name: string };

const TAX_PRESETS = ["5", "12", "18", "22"];

function ClosedInvoiceBreakdown({ payment }: { payment: Payment }) {
  const closed = closedInvoiceView(payment.line_items, payment.amount, showsGst(payment.seller_gstin));
  return (
    <>
      <table>
        <tbody>
          {closed.lines.map((line, index) => (
            <tr key={`${payment.id}-${index}`}>
              <td>{line.description}</td>
              <td className="num">{formatInr(line.amount, 2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <InvoiceTotalsBlock tax={closed.tax} received={closed.received} paid={payment.amount - closed.ahead} />
      {closed.ahead > 0 ? <p className="fine">{formatInr(closed.ahead)} more was paid with this bill and kept for later bills.</p> : null}
    </>
  );
}

/** With part payments, the grand total is followed by what was received earlier and what is left, or was paid to close it. */
function InvoiceTotalsBlock({ tax, received = 0, paid }: { tax: InvoiceTotals; received?: number; paid?: number }) {
  return (
    <div className="invoice-totals">
      {tax.taxes.length > 0 ? (
        <div>
          <span>Sub total</span>
          <span>{formatInr(tax.subtotal, 2)}</span>
        </div>
      ) : null}
      {tax.taxes.map((item) => (
        <Fragment key={item.rate}>
          <div>
            <span>CGST {item.rate / 2}%</span>
            <span>{formatInr(item.cgst, 2)}</span>
          </div>
          <div>
            <span>SGST {item.rate / 2}%</span>
            <span>{formatInr(item.sgst, 2)}</span>
          </div>
        </Fragment>
      ))}
      <div>
        <span>Grand total</span>
        <span>{formatInr(tax.grand, 2)}</span>
      </div>
      {received > 0 ? (
        <>
          <div>
            <span>Received earlier</span>
            <span>{formatInr(-received, 2)}</span>
          </div>
          <div>
            <span>{paid === undefined ? "Balance due" : "Paid to close"}</span>
            <span>{formatInr(paid ?? Math.max(0, tax.grand - received), 2)}</span>
          </div>
        </>
      ) : null}
    </div>
  );
}

function taxMode(included: number, percent: number) {
  if (included !== 0 || percent <= 0) return "included";
  return TAX_PRESETS.includes(String(percent)) ? String(percent) : "custom";
}

function taxText(included: number, percent: number) {
  return included !== 0 || percent <= 0 ? "Included" : `${percent}%`;
}

function showDate(value: string) {
  return isDate(value) ? formatDate(value) : "—";
}

function DateFields({ activated, renews }: { activated: string; renews?: string }) {
  return (
    <div className="row-2">
      <label className="field">
        <span>Activation date</span>
        <input name="activated_on" type="date" required defaultValue={activated} />
      </label>
      {renews !== undefined ? (
        <label className="field">
          <span>Renewal date</span>
          <input name="renews_on" type="date" required defaultValue={renews} />
        </label>
      ) : null}
    </div>
  );
}

function chargeTiming(charge: CustomerCharge) {
  if (charge.frequency === "once") return "One-time";
  return charge.bill_cycle ? billCycleLabel(charge.bill_cycle) : "Every bill";
}

function chargeStatus(charge: CustomerCharge) {
  if (charge.frequency !== "once") return charge.bill_cycle && isDate(charge.renews_on) ? `Renews ${formatDate(charge.renews_on)}` : "Every bill";
  return charge.billed ? "Billed" : "Unbilled";
}

function discountStatus(discount: CustomerDiscount) {
  if (discount.frequency !== "once") return "Every bill";
  return discount.billed ? "Billed" : "Unbilled";
}

function appliesLabel(value: string, plans: PlanOption[]) {
  if (value.startsWith("plan:")) {
    const plan = plans.find((item) => `plan:${item.id}` === value);
    return plan ? plan.name : "Internet plan";
  }
  if (value === "router") return "Router charge";
  if (value === "installation") return "Installation charge";
  if (value === "service") return "Service charge";
  if (value === "invoice") return "Full invoice";
  return value;
}

function TaxFields({ included, percent }: { included: number; percent: number }) {
  const mode = taxMode(included, percent);
  return (
    <>
      <label className="field">
        <span>Tax</span>
        <select name="tax" defaultValue={mode}>
          <option value="included">Tax included</option>
          {TAX_PRESETS.map((item) => (
            <option key={item} value={item}>
              Add {item}%
            </option>
          ))}
          <option value="custom">Other %</option>
        </select>
      </label>
      <label className="field">
        <span>Tax percent</span>
        <input name="tax_percent" type="number" min={1} max={100} step={1} defaultValue={mode === "included" ? "" : percent || mode} placeholder="18" />
      </label>
    </>
  );
}

function FrequencyFields({ value }: { value: string }) {
  return (
    <label className="field">
      <span>Frequency</span>
      <select name="frequency" defaultValue={value}>
        <option value="once">One-time</option>
        {BILL_CYCLES.map((item) => (
          <option key={item.value} value={item.value}>
            {item.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function PlanPicker({ plans, planId, customName }: { plans: PlanOption[]; planId: string; customName: string }) {
  return (
    <>
      <label className="field">
        <span>Internet plan</span>
        <select name="plan_id" defaultValue={planId}>
          {plans.map((plan) => (
            <option key={plan.id} value={plan.id}>
              {plan.name} · {plan.speed_mbps} Mbps · ₹{plan.price}
            </option>
          ))}
          <option value="__custom__">Custom</option>
        </select>
      </label>
      <label className="field">
        <span>Custom name</span>
        <input name="plan_custom_name" maxLength={40} defaultValue={customName} placeholder="Only when Custom is selected" />
      </label>
    </>
  );
}

function EditAmount({ person, payment, children }: { person: Subscriber; payment: Payment; children: ReactNode }) {
  const fix = correctionFor(person, payment.id);
  return (
    <PaymentAmount amount={payment.amount} needed={fix?.needed ?? null} later={fix?.later ?? 0} reopens={fix?.way === "reopen"} bill={formatDate(payment.billed_to || payment.period_end)}>
      {children}
    </PaymentAmount>
  );
}

/** Takes off an extra plan or a repeating charge. What was used stays on the bill, and the desk chooses for the cycle in use. */
function TakeOff({ person, line, cancelHref }: { person: Subscriber; line: CustomerExtraPlan | CustomerCharge; cancelHref: string }) {
  const plan = "plan_name" in line;
  const name = plan ? line.plan_name : line.label;
  const verb = plan ? "Disconnect" : "Remove";
  const { ended, running, notStarted, paidTo } = lineOwed(person, line);
  const sum = (lines: typeof ended) => formatInr(lines.reduce((total, item) => total + item.planAmount, 0));

  return (
    <KeepForm action={plan ? disconnectExtraPlan : deleteCustomerCharge} className="disconnect-panel stack">
      <input type="hidden" name="customer_id" value={person.id} />
      <input type="hidden" name={plan ? "extra_id" : "charge_id"} value={line.id} />
      <h3>
        {verb} {name}
      </h3>
      {ended.length > 0 ? (
        <>
          <p className="fine">Already used and not paid. This stays on the open invoice:</p>
          {ended.map((item) => (
            <p className="fine" key={item.period.from}>
              {item.planLine}, {periodText(item.period)}: <strong>{formatInr(item.planAmount)}</strong>
            </p>
          ))}
        </>
      ) : null}
      {running ? (
        <>
          <p className="fine">
            The cycle in use runs {formatDate(running.from)} to {formatDate(running.to)}. {running.usedDays} of {running.cycleDays} days have passed.
          </p>
          <div className="settle-list">
            <label>
              <input type="radio" name="settlement" value="full" defaultChecked />
              <span>Charge the full amount for this incomplete cycle</span>
              <strong>{sum(running.full)}</strong>
            </label>
            <label>
              <input type="radio" name="settlement" value="none" />
              <span>Charge nothing for this incomplete cycle</span>
              <strong>{formatInr(0)}</strong>
            </label>
            <label>
              <input type="radio" name="settlement" value="prorate" />
              <span>Charge a prorated amount for this incomplete cycle</span>
              <strong>{sum(running.prorate)}</strong>
            </label>
          </div>
        </>
      ) : ended.length === 0 ? (
        <p className="fine">{notStarted || !paidTo ? "This has not started, so nothing is added to the invoice." : `This is paid up to ${formatDate(paidTo)}, so nothing is added to the invoice.`}</p>
      ) : null}
      {line.tax_included === 0 && line.tax_percent > 0 && (running || ended.length > 0) ? <p className="fine">Tax of {line.tax_percent}% is added on the invoice.</p> : null}
      <div className="demo-row">
        <SubmitButton pendingLabel={plan ? "Disconnecting…" : "Removing…"}>{verb}</SubmitButton>
        <Link className="btn" href={cancelHref}>
          Cancel
        </Link>
      </div>
    </KeepForm>
  );
}

/** What the browser needs to preview a plan change. A database row itself cannot be sent to it. */
function mainPlanOf(person: Subscriber) {
  return {
    price: person.price,
    plan_id: person.plan_id,
    plan_name: person.plan_name,
    plan_label: person.plan_label,
    plan_amount: person.plan_amount,
    plan_cycle: person.plan_cycle,
    bill_cycle: person.bill_cycle,
    plan_frequency: person.plan_frequency,
    plan_billed: person.plan_billed,
    plan_tax_included: person.plan_tax_included,
    plan_tax_percent: person.plan_tax_percent,
    invoice_tax_included: person.invoice_tax_included,
    invoice_tax_percent: person.invoice_tax_percent,
    installation_date: person.installation_date,
    renew_date: person.renew_date,
    bill_day: person.bill_day,
    bill_from: person.bill_from,
    plan_parts: person.plan_parts,
  };
}

function LineLinks({ href, editing, label = "Edit" }: { href: string; editing: boolean; label?: string }) {
  return editing ? (
    <Link href={href.replace(/&line=[^&]+/, "")}>Close</Link>
  ) : (
    <Link href={href}>{label}</Link>
  );
}

export function SubscriberBilling({
  person,
  plans,
  chargeOptions,
  offerOptions,
  charges,
  discounts,
  extraPlans,
  payments,
  cancelled,
  isOwner,
  partPaid,
  line,
  part = "invoice",
  view = "open",
}: {
  person: Subscriber;
  plans: PlanOption[];
  chargeOptions: ChargeOption[];
  offerOptions: OfferOption[];
  charges: CustomerCharge[];
  discounts: CustomerDiscount[];
  extraPlans: CustomerExtraPlan[];
  payments: Payment[];
  cancelled: CancelledPayment[];
  isOwner: boolean;
  partPaid: number;
  line: string;
  part?: "invoice" | "payment" | "plans";
  view?: "open" | "closed";
}) {
  const base = `/provider/subscriber/${person.id}?tab=${part}`;
  const bill = invoiceFor(person, charges, { discounts, extraPlans });
  const owed = owedOn({ person, charges, discounts, extraPlans }, partPaid);
  const several = owed.bills.length > 1;
  // Everything that is due by now, not only the bill shown below.
  const { balance } = owed;
  const covered = partPaid > 0 && bill.due > 0 && partPaid >= bill.due;
  const ahead = Math.max(0, partPaid - bill.due);
  const closesAlone = covered && person.status === "active" && isDate(person.renew_date);
  const openCharges = charges.filter((charge) => charge.frequency !== "once" || !charge.billed);
  const billedCharges = charges.filter((charge) => charge.frequency === "once" && charge.billed);
  const closedInvoices = payments.filter((payment) => payment.kind !== "partial");
  const planCycle = person.plan_cycle || person.bill_cycle;
  const planAmount = mainPlanAmount(person);
  // Lines on their own cycle that this bill leaves out, so nobody wonders where they went.
  const later = [
    ...extraPlans.map((plan) => ({ ...plan, name: plan.plan_name })),
    ...charges.map((charge) => ({ ...charge, name: charge.label })),
  ].filter((item) => !person.left_on && linePeriods(person, item) === 0);
  const today = todayISO();
  const promised = isDate(person.promise_on) && person.promise_on >= today;
  const canPromise = !person.left_on && promiseAllowed(person, balance);
  const dates = promiseWindow(person.renew_date, today);
  const paymentDue = promised ? person.promise_on : person.left_on && !(person.renew_date < person.left_on) ? person.left_on : person.renew_date;
  const invoiceNote = person.left_on
    ? `This is the final bill. They left on ${formatDate(person.left_on)}.`
    : promised
    ? "Payment due date follows the promise. The original due date stays on this bill, and the next renewal stays on that cycle."
    : isDate(person.renew_date) && person.renew_date < today
      ? "Payment is overdue."
      : isDate(person.renew_date) && person.renew_date > today
        ? "Renewal date is still ahead."
        : "This invoice is still open.";

  const after = nextDueText(person, today);
  const recordForm = (
        <KeepForm action={recordPayment} className="stack" style={{ marginTop: 16 }}>
          <input type="hidden" name="customer_id" value={person.id} />
          <input type="hidden" name="renew_date" value={person.renew_date} />
          <div className="row-2">
            <label className="field">
              <span>Record payment (₹)</span>
              <input name="amount" type="number" min={1} step={1} required defaultValue={balance || ""} />
            </label>
            <label className="field">
              <span>Method</span>
              <select name="method" defaultValue="UPI">
                <option>UPI</option>
                <option>Card</option>
                <option>Net banking</option>
                <option>Cash</option>
                <option>Internet</option>
              </select>
            </label>
          </div>
          <div className="row-2">
            <label className="field">
              <span>Received on</span>
              <input name="received_on" type="date" required max={today} defaultValue={today} />
            </label>
            <label className="field">
              <span>UPI or bank reference (optional)</span>
              <input name="reference" maxLength={64} autoComplete="off" />
            </label>
          </div>
          <p className="fine">The day received goes on the receipt and in the reports. It does not change the bill day.</p>
          <label className="field">
            <span>Note</span>
            <input name="note" placeholder="Receipt number, who paid" />
          </label>
          {bill.due > 0 && person.left_on ? <p className="fine">After full payment the final bill is closed. The line stays off.</p> : null}
          {bill.due > 0 && !person.left_on ? (
            <p className="fine">
              {after.late
                ? after.off > 0
                  ? `The line was off for ${after.off} ${after.off === 1 ? "day" : "days"} since the due date, so the bill day moves on by that. ${several ? "Once this bill is paid" : "After full payment"}, the next due date is ${formatDate(after.next)}.`
                  : `The line stayed on, so the bill day does not change. ${several ? "Once this bill is paid" : "After full payment"}, the next due date is ${formatDate(after.next)}.`
                : `After full payment, the next due date is ${formatDate(after.next)}.`}
              {several
                ? ` ${owed.bills.length} bills are due, ${formatInr(balance)} in total. A payment closes the oldest first. Once all are paid, the next due date is ${formatDate(owed.next)}.`
                : ""}
            </p>
          ) : null}
          <SubmitButton pendingLabel="Recording…">Record payment</SubmitButton>
        </KeepForm>
  );

  return (
    <div className="stack">
      {part === "invoice" && view !== "closed" ? (
      <article className="card">
        <h2>Open invoice</h2>
        <p className="fine">
          {invoiceNote} These lines are not on a receipt yet. The amount due is {formatInr(balance)}{several ? ` for ${owed.bills.length} bills` : ""}.{partPaid === 0 ? "" : ahead > 0 ? ` ${formatInr(partPaid)} is already paid, so ${formatInr(ahead)} ${person.left_on ? "is more than the bill" : "stays for later bills"}.` : ` ${formatInr(partPaid)} of ${formatInr(bill.due)} is already paid.`}
        </p>
        {bill.lines.length === 0 ? (
          <p>Nothing is waiting on the next bill.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Line</th>
                  <th className="num">Amount</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Payment due date</td>
                  <td className="num">{showDate(paymentDue)}</td>
                </tr>
                {promised ? (
                  <tr>
                    <td>Original due date</td>
                    <td className="num">{showDate(person.renew_date)}</td>
                  </tr>
                ) : null}
                {bill.lines.map((item, index) => (
                  <tr key={`${item.description}-${index}`}>
                    <td>{item.description}</td>
                    <td className="num">{formatInr(item.amount, 2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <InvoiceTotalsBlock tax={bill.tax} received={Math.min(partPaid, bill.due)} />
            {showsGst(person.isp_gstin) ? null : <p className="fine" style={{ marginTop: 12 }}>No GST is shown, because no valid GSTIN is saved under Upgrade.</p>}
          </div>
        )}
        {several ? (
          <div className="table-wrap" style={{ marginTop: 16 }}>
            <table>
              <thead>
                <tr>
                  <th>All bills that are due</th>
                  <th className="num">Amount</th>
                </tr>
              </thead>
              <tbody>
                {owed.bills.map((item, index) => (
                  <tr key={item.dueOn}>
                    <td>
                      Due {formatDate(item.dueOn)}
                      {index === 0 ? <span className="fine"> · the bill above</span> : null}
                    </td>
                    <td className="num">{formatInr(item.due)}</td>
                  </tr>
                ))}
                {partPaid > 0 ? (
                  <tr>
                    <td>Received earlier</td>
                    <td className="num">-{formatInr(Math.min(partPaid, owed.due))}</td>
                  </tr>
                ) : null}
                <tr>
                  <td>
                    <strong>Total to pay</strong>
                  </td>
                  <td className="num">
                    <strong>{formatInr(balance)}</strong>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        ) : null}
        {later.length > 0 ? (
          <p className="fine">
            Not on this bill yet: {later.map((item) => `${item.name} (${billCycleLabel(item.bill_cycle).toLowerCase()}, renews ${formatDate(item.renews_on)})`).join(", ")}.
          </p>
        ) : null}
        {covered ? (
          <>
          <form action={closeCoveredBill} className="stack" style={{ marginTop: 16 }}>
            <input type="hidden" name="customer_id" value={person.id} />
            <p>
              Money received earlier covers this bill.{" "}
              {closesAlone
                ? person.renew_date > today
                  ? `It closes by itself on ${formatDate(person.renew_date)} and the renewal moves on.`
                  : "It closes by itself within the hour and the renewal moves on."
                : person.left_on ? "Close it to settle the account." : "Close it to move the renewal on."}{" "}
              No new money is recorded.
            </p>
            <SubmitButton pendingLabel="Closing…">{closesAlone ? "Close it now" : person.left_on ? "Close final bill" : "Close bill and renew"}</SubmitButton>
          </form>
          <details className="add-fold">
            <summary>Record another payment</summary>
            <p className="fine">Recording more money closes this bill now. The money is kept for later bills.</p>
            {recordForm}
          </details>
          </>
        ) : recordForm}
        {canPromise || promised ? (
          <div className="promise-pay">
            <h2>Promise to pay</h2>
            <p className="fine">
              {person.disconnect_unpaid || person.status === "disconnected" || person.promise_was_down
                ? "The line stays on until this date. If the bill is still open the next morning, the line is disconnected. A promise does not change the next due date."
                : "The line stays on until this date. Disconnect on non-pay is off, so a missed promise does not cut this line. A promise does not change the next due date."}
            </p>
            <div className="promise-row">
              <KeepForm action={savePromise} className="promise-save">
                <input type="hidden" name="customer_id" value={person.id} />
                <label className="field">
                  <span>Promise date</span>
                  <input name="promise_on" type="date" required min={dates.earliest} max={dates.latest} defaultValue={promised ? person.promise_on : dates.earliest} />
                </label>
                <SubmitButton className="btn" pendingLabel="Saving…">
                  {promised ? "Update promise" : "Save promise"}
                </SubmitButton>
              </KeepForm>
              {promised ? (
                <form action={cancelPromise} className="promise-remove">
                  <input type="hidden" name="customer_id" value={person.id} />
                  <SubmitButton className="btn" pendingLabel="Removing…">
                    Remove promise
                  </SubmitButton>
                </form>
              ) : null}
            </div>
          </div>
        ) : null}
      </article>
      ) : null}
      {part === "invoice" && view === "closed" ? (
      <article className="card">
        <h2>Closed invoices</h2>
        <p className="fine">
          A closed invoice is a full payment that already has a receipt.
        </p>
        {closedInvoices.length === 0 ? (
          <p>No closed invoices yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Method</th>
                  <th className="num">Amount</th>
                  <th>Period</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {closedInvoices.map((payment) => (
                  <Fragment key={payment.id}>
                    <tr>
                      <td>
                        {formatStamp(payment.paid_at)}
                        <div className="fine">{payment.reference}</div>
                      </td>
                      <td>{payment.method}</td>
                      <td className="num">{formatInr(payment.amount)}</td>
                      <td>
                        {showDate(payment.billed_from || payment.period_start)} to {showDate(payment.billed_to || payment.period_end)}
                        {payment.note ? <div className="fine">{payment.note}</div> : null}
                      </td>
                      <td>
                        <Link href={`/provider/receipt/income/${payment.id}`}>{payment.paid_from ? "Bill" : "Receipt"}</Link>
                      </td>
                    </tr>
                    <tr>
                      <td colSpan={5}>
                        <ClosedInvoiceBreakdown payment={payment} />
                      </td>
                    </tr>
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </article>
      ) : null}
      {part === "plans" ? (
      <>
      <article className="card">
        <h2>Internet plans</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Plan</th>
                <th>Frequency</th>
                <th className="num">Amount</th>
                <th>Tax</th>
                <th>Activation</th>
                <th>Renewal</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  {person.plan_name}
                  <div className="fine">Main plan</div>
                </td>
                <td>{billCycleLabel(planCycle)}</td>
                <td className="num">{formatInr(planAmount)}</td>
                <td>{taxText(person.plan_tax_included, person.plan_tax_percent)}</td>
                <td>{showDate(person.installation_date)}</td>
                <td>{showDate(person.renew_date)}</td>
                <td>
                  <LineLinks href={`${base}&line=plan`} editing={line === "plan"} label="Change Plan" />
                </td>
              </tr>
              {line === "plan" ? (
                <tr>
                  <td className="plan-edit" colSpan={7}>
                    <KeepForm action={saveSubscriberPlan} className="stack">
                      <input type="hidden" name="customer_id" value={person.id} />
                      <div className="row-2">
                        <PlanPicker plans={plans} planId={person.plan_label ? "__custom__" : String(person.plan_id)} customName={person.plan_label} />
                      </div>
                      <PlanTerm
                        frequency={planCycle}
                        activated={person.installation_date}
                        renewal={person.renew_date}
                        billDay={person.bill_day}
                        main={mainPlanOf(person)}
                        amount={
                          <label className="field">
                            <span>Amount (₹)</span>
                            <input name="amount" type="number" min={1} step={1} required defaultValue={planAmount} />
                          </label>
                        }
                      >
                        <div className="row-2">
                          <TaxFields included={person.plan_tax_included} percent={person.plan_tax_percent} />
                        </div>
                      </PlanTerm>
                      <SubmitButton pendingLabel="Saving…">Save internet plan</SubmitButton>
                    </KeepForm>
                  </td>
                </tr>
              ) : null}
              {extraPlans.map((plan) => (
                <tr key={plan.id}>
                  <td>{plan.plan_name}</td>
                  <td>{billCycleLabel(plan.bill_cycle)}</td>
                  <td className="num">{formatInr(extraPlanAmount(plan))}</td>
                  <td>{taxText(plan.tax_included, plan.tax_percent)}</td>
                  <td>{showDate(plan.activated_on || person.installation_date)}</td>
                  <td>{showDate(plan.renews_on || person.renew_date)}</td>
                  <td>
                    <div className="demo-row">
                      <LineLinks href={`${base}&line=extra-${plan.id}`} editing={line === `extra-${plan.id}`} label="Change Plan" />
                      {line === `disconnect-${plan.id}` ? null : (
                        <Link href={`${base}&line=disconnect-${plan.id}`}>Disconnect</Link>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {extraPlans.map((plan) =>
          line === `disconnect-${plan.id}` ? (
            <TakeOff key={`disconnect-${plan.id}`} person={person} line={plan} cancelHref={base} />
          ) : null,
        )}
        {extraPlans.map((plan) =>
          line === `extra-${plan.id}` ? (
            <KeepForm key={plan.id} action={saveExtraPlan} className="stack" style={{ marginTop: 16 }}>
              <input type="hidden" name="customer_id" value={person.id} />
              <input type="hidden" name="extra_id" value={plan.id} />
              <div className="row-2">
                <PlanPicker plans={plans} planId={plan.label ? "__custom__" : String(plan.plan_id)} customName={plan.label} />
              </div>
              <PlanTerm
                frequency={plan.bill_cycle}
                activated={plan.activated_on || person.installation_date}
                renewal={plan.renews_on || person.renew_date}
                bill={billClock(person)}
                main={lineAsPlan(person, plan)}
                name={plan.plan_name}
                amount={
                  <label className="field">
                    <span>Amount (₹)</span>
                    <input name="amount" type="number" min={1} step={1} required defaultValue={extraPlanAmount(plan)} />
                  </label>
                }
              >
                <div className="row-2">
                  <TaxFields included={plan.tax_included} percent={plan.tax_percent} />
                </div>
              </PlanTerm>
              <SubmitButton pendingLabel="Saving…">Save internet plan</SubmitButton>
            </KeepForm>
          ) : null,
        )}
        <details className="add-fold" {...(line === "add-plan" ? { open: true } : {})}>
          <summary>Add internet plan</summary>
          <KeepForm action={saveExtraPlan} className="stack">
            <input type="hidden" name="customer_id" value={person.id} />
            <div className="row-2">
              <PlanPicker plans={plans} planId={String(plans[0]?.id ?? "__custom__")} customName="" />
            </div>
            <PlanTerm
              frequency="monthly"
              activated={person.installation_date}
              bill={billClock(person)}
              amount={
                <label className="field">
                  <span>Amount (₹)</span>
                  <input name="amount" type="number" min={1} step={1} required placeholder="699" />
                </label>
              }
            >
              <div className="row-2">
                <TaxFields included={1} percent={0} />
              </div>
            </PlanTerm>
            <SubmitButton pendingLabel="Adding…">Add internet plan</SubmitButton>
          </KeepForm>
        </details>
      </article>

      <article className="card">
        <h2>Charges</h2>
        <ChargeTable personId={person.id} left={person.left_on !== ""} base={base} line={line} title="Unbilled" rows={openCharges} activated={person.installation_date} />
        <ChargeTable personId={person.id} left={person.left_on !== ""} base={base} line={line} title="Billed" rows={billedCharges} activated={person.installation_date} />
        {charges.map((charge) =>
          line === `remove-${charge.id}` && charge.frequency !== "once" && !person.left_on ? <TakeOff key={`remove-${charge.id}`} person={person} line={charge} cancelHref={base} /> : null,
        )}
        {charges.map((charge) =>
          line === `charge-${charge.id}` ? (
            <KeepForm key={charge.id} action={saveCustomerCharge} className="stack" style={{ marginTop: 16 }}>
              <input type="hidden" name="customer_id" value={person.id} />
              <input type="hidden" name="charge_id" value={charge.id} />
              <div className="row-2">
                <label className="field">
                  <span>Name</span>
                  <input name="label" required maxLength={40} defaultValue={charge.label} />
                </label>
                {charge.frequency === "once" ? <FrequencyFields value="once" /> : null}
              </div>
              {charge.frequency === "once" ? (
                <>
                  <div className="row-2">
                    <label className="field">
                      <span>Amount (₹)</span>
                      <input name="amount" type="number" min={1} step={1} required defaultValue={charge.amount} />
                    </label>
                    <TaxFields included={charge.tax_included} percent={charge.tax_percent} />
                  </div>
                  <DateFields activated={charge.activated_on || person.installation_date} />
                </>
              ) : (
                <PlanTerm
                  frequency={charge.bill_cycle || planCycle}
                  activated={charge.activated_on || person.installation_date}
                  renewal={(charge.bill_cycle && charge.renews_on) || person.renew_date}
                  bill={billClock(person)}
                  main={person.left_on ? undefined : lineAsPlan(person, charge)}
                  name={charge.label}
                  amount={
                    <label className="field">
                      <span>Amount (₹)</span>
                      <input name="amount" type="number" min={1} step={1} required defaultValue={charge.amount} />
                    </label>
                  }
                >
                  <div className="row-2">
                    <TaxFields included={charge.tax_included} percent={charge.tax_percent} />
                  </div>
                </PlanTerm>
              )}
              <SubmitButton pendingLabel="Saving…">Save charge</SubmitButton>
            </KeepForm>
          ) : null,
        )}
        <details className="add-fold" {...(line === "add-charge" ? { open: true } : {})}>
          <summary>Add charge</summary>
          <KeepForm action={saveCustomerCharge} className="stack">
          <input type="hidden" name="customer_id" value={person.id} />
          <div className="row-2">
            <label className="field">
              <span>Catalogue charge</span>
              <select name="catalogue_charge" defaultValue="">
                <option value="">Custom charge</option>
                {chargeOptions.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Name</span>
              <input name="label" maxLength={40} placeholder="Used when Custom charge is selected" />
            </label>
          </div>
          <div className="row-2">
            <FrequencyFields value="once" />
            <label className="field">
              <span>Amount (₹)</span>
              <input name="amount" type="number" min={1} step={1} required placeholder="500" />
            </label>
          </div>
          <div className="row-2">
            <TaxFields included={1} percent={0} />
          </div>
          <DateFields activated={person.installation_date} />
          <SubmitButton pendingLabel="Adding…">Add charge</SubmitButton>
        </KeepForm>
        </details>
      </article>

      <article className="card">
        <h2>Discounts</h2>
        {discounts.length === 0 ? (
          <p>No discounts on this account.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Applies to</th>
                  <th>Frequency</th>
                  <th className="num">Value</th>
                  <th>Status</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {discounts.map((discount) => (
                  <tr key={discount.id}>
                    <td>{discount.name}</td>
                    <td>{appliesLabel(discount.applies_to, plans)}</td>
                    <td>{discount.frequency === "once" ? "One time" : "With the plan"}</td>
                    <td className="num">{discount.mode === "percent" ? `${discount.value}%` : formatInr(discount.value)}</td>
                    <td>{discountStatus(discount)}</td>
                    <td>
                      <div className="demo-row">
                        <LineLinks href={`${base}&line=discount-${discount.id}`} editing={line === `discount-${discount.id}`} />
                        <form action={deleteCustomerDiscount}>
                          <input type="hidden" name="customer_id" value={person.id} />
                          <input type="hidden" name="discount_id" value={discount.id} />
                          <SubmitButton className="btn small">Delete</SubmitButton>
                        </form>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {discounts.map((discount) =>
          line === `discount-${discount.id}` ? (
            <KeepForm key={discount.id} action={saveCustomerDiscount} className="stack" style={{ marginTop: 16 }}>
              <input type="hidden" name="customer_id" value={person.id} />
              <input type="hidden" name="discount_id" value={discount.id} />
              <DiscountFields plans={plans} name={discount.name} applies={discount.applies_to} frequency={discount.frequency} mode={discount.mode} value={discount.value} />
              <SubmitButton pendingLabel="Saving…">Save discount</SubmitButton>
            </KeepForm>
          ) : null,
        )}
        <details className="add-fold" {...(line === "add-discount" ? { open: true } : {})}>
          <summary>Add discount</summary>
          <KeepForm action={saveCustomerDiscount} className="stack">
          <input type="hidden" name="customer_id" value={person.id} />
          <label className="field">
            <span>Catalogue promo</span>
            <select name="catalogue_discount" defaultValue="">
              <option value="">Custom discount</option>
              {offerOptions.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <DiscountFields plans={plans} name="" applies={plans[0] ? `plan:${plans[0].id}` : "invoice"} frequency="once" mode="amount" value={0} />
          <SubmitButton pendingLabel="Adding…">Add discount</SubmitButton>
        </KeepForm>
        </details>
      </article>
      </>
      ) : null}
      {part === "payment" ? (
      <article className="card">
        <h2>Payments</h2>
        <p className="fine">
          A payment is the billed invoice. {isOwner
            ? "Editing the amount, method, or note updates the receipt. If the bill needed more than the new amount, you choose whether the rest is still due. Cancelling takes the payment back and opens its bill again."
            : "Only the desk owner can edit or cancel a payment."}
        </p>
        {payments.length === 0 ? (
          <p>No payments on this line yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Method</th>
                  <th className="num">Amount</th>
                  <th>Period</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {payments.map((payment) => (
                  <tr key={payment.id}>
                    <td>
                      {formatStamp(payment.paid_at)}
                      <div className="fine">{payment.reference}</div>
                    </td>
                    <td>
                      {payment.method}
                      <div className="fine">{payment.kind === "partial" ? "Partial" : "Full cycle"}</div>
                      {payment.advance > 0 ? <div className="fine">{formatInr(payment.advance)} left after this bill</div> : null}
                    </td>
                    <td className="num">{formatInr(payment.amount)}</td>
                    <td>
                      {showDate(payment.billed_from || payment.period_start)} to {showDate(payment.billed_to || payment.period_end)}
                      {payment.note ? <div className="fine">{payment.note}</div> : null}
                      <Link href={`/provider/receipt/income/${payment.id}`}>{payment.paid_from ? "Bill" : "Receipt"}</Link>
                    </td>
                    <td>
                      {isOwner && payment.method !== "Advance" ? (
                        <div className="demo-row">
                          <LineLinks href={`${base}&line=payment-${payment.id}`} editing={line === `payment-${payment.id}`} />
                          {line === `cancel-${payment.id}` ? null : <Link href={`${base}&line=cancel-${payment.id}`}>Cancel payment</Link>}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {payments.map((payment) =>
          isOwner && line === `cancel-${payment.id}` ? (
            <KeepForm key={`cancel-${payment.id}`} action={cancelRecordedPayment} className="disconnect-panel stack" style={{ marginTop: 16 }}>
              <input type="hidden" name="customer_id" value={person.id} />
              <input type="hidden" name="payment_id" value={payment.id} />
              <h3>Cancel {formatInr(payment.amount)} from {formatStamp(payment.paid_at)}</h3>
              <p className="fine">
                {payment.kind === "partial"
                  ? "This part payment stops counting toward the open bill."
                  : "The bill this payment closed opens again, and the renewal date goes back."}{" "}
                {payment.advance > 0 ? "The extra money it kept for later bills is taken back too, and any bill paid with it opens again." : ""}{" "}
                The receipt stays on file, marked Cancelled. No money is returned, so give any refund yourself.
              </p>
              <label className="field">
                <span>Reason</span>
                <input name="reason" required minLength={3} maxLength={200} placeholder="Entered twice, cheque bounced" />
              </label>
              <div className="form-actions">
                <SubmitButton pendingLabel="Cancelling…">Cancel this payment</SubmitButton>
                <Link className="btn" href={base}>
                  Keep it
                </Link>
              </div>
            </KeepForm>
          ) : isOwner && line === `payment-${payment.id}` ? (
            <KeepForm key={payment.id} action={updatePaymentDetails} className="stack" style={{ marginTop: 16 }}>
              <input type="hidden" name="customer_id" value={person.id} />
              <input type="hidden" name="payment_id" value={payment.id} />
              <EditAmount person={person} payment={payment}>
                <label className="field">
                  <span>Method</span>
                  <select name="method" defaultValue={payment.method}>
                    <option>UPI</option>
                    <option>Card</option>
                    <option>Net banking</option>
                    <option>Cash</option>
                <option>Internet</option>
                    {["UPI", "Card", "Net banking", "Cash", "Internet"].includes(payment.method) ? null : <option>{payment.method}</option>}
                  </select>
                </label>
              </EditAmount>
              <label className="field">
                <span>Received on</span>
                <input name="received_on" type="date" required max={today} defaultValue={payment.paid_at.slice(0, 10)} />
              </label>
              <label className="field">
                <span>Note</span>
                <input name="note" maxLength={200} defaultValue={payment.note} />
              </label>
              <SubmitButton pendingLabel="Saving…">Save payment</SubmitButton>
            </KeepForm>
          ) : null,
        )}
        {cancelled.length > 0 ? (
          <>
            <h3 style={{ marginTop: 18 }}>Cancelled payments</h3>
            <div className="list">
              {cancelled.map((payment) => (
                <div className="reminder" key={payment.id}>
                  <strong>
                    {formatInr(payment.amount)} · {payment.method} · {payment.reference}
                  </strong>
                  <span className="fine">
                    Paid {formatStamp(payment.paid_at)}. Cancelled {formatStamp(payment.cancelled_at)} by {payment.cancelled_by}: {payment.reason}
                  </span>{" "}
                  <Link href={`/provider/receipt/income/${payment.id}`}>Receipt</Link>
                </div>
              ))}
            </div>
          </>
        ) : null}
      </article>
      ) : null}
    </div>
  );
}

function ChargeTable({
  personId,
  left,
  base,
  line,
  title,
  rows,
  activated,
}: {
  personId: number;
  /** They left, so a repeating charge is taken off the final bill without a choice. */
  left: boolean;
  base: string;
  line: string;
  title: string;
  rows: CustomerCharge[];
  activated: string;
}) {
  return (
    <>
      <h3 style={{ marginTop: 12 }}>{title}</h3>
      {rows.length === 0 ? (
        <p className="fine">None.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Frequency</th>
                <th className="num">Amount</th>
                <th>Tax</th>
                <th>Activation</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((charge) => (
                <tr key={charge.id}>
                  <td>{charge.label}</td>
                  <td>{chargeTiming(charge)}</td>
                  <td className="num">{formatInr(charge.amount)}</td>
                  <td>{taxText(charge.tax_included, charge.tax_percent)}</td>
                  <td>{showDate(charge.activated_on || activated)}</td>
                  <td>{chargeStatus(charge)}</td>
                  <td>
                    <div className="demo-row">
                      <LineLinks href={`${base}&line=charge-${charge.id}`} editing={line === `charge-${charge.id}`} />
                      {charge.frequency !== "once" && !left ? (
                        line === `remove-${charge.id}` ? null : <Link href={`${base}&line=remove-${charge.id}`}>Remove</Link>
                      ) : (
                        <form action={deleteCustomerCharge}>
                          <input type="hidden" name="customer_id" value={personId} />
                          <input type="hidden" name="charge_id" value={charge.id} />
                          <SubmitButton className="btn small">Delete</SubmitButton>
                        </form>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function DiscountFields({
  plans,
  name,
  applies,
  frequency,
  mode,
  value,
}: {
  plans: PlanOption[];
  name: string;
  applies: string;
  frequency: string;
  mode: string;
  value: number;
}) {
  return (
    <>
      <div className="row-2">
        <label className="field">
          <span>Name</span>
          <input name="name" maxLength={40} defaultValue={name} placeholder="Used when Custom discount is selected" />
        </label>
        <label className="field">
          <span>Applies to</span>
          <select name="applies_to" defaultValue={applies}>
            {plans.map((plan) => (
              <option key={plan.id} value={`plan:${plan.id}`}>
                {plan.name}
              </option>
            ))}
            <option value="router">Router charge</option>
            <option value="installation">Installation charge</option>
            <option value="service">Service charge</option>
            <option value="invoice">Full invoice</option>
          </select>
        </label>
      </div>
      <div className="row-2">
        <label className="field">
          <span>Frequency</span>
          <select name="frequency" defaultValue={frequency === "recurring" ? "recurring" : "once"}>
            <option value="once">One time</option>
            <option value="recurring">Always with the internet plan</option>
          </select>
        </label>
        <label className="field">
          <span>Basis</span>
          <select name="mode" defaultValue={mode === "percent" ? "percent" : "amount"}>
            <option value="amount">Amount (₹)</option>
            <option value="percent">Percent (%)</option>
          </select>
        </label>
      </div>
      <label className="field">
        <span>Value</span>
        <input name="value" type="number" min={1} step={1} required defaultValue={value || ""} placeholder="100" />
      </label>
    </>
  );
}
