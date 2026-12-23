import Link from "next/link";
import { sendOffer } from "@/lib/actions";
import { requireRole } from "@/lib/auth";
import { allows } from "@/lib/entitlements";
import { formatStamp, todayISO } from "@/lib/format";
import { LINE_STATUSES, lineStatusLabel } from "@/lib/line-status";
import { mailConfigured } from "@/lib/mail";
import {
  ACCOUNT_CATEGORIES,
  audienceOptions,
  audienceSummary,
  listDiscountCatalogue,
  listOffers,
  offerAudience,
  offersSentToday,
  parseAudience,
  readAudience,
} from "@/lib/queries";
import { KeepForm } from "@/components/keep-form";
import { SubmitButton } from "@/components/submit-button";
import { Banner } from "@/components/ui";

export const metadata = { title: "Offers" };

type Query = Record<string, string | string[] | undefined>;

function listOf(query: Query, key: string) {
  const value = query[key];
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function Chips({ name, options, chosen }: { name: string; options: { value: string; label: string }[]; chosen: string[] }) {
  return (
    <div className="offer-chips">
      {options.map((option) => (
        <label key={option.value} className="offer-chip">
          <input type="checkbox" name={name} value={option.value} defaultChecked={chosen.includes(option.value)} />
          {option.label}
        </label>
      ))}
    </div>
  );
}

export default async function OffersPage({ searchParams }: { searchParams: Promise<Query> }) {
  const session = await requireRole("admin");
  const query = await searchParams;
  const first = (key: string) => listOf(query, key)[0] ?? "";
  const options = audienceOptions(session.providerId);
  const discounts = listDiscountCatalogue(session.providerId);
  const offers = listOffers(session.providerId);
  const planNames = new Map(options.plans.map((plan) => [plan.id, plan.name]));
  const sentToday = offersSentToday(session.providerId);
  const emailReady = mailConfigured();
  const previewing = first("preview") === "1";
  const audience = readAudience((key) => listOf(query, key));
  const preview = previewing ? offerAudience(session.providerId, audience) : [];
  const reachable = preview.filter((person) => !person.offers_opt_out);
  const choosing = first("audience") === "choose";
  const byEmail = previewing ? first("by_email") === "1" : emailReady;

  if (!allows(session.productPlan, "offers")) {
    return (
      <>
        <header className="page-head">
          <div>
            <h1>Offers</h1>
          </div>
        </header>
        <article className="card">
          <p>Promotional offers are not on this desk plan.</p>
        </article>
      </>
    );
  }

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Offers</h1>
          <p>Send a new plan, upgrade, or special price to every subscriber, or only to an area, city, plan, or category.</p>
        </div>
      </header>
      <Banner error={first("error")} notice={first("notice")} />

      <article className="card">
        <h2>New offer</h2>
        <KeepForm action={sendOffer} className="stack">
          <div className="row-2">
            <label className="field">
              <span>
                Title<i className="req">*</i>
              </span>
              <input name="title" maxLength={80} required defaultValue={first("title")} placeholder="Upgrade to 200 Mbps at ₹799" />
            </label>
            <label className="field">
              <span>Valid until</span>
              <input type="date" name="valid_until" min={todayISO()} defaultValue={first("valid_until")} />
            </label>
          </div>
          <label className="field">
            <span>
              Message<i className="req">*</i>
            </span>
            <textarea
              name="body"
              maxLength={600}
              required
              defaultValue={first("body")}
              placeholder="Double your speed for just ₹200 more a month. Free router upgrade for the first 50 subscribers who switch."
            />
          </label>
          <div className="row-2">
            <label className="field">
              <span>Plan in this offer</span>
              <select name="plan_id" defaultValue={first("plan_id")}>
                <option value="">None</option>
                {options.plans.map((plan) => (
                  <option key={plan.id} value={plan.id}>
                    {plan.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Discount in this offer</span>
              <select name="discount_id" defaultValue={first("discount_id")}>
                <option value="">None</option>
                {discounts.map((discount) => (
                  <option key={discount.id} value={discount.id}>
                    {discount.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="offer-group">
            <span>Who gets it</span>
            <div className="offer-chips">
              <label className="offer-chip">
                <input type="radio" name="audience" value="all" defaultChecked={!choosing} />
                All subscribers
              </label>
              <label className="offer-chip">
                <input type="radio" name="audience" value="choose" defaultChecked={choosing} />
                Choose subscribers
              </label>
            </div>
            <p className="fine">
              With &quot;Choose subscribers&quot;, tick one or more values in each group. A subscriber must match every group you use. Groups left blank are
              ignored.
            </p>
          </div>
          <div className="offer-filters">
            <div className="offer-group">
              <span>Area</span>
              {options.areas.length ? (
                <Chips name="area" options={options.areas.map((value) => ({ value, label: value }))} chosen={audience.areas} />
              ) : (
                <p className="fine">No areas on file yet.</p>
              )}
            </div>
            <div className="offer-group">
              <span>City</span>
              {options.cities.length ? (
                <Chips name="city" options={options.cities.map((value) => ({ value, label: value }))} chosen={audience.cities} />
              ) : (
                <p className="fine">No cities on file yet.</p>
              )}
            </div>
            <div className="offer-group">
              <span>PIN code</span>
              {options.pincodes.length ? (
                <Chips name="pincode" options={options.pincodes.map((value) => ({ value, label: value }))} chosen={audience.pincodes} />
              ) : (
                <p className="fine">No PIN codes on file yet.</p>
              )}
            </div>
            <div className="offer-group">
              <span>Account category</span>
              <Chips name="category" options={ACCOUNT_CATEGORIES.map((value) => ({ value, label: value }))} chosen={audience.categories} />
            </div>
            <div className="offer-group">
              <span>Current plan</span>
              {options.plans.length ? (
                <Chips
                  name="plan"
                  options={options.plans.map((plan) => ({ value: String(plan.id), label: plan.name }))}
                  chosen={audience.planIds.map(String)}
                />
              ) : (
                <p className="fine">No plans in the catalogue yet.</p>
              )}
            </div>
            <div className="offer-group">
              <span>Line status</span>
              <Chips name="status" options={LINE_STATUSES.map((item) => ({ value: item.value, label: item.label }))} chosen={audience.statuses} />
              <div className="offer-chips">
                <label className="offer-chip">
                  <input type="checkbox" name="overdue" value="1" defaultChecked={audience.overdue} />
                  Overdue only
                </label>
              </div>
            </div>
          </div>

          <div className="offer-group">
            <span>Send by</span>
            <div className="offer-chips">
              <label className="offer-chip">
                <input type="checkbox" checked disabled readOnly />
                Subscriber portal
              </label>
              <label className="offer-chip">
                <input type="checkbox" name="by_email" value="1" defaultChecked={byEmail && emailReady} disabled={!emailReady} />
                Email
              </label>
              <label className="offer-chip">
                <input type="checkbox" disabled />
                WhatsApp
              </label>
              <label className="offer-chip">
                <input type="checkbox" disabled />
                SMS
              </label>
            </div>
            <p className="fine">
              {emailReady ? "" : "Email is not connected yet, so offers go to the portal only. "}
              WhatsApp and SMS are not connected yet. Subscribers who turned offers off are always skipped.
            </p>
          </div>

          {previewing ? (
            <div className="offer-reach">
              <strong>
                {reachable.length} subscriber{reachable.length === 1 ? "" : "s"} will get this offer
              </strong>
              <div className="fine">
                {audienceSummary(audience, planNames)} · {preview.length} matched
                {preview.length > reachable.length ? ` · ${preview.length - reachable.length} turned offers off` : ""}
              </div>
              {reachable.length > 0 ? (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Subscriber</th>
                        <th>Area</th>
                        <th>City</th>
                        <th>Plan</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {reachable.slice(0, 20).map((person) => (
                        <tr key={person.id}>
                          <td>
                            <Link href={`/provider/subscriber/${person.id}`}>{person.name}</Link>
                          </td>
                          <td>{person.area || "—"}</td>
                          <td>{person.city || "—"}</td>
                          <td>{person.plan_name}</td>
                          <td>{lineStatusLabel(person.status)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
              {reachable.length > 20 ? <p className="fine">Showing the first 20 of {reachable.length}.</p> : null}
            </div>
          ) : null}

          <div className="demo-row">
            <button className="btn" type="submit" formAction="/provider/offers" formMethod="get" formNoValidate name="preview" value="1">
              Preview audience
            </button>
            <SubmitButton pendingLabel="Sending…">Send offer</SubmitButton>
          </div>
          <p className="fine">{sentToday} of 3 offers sent today.</p>
        </KeepForm>
      </article>

      <article className="card">
        <h2>Sent offers</h2>
        {offers.length === 0 ? (
          <p className="fine">No offers sent yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Sent</th>
                  <th>Offer</th>
                  <th>Audience</th>
                  <th className="num">Reached</th>
                  <th className="num">Emailed</th>
                  <th className="num">Interested</th>
                </tr>
              </thead>
              <tbody>
                {offers.map((offer) => (
                  <tr key={offer.id}>
                    <td>{formatStamp(offer.created_at)}</td>
                    <td>
                      <Link href={`/provider/offers/${offer.id}`}>{offer.title}</Link>
                    </td>
                    <td>{audienceSummary(parseAudience(offer.audience), planNames)}</td>
                    <td className="num">{offer.recipients}</td>
                    <td className="num">
                      {offer.channels.includes("email") ? offer.sent : "—"}
                      {offer.failed ? ` (${offer.failed} failed)` : ""}
                    </td>
                    <td className="num">{offer.interested}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </article>
    </>
  );
}
