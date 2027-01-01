import Link from "next/link";
import { notFound } from "next/navigation";
import { resetPortalPassword, tryLinesNow } from "@/lib/actions";
import { BillingHistory } from "@/components/billing-history";
import { LeaveCard, LeftCard } from "@/components/leaving-card";
import { KeepForm } from "@/components/keep-form";
import { ReminderForm } from "@/components/reminder-form";
import { SubscriberBilling } from "@/components/subscriber-billing";
import { SubscriberForm } from "@/components/subscriber-form";
import { SubscriberSheet } from "@/components/subscriber-sheet";
import { SubmitButton } from "@/components/submit-button";
import { Banner, StatusPill } from "@/components/ui";
import { requireRole } from "@/lib/auth";
import { openBill, partPaid } from "@/lib/balance";
import { listBillingChanges } from "@/lib/billing-history";
import { allows } from "@/lib/entitlements";
import { connectionId, formatStamp } from "@/lib/format";
import { presetReminder } from "@/lib/reminder-text";
import { whatsAppRemindersReady } from "@/lib/whatsapp";
import { failedCut, lineStuck } from "@/lib/line-sync";
import { owedBy } from "@/lib/owed";
import { getSubscriber, listCancelledPayments, listChargeCatalogue, listCustomerCharges, listCustomerDiscounts, listCustomerExtraPlans, listDiscountCatalogue, listPayments, listPlans, listReminders } from "@/lib/queries";

const TABS = [
  { id: "account", label: "Account" },
  { id: "invoice", label: "Invoice" },
  { id: "plans", label: "Active plans" },
  { id: "payment", label: "Payment" },
  { id: "reminders", label: "Reminders" },
  { id: "password", label: "Password reset" },
] as const;

const HISTORY_SHOWN = 20;

type Tab = (typeof TABS)[number]["id"];

function readTab(value: string | undefined): Tab {
  if (value === "billing" || value === "invoice") return "invoice";
  if (value === "plans" || value === "payment" || value === "reminders" || value === "password") return value;
  return "account";
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireRole("admin");
  const { id } = await params;
  const person = getSubscriber(Number(id), session.providerId);
  return { title: person?.name ?? "Subscriber" };
}

