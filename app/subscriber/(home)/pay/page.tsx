import Link from "next/link";
import { notFound } from "next/navigation";
import QRCode from "qrcode";
import { applySubscriberPromo, payBill, sendUpiPayment } from "@/lib/actions";
import { requireRole } from "@/lib/auth";
import { KeepForm } from "@/components/keep-form";
import { AddPromo } from "@/components/add-promo";
import { PayMethods } from "@/components/pay-methods";
import { SubmitButton } from "@/components/submit-button";
import { Banner } from "@/components/ui";
import { allows } from "@/lib/entitlements";
import { billCycleLabel } from "@/lib/bill-cycle";
import { owedBy } from "@/lib/owed";
import { checkPromo } from "@/lib/promo";
import { billTaxNote } from "@/lib/charges";
import { connectionId, formatDate, formatInr, formatSpeed, formatStamp, todayISO } from "@/lib/format";
import {
  collectOptions,
  getProvider,
  getSubscriberByUserId,
  latestUpiClaim,
} from "@/lib/queries";

export const metadata = { title: "Pay bill" };

function upiLink(input: { upi: string; payee: string; amount: number; note: string }) {
  const parts = [
    ["pa", input.upi],
    ["pn", input.payee],
    ["am", input.amount.toFixed(2)],
    ["cu", "INR"],
    ["tn", input.note],
  ];
  return `upi://pay?${parts.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("&")}`;
}

