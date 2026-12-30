import { ProviderTable, type ProviderRow } from "@/components/provider-table";
import { requireOperator } from "@/lib/auth";
import { BILL_TERMS, CATALOG, isBillTerm, type ProductPlan } from "@/lib/entitlements";
import { daysUntil, formatClock, formatDate, formatInr, isDate, todayISO } from "@/lib/format";
import Link from "next/link";
import { lateDeskFee, nextDeskFeeDate } from "@/lib/desk-billing";
import { operatorDesk } from "@/lib/queries";
import { listDeskCharges } from "@/lib/receipts";

function trialText(ends: string) {
  if (!ends) return "—";
  const clock = formatClock(ends);
  if (daysUntil(ends.slice(0, 10)) < 0) return `Ended ${clock}`;
  return clock;
}

function isPlan(value: string): value is ProductPlan {
  return value in CATALOG;
}

export const metadata = { title: "Providers" };

export default async function OperatorHome() {
  await requireOperator();
  const desk = operatorDesk();
  const charges = listDeskCharges();
  const reported = charges.filter((charge) => charge.reported_at && !charge.paid_at).length;
  const twice = charges.filter((charge) => charge.twice).length;
  const rows: ProviderRow[] = desk.providers.map((provider) => {
    const place = [provider.city, provider.state].filter(Boolean).join(", ");
    const termId = isBillTerm(provider.billing_term) ? provider.billing_term : "monthly";
    const term = BILL_TERMS.find((item) => item.id === termId)?.label ?? "Monthly";
    const plan = isPlan(provider.product_plan) ? CATALOG[provider.product_plan].label : provider.product_plan;
    const cycleDue = provider.closed_at ? "" : lateDeskFee(provider.id) || nextDeskFeeDate(provider);
    const promised = isDate(provider.promise_on) && provider.promise_on >= todayISO();
    const due = promised ? provider.promise_on : cycleDue;
    const desk = provider.closed_at
      ? `Closed ${formatDate(provider.closed_at)}`
      : provider.quit_on && provider.quit_on <= todayISO()
        ? "Waiting on payments"
        : provider.quit_on
          ? `Closing ${formatDate(provider.quit_on)}`
          : "Open";
    const stateKind = provider.closed_at ? "closed" : provider.quit_on && provider.quit_on <= todayISO() ? "waiting" : provider.quit_on ? "closing" : "open";
    return {
      id: provider.id,
      isp: provider.name,
      owner: [provider.owner_name, provider.owner_email].filter(Boolean).join(" · "),
      place,
      plan,
      term,
      book: provider.subscriber_base > 0 ? String(provider.subscriber_base) : "—",
      opened: formatClock(provider.created_at),
      openedSort: provider.created_at,
      lastLogin: provider.last_login ? formatClock(provider.last_login) : "Not yet",
      lastLoginSort: provider.last_login,
      trial: trialText(provider.trial_ends),
      trialSort: provider.trial_ends,
      paymentDue: due ? formatClock(due) : "—",
      paymentDueSort: due,
      paymentNote: promised ? "Promise to Pay" : "",
      fee: formatInr(provider.fee),
      staff: String(provider.staff),
      support: provider.support_phone || "—",
      subscribers: String(provider.subscribers),
      active: String(provider.active),
      paused: String(provider.paused),
      overdue: String(provider.overdue),
      desk,
      stateKind,
    };
  });

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Providers</h1>
          <p>
            {desk.providers.length} ISP desks. Booked desk fees are {formatInr(desk.booked)} a month. No card has been
            charged.
          </p>
        </div>
      </header>
      {reported > 0 ? (
        <p className="banner info">
          {reported} desk {reported === 1 ? "payment waits" : "payments wait"} for you to confirm. <Link href="/zignal/revenue">Show them</Link>
        </p>
      ) : null}
      {twice > 0 ? (
        <p className="banner info">
          {twice} open {twice === 1 ? "invoice is" : "invoices are"} for days the ISP also paid online. <Link href="/zignal/revenue">Check them</Link>
        </p>
      ) : null}
      <section className="stats">
        <article className="stat">
          <span>Providers</span>
          <b>{desk.providers.length}</b>
        </article>
        <article className="stat">
          <span>Booked desk fees</span>
          <b className="money">{formatInr(desk.booked)}</b>
        </article>
        <article className="stat">
          <span>Active lines</span>
          <b>{desk.active}</b>
        </article>
        <article className="stat">
          <span>Paused lines</span>
          <b>{desk.paused}</b>
        </article>
      </section>
      <article className="card">
        <p>
          {desk.subscribers} subscribers across every desk. {desk.overdue} lines are past their renewal date. A past-due
          line stays active until the ISP turns it off, unless Disconnect on non-pay is on for that subscriber.
        </p>
        <p className="fine">
          {desk.plans.map((item) => `${item.label} ${item.providers}`).join(" · ")}. Fees are {formatInr(CATALOG.pro.price)}{" "}
          Pro, {formatInr(CATALOG.ultra.price)} Ultra, and {formatInr(CATALOG.premium_3000.price)} to{" "}
          {formatInr(CATALOG.premium_30000.price)} across the Premium tiers. GST is added on top.
        </p>
      </article>
      <article className="card">
        {desk.providers.length === 0 ? (
          <p>No providers yet.</p>
        ) : (
          <ProviderTable rows={rows} />
        )}
      </article>
    </>
  );
}
