import Link from "next/link";
import { notFound } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { formatDate, formatStamp } from "@/lib/format";
import { audienceOptions, audienceSummary, getOffer, listOfferRecipients, parseAudience } from "@/lib/queries";
import { Banner } from "@/components/ui";

export const metadata = { title: "Offer" };

const EMAIL_LABELS: Record<string, string> = { sent: "Emailed", failed: "Email failed", skipped: "Portal only", pending: "Not sent" };

export default async function OfferDetail({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; notice?: string }>;
}) {
  const session = await requireRole("admin");
  const { id } = await params;
  const query = await searchParams;
  const offer = getOffer(Number(id), session.providerId);
  if (!offer) notFound();
  const recipients = listOfferRecipients(offer.id, session.providerId);
  const leads = recipients.filter((person) => person.interested_at);
  const planNames = new Map(audienceOptions(session.providerId).plans.map((plan) => [plan.id, plan.name]));

  return (
    <>
      <header className="page-head">
        <div>
          <h1>{offer.title}</h1>
          <p>
            Sent {formatStamp(offer.created_at)}
            {offer.created_by ? ` by ${offer.created_by}` : ""}
            {offer.valid_until ? ` · valid until ${formatDate(offer.valid_until)}` : ""}
          </p>
        </div>
        <Link className="btn" href="/provider/offers">
          All offers
        </Link>
      </header>
      <Banner error={query.error} notice={query.notice} />

      <section className="stats" aria-label="Offer summary">
        <article className="stat">
          <span>Reached</span>
          <b>{offer.recipients}</b>
        </article>
        <article className="stat">
          <span>Emailed</span>
          <b>{offer.channels.includes("email") ? offer.sent : "—"}</b>
        </article>
        <article className="stat">
          <span>Email failed</span>
          <b>{offer.failed}</b>
        </article>
        <article className="stat">
          <span>Interested</span>
          <b>{offer.interested}</b>
        </article>
      </section>

      <article className="card">
        <div className="offer-card">
          <p>{offer.body}</p>
          {offer.plan_name ? <p className="fine">Plan: {offer.plan_name}</p> : null}
          {offer.discount_name ? <p className="fine">Discount: {offer.discount_name}</p> : null}
          <p className="fine">Audience: {audienceSummary(parseAudience(offer.audience), planNames)}</p>
        </div>
      </article>

      <article className="card">
        <h2>Interested subscribers</h2>
        {leads.length === 0 ? (
          <p className="fine">No one has tapped &quot;I&apos;m interested&quot; yet.</p>
        ) : (
          <>
            <p className="fine">Open a subscriber to change their plan or add the discount.</p>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Subscriber</th>
                    <th>Email</th>
                    <th>Area</th>
                    <th>Current plan</th>
                    <th>Interested on</th>
                  </tr>
                </thead>
                <tbody>
                  {leads.map((person) => (
                    <tr key={person.customer_id}>
                      <td>
                        <Link href={`/provider/subscriber/${person.customer_id}?tab=plans`}>{person.name}</Link>
                      </td>
                      <td>{person.email}</td>
                      <td>{person.area || "—"}</td>
                      <td>{person.plan_name}</td>
                      <td>{formatStamp(person.interested_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </article>

      <article className="card">
        <h2>Everyone who got it</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Subscriber</th>
                <th>Email</th>
                <th>Area</th>
                <th>Plan</th>
                <th>Delivery</th>
              </tr>
            </thead>
            <tbody>
              {recipients.map((person) => (
                <tr key={person.customer_id}>
                  <td>
                    <Link href={`/provider/subscriber/${person.customer_id}`}>{person.name}</Link>
                  </td>
                  <td>{person.email}</td>
                  <td>{person.area || "—"}</td>
                  <td>{person.plan_name}</td>
                  <td>{EMAIL_LABELS[person.email_status] ?? person.email_status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </article>
    </>
  );
}