export default async function CustomerDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; notice?: string; tab?: string; line?: string; edit?: string; view?: string; history?: string; leave?: string; left_on?: string }>;
}) {
  const session = await requireRole("admin");
  const { id } = await params;
  const query = await searchParams;
  const person = getSubscriber(Number(id), session.providerId);
  if (!person) notFound();
  const cutFailed = failedCut(person) && openBill(person).balance > 0 ? failedCut(person) : "";
  const tab = readTab(query.tab);
  const editing = tab === "account" && query.edit === "1";
  const leaving = tab === "account" && query.leave === "1" && !person.left_on && person.status !== "write_off";
  const showArea = allows(session.productPlan, "areas");
  const billing = tab === "invoice" || tab === "plans";
  const plans = tab === "plans" || editing ? listPlans(session.providerId) : [];
  const reminders = tab === "reminders" ? listReminders(person.id) : [];
  const owed = tab === "reminders" ? owedBy(person) : null;
  const balance = owed?.balance ?? 0;
  const bill = { plan: person.plan_name, renewDate: person.renew_date, balance, dates: owed?.bills.map((item) => item.dueOn) };
  const presets = balance > 0 && !person.left_on ? { upcoming: presetReminder("upcoming", bill), overdue: presetReminder("overdue", bill) } : null;
  const payments = tab === "payment" || tab === "invoice" ? listPayments({ customerId: person.id }) : [];
  const savedCharges = billing ? listCustomerCharges(person.id) : [];
  const discounts = billing ? listCustomerDiscounts(person.id) : [];
  const extraPlans = billing ? listCustomerExtraPlans(person.id) : [];
  const chargeOptions = tab === "plans" ? listChargeCatalogue(session.providerId) : [];
  const offerOptions = tab === "plans" ? listDiscountCatalogue(session.providerId) : [];
  const allHistory = query.history === "all";
  // One more than is shown, to know whether there are older ones.
  const history = tab === "plans" || tab === "payment" ? listBillingChanges(person.id, allHistory ? 1000 : HISTORY_SHOWN + 1, tab === "payment" ? "payments" : "bill") : [];
  const invoiceView = query.view === "closed" ? "closed" : "open";

  return (
    <>
      <header className="page-head">
        <div>
          <div className="head-line">
            <Link className="btn small" href="/provider/subscriber">
              ← All subscribers
            </Link>
            <h1>{person.name}</h1>
          </div>
          <p>{connectionId(person.id)}</p>
        </div>
        <StatusPill status={person.status} renewDate={person.renew_date} left={person.left_on} />
      </header>
      <Banner error={query.error} notice={query.notice} />
      {cutFailed ? (
        <p className="banner bad">
          This line should be off for an unpaid bill, but it is still connected. {cutFailed} The app tries again every hour between 9 am and 8 pm.
        </p>
      ) : null}
      {lineStuck(person) ? (
        <div className="banner bad line-stuck">
          <p>
            {person.status === "active" ? "This line should be on, but it is still off on the network." : "This line should be off, but it may still be connected."}{" "}
            {person.line_error} The app tries again every hour.
          </p>
          <form action={tryLinesNow}>
            <input type="hidden" name="customer_id" value={person.id} />
            <SubmitButton className="btn small" pendingLabel="Trying…">
              Try now
            </SubmitButton>
          </form>
        </div>
      ) : null}
      {person.left_on ? <LeftCard person={person} /> : null}
      <nav className="catalogue-tabs" aria-label="Subscriber">
        {TABS.map((item) => (
          <Link key={item.id} href={`/provider/subscriber/${person.id}?tab=${item.id}`} className={tab === item.id ? "active" : undefined}>
            {item.label}
          </Link>
        ))}
      </nav>
      {leaving ? (
        <LeaveCard person={person} chosen={query.left_on ?? ""} />
      ) : tab === "account" ? (
        editing ? (
          <article className="card">
            <SubscriberForm plans={plans} subscriber={person} showArea={showArea} />
          </article>
        ) : (
          <SubscriberSheet person={person} showArea={showArea} />
        )
      ) : null}
      {tab === "invoice" ? (
        <nav className="invoice-switch" aria-label="Invoices">
          <Link href={`/provider/subscriber/${person.id}?tab=invoice&view=open`} className={invoiceView === "open" ? "active" : undefined}>
            Open invoice
          </Link>
          <Link href={`/provider/subscriber/${person.id}?tab=invoice&view=closed`} className={invoiceView === "closed" ? "active" : undefined}>
            Closed invoice
          </Link>
        </nav>
      ) : null}
      {tab === "invoice" || tab === "plans" || tab === "payment" ? (
        <SubscriberBilling
          person={person}
          plans={plans.map((plan) => ({ id: plan.id, name: plan.name, speed_mbps: plan.speed_mbps, price: plan.price }))}
          chargeOptions={chargeOptions.map((item) => ({ id: item.id, name: item.name }))}
          offerOptions={offerOptions.map((item) => ({ id: item.id, name: item.name }))}
          charges={savedCharges}
          discounts={discounts}
          extraPlans={extraPlans}
          payments={payments}
          cancelled={tab === "payment" ? listCancelledPayments(person.id) : []}
          isOwner={session.isOwner}
          partPaid={billing ? partPaid(person.id) : 0}
          line={query.line ?? ""}
          part={tab}
          view={invoiceView}
        />
      ) : null}
      {tab === "plans" || tab === "payment" ? (
        <BillingHistory
          about={tab === "payment" ? "Every payment that was edited or cancelled" : "Every change to this subscriber's plans, charges, discounts and automatic disconnects"}
          changes={allHistory ? history : history.slice(0, HISTORY_SHOWN)}
          more={!allHistory && history.length > HISTORY_SHOWN ? `/provider/subscriber/${person.id}?tab=${tab}&history=all` : ""}
        />
      ) : null}
      {tab === "reminders" ? (
        <div className="stack">
          <article className="card">
            <h2>Send a reminder</h2>
            {person.reminders ? (
              <ReminderForm
                key={person.id}
                customerId={person.id}
                name={person.name}
                mobile={person.mobile}
                isp={session.brandName}
                presets={presets}
                email={allows(session.productPlan, "emailReminders")}
                phone={allows(session.productPlan, "sms")}
                whatsAppSends={whatsAppRemindersReady()}
              />
            ) : (
              <p className="fine">Payment reminders are off for this line. Turn them on from Account, then Edit.</p>
            )}
          </article>
          <article className="card">
            <h2>Reminders sent</h2>
            {reminders.length === 0 ? (
              <p className="fine">Nothing has been sent yet.</p>
            ) : (
              <div className="list">
                {reminders.map((reminder) => (
                  <div className="reminder" key={reminder.id}>
                    <strong>{reminder.title}</strong>
                    <span className="fine">
                      {formatStamp(reminder.created_at)} · {reminder.channel}
                      {reminder.wa_status ? ` · ${reminder.wa_status === "failed" ? "not delivered" : reminder.wa_status}` : ""}
                      {reminder.wa_error ? `. ${reminder.wa_error}` : ""}
                    </span>
                    <p>{reminder.body}</p>
                  </div>
                ))}
              </div>
            )}
          </article>
        </div>
      ) : null}
      {tab === "password" ? (
        <article className="card desk-panel">
          <h2>Password reset</h2>
          <p className="fine">A link goes to {person.email}. The current password stays until they open it.</p>
          <KeepForm action={resetPortalPassword} className="password-row">
            <input type="hidden" name="customer_id" value={person.id} />
            <label className="field">
              <span>Send the reset link by</span>
              <select name="via" defaultValue={person.password_via || "email"}>
                <option value="email">Email</option>
                <option value="whatsapp">WhatsApp</option>
                <option value="sms">Message</option>
              </select>
            </label>
            <SubmitButton className="btn primary" pendingLabel="Sending…">
              Send reset link
            </SubmitButton>
          </KeepForm>
        </article>
      ) : null}
    </>
  );
}
