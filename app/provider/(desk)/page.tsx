import Link from "next/link";
import { confirmUpiPayment, rejectUpiPayment, tryLinesNow } from "@/lib/actions";
import { requireRole } from "@/lib/auth";
import { countHeldPayments } from "@/lib/payment-import";
import { claimCheck } from "@/lib/upi-claim";
import { welcomeReport } from "@/lib/welcome";
import { BILL_TERMS, OVERAGE_RATE, isBillTerm, limitLabel, planForBook, termQuote, type BillTerm } from "@/lib/entitlements";
import { formatDate, formatInr, formatSpeed, formatStamp, greeting } from "@/lib/format";
import { hasBox, listStuckLines } from "@/lib/line-sync";
import { lineStatusLabel } from "@/lib/line-status";
import {
  countNoLineName,
  countTaxAdded,
  dashboard,
  getPlatformProfile,
  getSubscriber,
  getProvider,
  getUsage,
  listComplaints,
  listPendingUpiClaims,
  listPlans,
  subscriberStatusCounts,
} from "@/lib/queries";
import { carriedOverflow, syncDeskOverflow } from "@/lib/desk-billing";
import { gstAdded, showsGst } from "@/lib/tax";
import { DeskWelcome } from "@/components/desk-welcome";
import { SubmitButton } from "@/components/submit-button";
import { Banner, LineId, StatusPill } from "@/components/ui";

export const metadata = { title: "Overview" };

const STUCK_SHOWN = 20;

