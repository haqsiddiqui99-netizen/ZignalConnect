import Link from "next/link";
import { notFound } from "next/navigation";
import { changePassword, dismissOffer, markOfferInterest, setOfferOptOut } from "@/lib/actions";
import { requireRole } from "@/lib/auth";
import { KeepForm } from "@/components/keep-form";
import { MIN_PASSWORD, PASSWORD_HINT } from "@/lib/password-rule";
import { SubmitButton } from "@/components/submit-button";
import { Banner, StatusPill } from "@/components/ui";
import { billCycleLabel } from "@/lib/bill-cycle";
import { lineStuck } from "@/lib/line-sync";
import { owedBy } from "@/lib/owed";
import { dueDates } from "@/lib/reminder-text";
import {
  connectionId,
  dueLabel,
  formatDate,
  formatInr,
  formatSpeed,
  formatStamp,
  isDate,
  todayISO,
} from "@/lib/format";
import { allows } from "@/lib/entitlements";
import {
  getSubscriberByUserId,
  listCustomerOffers,
  listPayments,
  listReminders,
} from "@/lib/queries";

export const metadata = { title: "My connection" };

function billingReminder(status: string, renewDate: string, plan: string, dueAmount: number, next: string, promiseOn: string, dates: string[]) {
  const due = formatInr(dueAmount);
  const nextRenewal = formatDate(next);
  if (status === "suspended" || status === "disconnected") {
    const word = status === "disconnected" ? "disconnected" : "paused";
    return {
      title: status === "disconnected" ? "Service is disconnected" : "Service is paused",
      body: `This line is ${word}. Pay ${due} to turn ${plan} back on. Renewal will move to ${nextRenewal}.`,
    };
  }
  if (status === "collection") {
    return {
      title: "Account is in collection",
      body: `${plan} is in collection. The amount due is ${due}.`,
    };
  }
  if (status === "write_off") {
    return {
      title: "Account is written off",
      body: `${plan} is written off. Contact the provider before paying this line.`,
    };
  }
  if (promiseOn && promiseOn >= todayISO()) {
    return {
      title: "Promise to pay",
      body: `${plan} stays on until ${formatDate(promiseOn)}. The renewal date stays ${formatDate(renewDate)}. Pay ${due} on or before the promise date.`,
    };
  }
  const label = dueLabel(renewDate);
  if (label.includes("overdue") && dates.length > 1) {
    return {
      title: `${dates.length} bills are unpaid`,
      body: `${plan} was due on ${dueDates(dates)}. Pay ${due} in total to carry the connection forward.`,
    };
  }
  if (label.includes("overdue")) {
    return {
      title: "Renewal overdue",
      body: `${plan} was due on ${formatDate(renewDate)}. Pay ${due} to carry the connection forward.`,
    };
  }
  if (label === "Due today" || label === "Due tomorrow" || label.startsWith("Due in")) {
    const days = label;
    const soon = days === "Due today" || days === "Due tomorrow" || /Due in [1-7] day/.test(days);
    if (soon) {
      return {
        title: days === "Due today" ? "Renewal is today" : days === "Due tomorrow" ? "Renewal is tomorrow" : "Renewal coming up",
        body: `${plan} renews on ${formatDate(renewDate)} (${label.toLowerCase()}). Amount due is ${due}.`,
      };
    }
  }
  return {
    title: "Account is current",
    body: `Next renewal is ${formatDate(renewDate)}. A reminder is posted here 3 days before that date and on the due date, if the bill is still open.`,
  };
}