export default async function PayPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; notice?: string; promo?: string }>;
}) {
  const session = await requireRole("customer");
  const query = await searchParams;
  const person = getSubscriberByUserId(session.uid);
  if (!person) notFound();
  const provider = getProvider(session.providerId);
  const ways = collectOptions(provider);
  const owed = owedBy(person);
  const bill = owed.open;
  // Everything that is due by now. A promo is for one bill, the oldest.
  const { due, balance, bills } = owed;
  const checked = query.promo ? checkPromo(person, session.providerId, query.promo, bill) : null;
  const promo = checked?.ok ? checked : null;
  const off = promo?.off ?? 0;
  const payable = balance - off;
  const nextDate = owed.next;
  const notice =
    query.notice === "gateway"
      ? "The payment gateway is not connected yet. Nothing was charged, the renewal is unchanged, and no receipt was issued."
      : query.notice;
  const online = allows(session.productPlan, "onlinePay") && balance > 0;
  const showGateway = online && ways.gateway;
  const showUpi = online && ways.upi && !ways.gateway;
  const claim = latestUpiClaim(person.id);
  const sameBill = claim && claim.renew_date === person.renew_date;
  const waiting = sameBill && claim.status === "pending" ? claim : undefined;
  const refused = sameBill && claim.status === "rejected" ? claim : undefined;
  const payee = provider?.collect_payee || session.brandName;
  const link =
    showUpi && payable > 0 && provider && !waiting
      ? upiLink({ upi: provider.collect_upi, payee, amount: payable, note: `${session.brandName} ${connectionId(person.id)}` })
      : "";
  const qr = link ? await QRCode.toString(link, { type: "svg", margin: 1, width: 196, color: { dark: "#14261e", light: "#ffffff" } }) : "";

  return (
    <>
      <p>
        <Link className="back" href="/subscriber">
          My connection
        </Link>
      </p>
      <header className="page-head pay-page-head">
        <div>
          <h1>Pay bill</h1>
        </div>
      </header>
      <Banner error={query.error} notice={notice} />
      <article className="card pay-card">
        <header className="pay-hero">
          <span className="pay-kicker">Amount due</span>
          <p className="pay-amount">{formatInr(payable)}</p>
          <p className="pay-sub">
            {person.plan_name} · {formatSpeed(person.speed_mbps)} · {billCycleLabel(person.bill_cycle).toLowerCase()} · {person.left_on ? `final bill, closed ${formatDate(person.left_on)}` : bills.length > 1 ? `${bills.length} unpaid bills` : `due ${formatDate(person.renew_date)}`}
          </p>
          {bill.partPaid > 0 ? (
            <p className="pay-sub">
              {bill.partPaid > due ? `${formatInr(bill.partPaid)} paid in advance. This bill is ${formatInr(due)}, so ${formatInr(bill.partPaid - due)} ${person.left_on ? "is more than the bill" : "stays for later bills"}` : `${formatInr(bill.partPaid)} of ${formatInr(due)} already received`}
            </p>
          ) : null}
          {off > 0 && promo ? (
            <p className="pay-chip">
              <span>
                {promo.name} takes {formatInr(off)} off {formatInr(balance)}
              </span>
              <Link href="/subscriber/pay">Remove</Link>
            </p>
          ) : null}
        </header>
        <div className="pay-body">
          <p className="pay-note">
            {person.left_on ? "This is your final bill. A confirmed payment settles it, and the receipt is issued then." : `A confirmed payment moves the renewal to ${formatDate(nextDate)}, and the receipt is issued then.`}
            {bills.length > 1 ? ` Bills due: ${bills.map((item) => `${formatDate(item.dueOn)} ${formatInr(item.due)}`).join("; ")}.` : bill.lines.length > 1 ? ` This bill: ${bill.lines.map((line) => `${line.description} ${formatInr(line.amount)}`).join("; ")}.` : ""}
            {billTaxNote(bill.tax)}
          </p>
          {online && payable === 0 && promo && !waiting ? (
            <section className="pay-way">
              <h2>Nothing left to pay</h2>
              <p className="pay-note">{promo.name} covers this whole bill. Use it to close the bill now.</p>
              <KeepForm action={payBill} className="pay-form">
                <input type="hidden" name="promo" value={promo.name} />
                <SubmitButton className="btn primary pay-submit" pendingLabel="Closing the bill…">
                  Use {promo.name}
                </SubmitButton>
              </KeepForm>
            </section>
          ) : null}
          {showGateway && payable > 0 ? (
            <KeepForm action={payBill} actions={{ promo: applySubscriberPromo }} className="pay-form">
              <PayMethods />
              <AddPromo code={off > 0 && promo ? promo.name : ""} />
              <SubmitButton className="btn primary pay-submit" pendingLabel="Contacting the gateway…">
                Pay {formatInr(payable)}
              </SubmitButton>
            </KeepForm>
          ) : null}
          {showUpi && waiting ? (
            <section className="pay-way">
              <h2>UPI payment sent</h2>
              <p className="pay-note">
                {formatInr(waiting.amount)} with UPI reference {waiting.utr} was sent on {formatStamp(waiting.created_at)}. {session.brandName} checks
                that the money arrived, then confirms it. {person.left_on ? "The receipt appears after that." : "The renewal moves and the receipt appears after that."}
              </p>
            </section>
          ) : null}
          {showUpi && payable > 0 && !waiting && provider ? (
            <section className="pay-way">
              <h2>Pay by UPI</h2>
              {refused ? (
                <p className="banner bad">
                  UPI reference {refused.utr} was not confirmed by {session.brandName}. If the money left your account, call them with that reference.
                </p>
              ) : null}
              <div className="upi-pay">
                <div className="upi-qr" aria-label="UPI QR code" dangerouslySetInnerHTML={{ __html: qr }} />
                <div className="upi-copy">
                  <p className="pay-note">
                    Scan with GPay, PhonePe, Paytm, or your bank app. {formatInr(payable)} and {connectionId(person.id)} are filled in.
                  </p>
                  <p className="upi-id">
                    <span>{payee}</span>
                    <strong>{provider.collect_upi}</strong>
                  </p>
                  <a className="btn upi-open" href={link}>
                    Pay with UPI app
                  </a>
                </div>
              </div>
              <KeepForm action={applySubscriberPromo} className="pay-form">
                <AddPromo code={off > 0 && promo ? promo.name : ""} />
              </KeepForm>
              <KeepForm action={sendUpiPayment} className="pay-form">
                <input type="hidden" name="promo" value={off > 0 && promo ? promo.name : ""} />
                <label className="field pay-field">
                  <span>UPI reference after paying</span>
                  <input
                    name="utr"
                    required
                    inputMode="numeric"
                    autoComplete="off"
                    minLength={12}
                    maxLength={12}
                    pattern="[0-9]{12}"
                    title="The 12-digit UPI reference (UTR) from your UPI app"
                    placeholder="12-digit UPI reference"
                  />
                </label>
                <SubmitButton className="btn primary pay-submit" pendingLabel="Sending…">
                  I have paid {formatInr(payable)}
                </SubmitButton>
              </KeepForm>
            </section>
          ) : null}
          {bill.covered && balance === 0 ? (
            <section className="pay-way">
              <h2>Nothing left to pay</h2>
              <p className="pay-note">Your payments cover this bill. {person.left_on ? "" : person.status === "active" ? `It renews by itself on ${formatDate(person.renew_date)}.` : `${session.brandName} will close it and move the renewal.`}</p>
            </section>
          ) : (
          <section className="pay-way">
            <h2>Pay cash</h2>
            <p className="pay-note">
              Pay {formatInr(balance)} at the {session.brandName} office or to the collection agent
              {session.supportPhone ? `, or call ${session.supportPhone}` : ""}. Give your connection ID, {connectionId(person.id)}. The provider records it on your
              line{person.left_on ? "" : ", and the renewal moves then"}.
            </p>
          </section>
          )}
        </div>
      </article>
    </>
  );
}