export default async function AdminHome({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; notice?: string; welcome?: string }>;
}) {
  const session = await requireRole("admin");
  const query = await searchParams;
  syncDeskOverflow(session.providerId);
  const provider = getProvider(session.providerId);
  const held = countHeldPayments(session.providerId);
  const claims = listPendingUpiClaims(session.providerId).map((claim) => {
    const person = getSubscriber(claim.customer_id, session.providerId);
    return { ...claim, check: person ? claimCheck(person, claim) : null };
  });
  const unwelcomed = welcomeReport(session.providerId).missing.length;
  const stuck = listStuckLines(session.providerId);
  const unnamed = hasBox(session.providerId) ? countNoLineName(session.providerId) : 0;
  const taxed = showsGst(provider?.gstin ?? "") ? 0 : countTaxAdded(session.providerId);
  const stats = dashboard(session.providerId);
  const usage = getUsage(session.providerId);
  const plans = listPlans(session.providerId);
  const unbilled = carriedOverflow(session.providerId);
  const width = Number.isFinite(usage.customerCap) ? Math.min(100, (usage.customers / usage.customerCap) * 100) : 12;
  const welcome = query.welcome === "1" ? welcomeData() : null;

  function welcomeData() {
    const term: BillTerm = provider && isBillTerm(provider.billing_term) ? provider.billing_term : "monthly";
    const termLabel = BILL_TERMS.find((item) => item.id === term)?.label ?? "Monthly";
    const planFee = termQuote(usage.catalog.price, term).due;
    const added = getPlatformProfile().gstin ? gstAdded(planFee) : null;
    const counts = subscriberStatusCounts(session.providerId);
    const openComplaints = listComplaints({ providerId: session.providerId }).filter(
      (item) => item.status === "open" || item.status === "in_progress",
    ).length;
    return {
      plan: `${usage.catalog.label} · ${termLabel}`,
      fee: added ? `${formatInr(planFee)} + GST ${formatInr(added.tax)}` : formatInr(planFee),
      trial: usage.trial,
      trialEnds: usage.trial.ends ? formatDate(usage.trial.ends) : "",
      stats: {
        subscribers: stats.subscribers,
        active: counts.active,
        suspended: counts.suspended,
        disconnected: counts.disconnected + counts.collection + counts.write_off,
        due: stats.due,
        overdue: stats.overdue,
        booked: formatInr(stats.booked),
        collected: formatInr(stats.collected),
        upiWaiting: claims.length,
        complaints: openComplaints,
        plans: plans.length,
        capacity: `${usage.customers} of ${limitLabel(usage.customerCap)}`,
      },
    };
  }

  return (
    <>
      {welcome ? (
        <DeskWelcome
          name={session.name}
          isOwner={session.isOwner}
          ispName={session.brandName}
          email={session.email}
          plan={welcome.plan}
          fee={welcome.fee}
          trialActive={welcome.trial.active}
          trialDaysLeft={welcome.trial.daysLeft}
          trialEnds={welcome.trialEnds}
          stats={welcome.stats}
        />
      ) : null}
      <header className="page-head">
        <div>
          <h1>{greeting()}</h1>
          <p>
            {session.brandName} is on {usage.catalog.label}. {stats.active} active lines. {stats.overdue} overdue.
            {session.isOwner ? ` Booked monthly revenue is ${formatInr(stats.booked)}.` : ""}
          </p>
        </div>
        <div className="demo-row">
          {plans.length === 0 ? (
            <Link className="btn primary" href="/provider/plans">
              Import plans
            </Link>
          ) : (
            <>
              <Link className="btn primary" href="/provider/import">
                Import subscribers
              </Link>
              <Link className="btn" href="/provider/subscriber/new">
                Add subscriber
              </Link>
            </>
          )}
        </div>
      </header>
      <Banner error={query.error} notice={query.notice} />
      {held > 0 ? (
        <p className="banner info">
          {held} imported {held === 1 ? "payment is" : "payments are"} not recorded yet, because {held === 1 ? "it needs" : "they need"} a check.{" "}
          <Link href="/provider/payments">Check {held === 1 ? "it" : "them"}</Link>
        </p>
      ) : null}
      {unwelcomed > 0 ? (
        <p className="banner info">
          {unwelcomed} new {unwelcomed === 1 ? "subscriber has" : "subscribers have"} not got the welcome email with their sign-in details.{" "}
          <Link href="/provider/import#welcome">Show {unwelcomed === 1 ? "it" : "them"}</Link>
        </p>
      ) : null}
      {plans.length === 0 ? (
        <p className="banner info">
          Add or import your internet plans before you import subscribers. The subscriber sheet matches plan names from your
          catalogue.{" "}
          <Link href="/provider/plans">Import plans</Link>
          {" · "}
          <Link href="/provider/plans?tab=plan">Add a plan</Link>
        </p>
      ) : null}
      {session.isOwner && !provider?.collect_upi ? (
        <p className="banner info">
          Subscribers can only pay cash right now. Add your business UPI ID and they also get a UPI QR code on their Pay page.{" "}
          <Link href="/provider/settings">Add UPI ID</Link>
        </p>
      ) : null}
      {taxed > 0 ? (
        <p className="banner info">
          No valid GSTIN is saved, so bills and receipts show no GST. {taxed} {taxed === 1 ? "subscriber still pays" : "subscribers still pay"} tax added on top of the
          price. A business that is not registered for GST must not collect it. <Link href="/provider/subscriber?billing=taxed">Show them</Link>
          {session.isOwner ? (
            <>
              {" · "}
              <Link href="/provider/upgrade">Add your GSTIN</Link>
            </>
          ) : null}
        </p>
      ) : null}
      {unnamed > 0 ? (
        <p className="banner info">
          {unnamed} {unnamed === 1 ? "subscriber has" : "subscribers have"} no PPPoE username, so the app cannot turn {unnamed === 1 ? "that line" : "those lines"} on or
          off. <Link href="/provider/subscriber?line=none">Show them</Link>
          {" · "}
          <Link href="/provider/import">Add them with a file</Link>
        </p>
      ) : null}
      {claims.length > 0 ? (
        <article className="card">
          <h2>UPI awaiting confirmation</h2>
          <p className="fine">
            These subscribers paid your UPI ID and sent the reference. Check that the amount reached your bank or UPI app, then confirm. Confirming moves the
            renewal and issues the receipt, unless the bill has grown since they paid. Reject leaves the renewal unchanged.
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Subscriber</th>
                  <th className="num">Amount</th>
                  <th>UPI reference</th>
                  <th>Sent</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {claims.map((claim) => (
                  <tr key={claim.id}>
                    <td>
                      <Link className="rowlink" href={`/provider/subscriber/${claim.customer_id}`}>
                        {claim.customer_name}
                      </Link>
                      <div>
                        <LineId id={claim.customer_id} />
                      </div>
                    </td>
                    <td className="num">
                      {formatInr(claim.amount)}
                      {claim.check ? <ClaimNote check={claim.check} promo={claim.promo_name} /> : null}
                    </td>
                    <td>{claim.utr}</td>
                    <td>{formatStamp(claim.created_at)}</td>
                    <td>
                      <div className="claim-actions">
                        <form action={confirmUpiPayment}>
                          <input type="hidden" name="claim_id" value={claim.id} />
                          <input type="hidden" name="gap" value={claim.check?.gap ?? 0} />
                          <SubmitButton className="btn small primary" pendingLabel="Confirming…">
                            {!claim.check || claim.check.renewed || claim.check.gap === 0
                              ? "Confirm"
                              : claim.check.gap > 0
                                ? "Confirm part payment"
                                : `Confirm with ${formatInr(-claim.check.gap)} extra`}
                          </SubmitButton>
                        </form>
                        <form action={rejectUpiPayment}>
                          <input type="hidden" name="claim_id" value={claim.id} />
                          <SubmitButton className="btn small" pendingLabel="Rejecting…">
                            Reject
                          </SubmitButton>
                        </form>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </article>
      ) : null}
      {stuck.length > 0 ? (
        <article className="card">
          <h2>Lines the network did not change</h2>
          <p className="fine">
            The status is saved here, but the router or RADIUS database did not accept it. An active subscriber may have no internet, and one who is off may
            still be connected. The app tries again every hour.
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Subscriber</th>
                  <th>Status here</th>
                  <th>What happened</th>
                </tr>
              </thead>
              <tbody>
                {stuck.slice(0, STUCK_SHOWN).map((person) => (
                  <tr key={person.id}>
                    <td>
                      <Link className="rowlink" href={`/provider/subscriber/${person.id}`}>
                        {person.name}
                      </Link>
                      <div>
                        <LineId id={person.id} />
                      </div>
                    </td>
                    <td>{lineStatusLabel(person.status)}</td>
                    <td className="fine">{person.line_error}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {stuck.length > STUCK_SHOWN ? <p className="fine">And {stuck.length - STUCK_SHOWN} more.</p> : null}
          <form action={tryLinesNow} className="line-retry">
            <SubmitButton className="btn small" pendingLabel="Trying…">
              Try now
            </SubmitButton>
          </form>
        </article>
      ) : null}
      <article className="card usage-card">
        <div className="usage-copy">
          <strong>
            {usage.customers} of {limitLabel(usage.customerCap)} customers
          </strong>
          <div className="meter" aria-hidden="true">
            <span style={{ width: `${width}%` }} />
          </div>
          <p className="fine">
            {usage.customers > usage.overflowCap
              ? `${usage.catalog.label} holds ${limitLabel(usage.customerCap)} subscribers and will not cover this book of ${usage.customers}. Upgrade to ${planForBook(usage.customers)}. ${
                  usage.trial.active
                    ? `Trial until ${formatDate(usage.trial.ends)}, so every subscriber stays until then. `
                    : usage.trial.ended
                      ? `The trial ended on ${formatDate(usage.trial.ends)}. Adding subscribers stays paused until this desk is on a plan that covers the book. `
                      : ""
                }`
              : usage.trial.ended
              ? `The trial ended on ${formatDate(usage.trial.ends)}. Adding subscribers is paused. Existing lines can still be billed. `
              : usage.overflowSlots === 0
                ? `Past the 10% overflow (${limitLabel(usage.overflowCap)}). Upgrade to the next tier to add more. `
                : usage.overage > 0
                  ? `${usage.overage} subscribers over the ${limitLabel(usage.customerCap)} cap${usage.feeCustomers > usage.customers ? `, from the most this month (${usage.feeCustomers})` : ""}, at ₹${OVERAGE_RATE} each (${formatInr(usage.overageDue)} this month). ${usage.overflowSlots} overflow slots left. ${
                      unbilled > 0
                        ? `${formatInr(unbilled)} was added after this month's invoice was paid, so it is added to next month's bill together with next month's overflow. `
                        : ""
                    }`
                  : `${limitLabel(usage.customerSlots)} customer slots left. A short overflow runs to ${limitLabel(usage.overflowCap)} at ₹${OVERAGE_RATE} each. `}
            {usage.trial.active && usage.customers <= usage.overflowCap
              ? `Trial until ${formatDate(usage.trial.ends)}. The first month can take the whole list. `
              : ""}
            {plans.length === 0 ? (
              <>
                <Link href="/provider/plans">Import plans</Link>
                {" · "}
                <Link href="/provider/import">Import subscribers</Link>
              </>
            ) : (
              <Link href="/provider/import">Import</Link>
            )}
          </p>
        </div>
        <Link className="btn primary" href="/provider/upgrade">
          Upgrade
        </Link>
      </article>
      <section className={session.isOwner ? "stats" : "stats pair"}>
        {session.isOwner ? (
          <>
            <article className="stat">
              <span>Booked monthly</span>
              <b>{formatInr(stats.booked)}</b>
            </article>
            <article className="stat">
              <span>Collected this month</span>
              <b className="money">{formatInr(stats.collected)}</b>
            </article>
          </>
        ) : null}
        <article className="stat">
          <span>Due within 7 days</span>
          <b>{stats.due}</b>
        </article>
        <article className="stat">
          <span>Overdue bills</span>
          <b>{stats.overdue}</b>
        </article>
      </section>
      <section className="split">
        <article className="card">
          <h2>Renewals</h2>
          <p className="fine">
            Overdue, and anything due in the next 14 days.
          </p>
          {stats.renewals.length === 0 ? (
            <p>No renewals in that window.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Subscriber</th>
                    <th>Internet plan</th>
                    <th>Renewal</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.renewals.map((person) => (
                    <tr key={person.id}>
                      <td>
                        <Link className="rowlink" href={`/provider/subscriber/${person.id}`}>
                          {person.name}
                        </Link>
                        <div>
                          <LineId id={person.id} />
                        </div>
                      </td>
                      <td>
                        {person.plan_name}
                        <div className="fine">{formatSpeed(person.speed_mbps)}</div>
                      </td>
                      <td>{formatDate(person.renew_date)}</td>
                      <td>
                        <StatusPill status={person.status} renewDate={person.renew_date} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </article>
        <article className="card">
          <h2>Recent payments</h2>
          {stats.recent.length === 0 ? (
            <p>No payments recorded yet.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Subscriber</th>
                    <th className="num">Amount</th>
                    <th>When</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.recent.map((payment) => (
                    <tr key={payment.id}>
                      <td>
                        <Link className="rowlink" href={`/provider/subscriber/${payment.customer_id}`}>
                          {payment.customer_name}
                        </Link>
                        <div className="fine">{payment.method}</div>
                      </td>
                      <td className="num">{formatInr(payment.amount)}</td>
                      <td>
                        {formatDate(payment.paid_at)}
                        <div className="fine">
                          <Link href={`/provider/receipt/income/${payment.id}`}>{payment.paid_from ? "Bill" : "Receipt"}</Link>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </article>
      </section>
    </>
  );
}

function ClaimNote({ check, promo }: { check: Parameters<typeof GapNote>[0]["check"] & { promo: number; owed: number }; promo: string }) {
  return (
    <>
      {check.promo > 0 ? (
        <div className="fine">
          {check.renewed ? "" : `They owe ${formatInr(check.owed)}. `}Promo {promo} takes off {formatInr(check.promo)}.
        </div>
      ) : null}
      <GapNote check={check} />
    </>
  );
}

/** Said only when the bill is not what the subscriber paid. */
function GapNote({ check }: { check: { gap: number; billGap: number; renewed: boolean } }) {
  if (check.renewed) return <div className="fine">This bill was renewed after they paid.</div>;
  if (check.gap > 0) return <div className="fine">{check.billGap > 0 ? "This is less than the bill now." : "This closes the oldest bill."} {formatInr(check.gap)} will still be due.</div>;
  if (check.gap < 0) return <div className="fine">This is {formatInr(-check.gap)} more than they owe now. If you confirm, the extra is kept for later bills.</div>;
  return null;
}