export default async function PortalHome({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; notice?: string }>;
}) {
  const session = await requireRole("customer");
  const query = await searchParams;
  const person = getSubscriberByUserId(session.uid);
  if (!person) notFound();
  const payments = listPayments({ customerId: person.id }).slice(0, 3);
  const reminders = listReminders(person.id);
  const offers = listCustomerOffers(person.id);
  const owed = owedBy(person);
  const bill = owed.open;
  const several = owed.bills.length > 1;
  const live = person.left_on
    ? {
        title: "Your connection is closed",
        body: `It was closed on ${formatDate(person.left_on)}. ${bill.balance > 0 ? `Your final bill is ${formatInr(bill.balance)}.` : "Nothing is left to pay."} To have it again, contact ${session.brandName}.`,
      }
    : person.status === "active" && lineStuck(person)
    ? { title: "Your line is not on yet", body: `Your account is active, but the network has not turned your line on. It is tried again every hour. If it stays off, contact ${session.brandName}.` }
    : bill.covered && owed.balance === 0 && person.status !== "write_off"
      ? { title: "Payment received", body: `Your payments cover this bill. ${person.status === "active" ? `It renews by itself on ${formatDate(person.renew_date)}.` : `${session.brandName} will close it and move the renewal.`}` }
      : billingReminder(person.status, person.renew_date, person.plan_name, owed.balance, owed.next, person.promise_on, owed.bills.map((item) => item.dueOn));

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Hello, {person.name.split(" ")[0]}</h1>
          <p>Your line, the next renewal, and anything your provider has sent you.</p>
        </div>
      </header>
      <Banner error={query.error} notice={query.notice} />
      <section className="hero-card">
        <div>
          <p className="eyebrow">{connectionId(person.id)}</p>
          <h1>{person.plan_name}</h1>
          <p>
            {formatSpeed(person.speed_mbps)} · {person.data_cap}
          </p>
          <div style={{ marginTop: 12 }}>
            <StatusPill status={person.status} renewDate={person.renew_date} left={person.left_on} />
          </div>
        </div>
        <div>
          <p className="hero-price">{formatInr(owed.balance)}</p>
          {several ? <p>for {owed.bills.length} unpaid bills</p> : null}
          {bill.partPaid > 0 ? (
            <p>
              {bill.partPaid > owed.due ? `${formatInr(bill.partPaid)} paid in advance` : `${formatInr(bill.partPaid)} of ${formatInr(owed.due)} received`}
            </p>
          ) : null}
          <p>
            {billCycleLabel(person.bill_cycle).toLowerCase()} · {person.left_on ? `closed ${formatDate(person.left_on)}` : `renews ${formatDate(person.renew_date)}`}
            {isDate(person.promise_on) && person.promise_on >= todayISO() ? ` · promise ${formatDate(person.promise_on)}` : ""}
          </p>
          <div style={{ marginTop: 14 }}>
            {person.left_on && bill.balance <= 0 ? null : (
              <Link className="btn light" href="/subscriber/pay">
                {person.left_on ? "Pay final bill" : "Pay renewal"}
              </Link>
            )}
          </div>
        </div>
      </section>
      {offers.length > 0 ? (
        <article className="card">
          <h2>Offers for you</h2>
          <div className="stack">
            {offers.map((offer) => (
              <div className="offer-card" key={offer.id}>
                <h3>{offer.title}</h3>
                <p>{offer.body}</p>
                {offer.plan_name || offer.discount_name ? (
                  <p className="fine">{[offer.plan_name && `Plan: ${offer.plan_name}`, offer.discount_name && `Discount: ${offer.discount_name}`].filter(Boolean).join(" · ")}</p>
                ) : null}
                <p className="fine">
                  {formatStamp(offer.created_at)}
                  {offer.valid_until ? ` · valid until ${formatDate(offer.valid_until)}` : ""}
                </p>
                <div className="demo-row">
                  {offer.interested_at ? (
                    <span className="pill ok">{session.brandName} will contact you</span>
                  ) : (
                    <form action={markOfferInterest}>
                      <input type="hidden" name="offer_id" value={offer.id} />
                      <SubmitButton className="btn primary small" pendingLabel="Sending…">
                        I&apos;m interested
                      </SubmitButton>
                    </form>
                  )}
                  <form action={dismissOffer}>
                    <input type="hidden" name="offer_id" value={offer.id} />
                    <SubmitButton className="btn small" pendingLabel="Hiding…">
                      Hide
                    </SubmitButton>
                  </form>
                </div>
              </div>
            ))}
          </div>
        </article>
      ) : null}
      <section className="split">
        <article className="card">
          <h2>Reminder</h2>
          <div className="reminder">
            <strong>{live.title}</strong>
            <p>{live.body}</p>
          </div>
          {allows(session.productPlan, "renewalReminders") && person.reminders ? (
            <p className="fine">
              An email goes out 3 days before each due date and on the due date, using the wording your provider saved. A copy stays on this page. A bill that is already paid does not get one.
            </p>
          ) : null}
          {reminders.length > 0 ? (
            <div className="list">
              <p className="fine">Messages from your provider</p>
              {reminders.map((reminder) => (
                <div key={reminder.id}>
                  <strong>{reminder.title}</strong>
                  <div className="fine">{formatStamp(reminder.created_at)}</div>
                  <p>{reminder.body}</p>
                </div>
              ))}
            </div>
          ) : null}
        </article>
        <article className="card">
          <h2>Account</h2>
          <dl className="facts">
            <dt>Name</dt>
            <dd>{person.name}</dd>
            <dt>Mobile</dt>
            <dd>{person.mobile}</dd>
            <dt>Email</dt>
            <dd>{person.email}</dd>
            <dt>Address</dt>
            <dd>
              {person.address}, {[person.city, person.state, person.pincode].filter(Boolean).join(" ")}
              {person.country ? `, ${person.country}` : ""}
            </dd>
            <dt>Installed</dt>
            <dd>{formatDate(person.installation_date)}</dd>
            <dt>Internet plan</dt>
            <dd>{person.plan_description}</dd>
          </dl>
          {person.left_on ? null : (
          <form action={setOfferOptOut} className="demo-row" style={{ marginTop: 14, alignItems: "center" }}>
            <input type="hidden" name="off" value={person.offers_opt_out ? "0" : "1"} />
            <span className="fine">
              {person.offers_opt_out
                ? "Offers from your provider are off. Bills and payment reminders still arrive."
                : "You get new plans and special offers from your provider."}
            </span>
            <SubmitButton className="btn small" pendingLabel="Saving…">
              {person.offers_opt_out ? "Turn offers on" : "Stop offers"}
            </SubmitButton>
          </form>
          )}
        </article>
      </section>
      <section className="split">
        <article className="card">
          <h2>Recent receipts</h2>
          {payments.length === 0 ? (
            <p>No payments yet.</p>
          ) : (
            <table>
              <tbody>
                {payments.map((payment) => (
                  <tr key={payment.id}>
                    <td>
                      {formatStamp(payment.paid_at)}
                      <div className="fine">{payment.reference}</div>
                      <Link href={`/subscriber/receipt/${payment.id}`}>{payment.paid_from ? "Bill" : "Receipt"}</Link>
                    </td>
                    <td>{payment.method}</td>
                    <td className="num">{formatInr(payment.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p style={{ marginTop: 12 }}>
            <Link className="back" href="/subscriber/receipts">
              All receipts
            </Link>
          </p>
        </article>
        <article className="card">
          <h2>Password</h2>
          <KeepForm action={changePassword} className="stack">
            <label className="field">
              <span>Current password</span>
              <input name="current_password" type="password" autoComplete="current-password" required />
            </label>
            <label className="field">
              <span>New password</span>
              <input name="new_password" type="password" autoComplete="new-password" required minLength={MIN_PASSWORD} />
              <span className="fine">{PASSWORD_HINT.subscriber}</span>
            </label>
            <label className="field">
              <span>Confirm</span>
              <input name="confirm_password" type="password" autoComplete="new-password" required minLength={MIN_PASSWORD} />
            </label>
            <SubmitButton className="btn small">Update password</SubmitButton>
          </KeepForm>
        </article>
      </section>
    </>
  );
}
