import Link from "next/link";
import { emailDueReminders, whatsAppDueReminders } from "@/lib/actions";
import { EmailAllDues, WhatsAppAllDues, WhatsAppRemind } from "@/components/due-reminders";
import { FilterButton, FilterForm, FilterLink } from "@/components/filter-form";
import { SubmitButton } from "@/components/submit-button";
import { Banner } from "@/components/ui";
import { requireRole } from "@/lib/auth";
import { DUES_PAGE_SIZE, DUE_VIEWS, emailableDues, filterDues, inDueView, isDueView, listDues, sentToday, whatsAppableDues, type DueRow } from "@/lib/dues";
import { allows } from "@/lib/entitlements";
import { dueLabel, formatDate, formatInr, formatStamp } from "@/lib/format";
import { lineStatusLabel } from "@/lib/line-status";
import { mailConfigured } from "@/lib/mail";
import { whatsAppRemindersReady } from "@/lib/whatsapp";

export const metadata = { title: "Payments due" };

function Hold({ row }: { row: DueRow }) {
  if (row.hold === "claim") {
    return (
      <>
        Says paid by UPI. <Link href="/provider">Check and confirm</Link>
      </>
    );
  }
  if (row.hold === "import") {
    return (
      <>
        An imported payment needs a check. <Link href="/provider/payments">Check it</Link>
      </>
    );
  }
  if (row.hold === "covered") {
    return (
      <>
        {row.status === "active" ? "Already paid. The bill closes by itself on the due date." : "Already paid."}{" "}
        <Link href={`/provider/subscriber/${row.id}?tab=invoice`}>{row.status === "active" ? "See the bill" : "Close the bill"}</Link>
      </>
    );
  }
  return (
    <>
      Reminders are off. <Link href={`/provider/subscriber/${row.id}?tab=account&edit=1`}>Turn on</Link>
    </>
  );
}

const WHATSAPP_LABEL: Record<string, string> = {
  "": "WhatsApp opened",
  sending: "WhatsApp sending",
  sent: "WhatsApp sent",
  delivered: "WhatsApp delivered",
  read: "WhatsApp read",
};

export default async function PaymentsDuePage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; q?: string; todo?: string; page?: string; error?: string; notice?: string }>;
}) {
  const session = await requireRole("admin");
  const params = await searchParams;
  const view = isDueView(params.view) ? params.view : "all";
  const q = params.q?.trim() ?? "";
  const todo = params.todo === "1";
  const all = listDues(session.providerId, session.brandName);
  const shown = filterDues(all, { view, q, todo });
  const pages = Math.max(1, Math.ceil(shown.length / DUES_PAGE_SIZE));
  const asked = Number(params.page);
  const page = Math.min(pages, Number.isInteger(asked) && asked > 0 ? asked : 1);
  const start = (page - 1) * DUES_PAGE_SIZE;
  const rows = shown.slice(start, start + DUES_PAGE_SIZE);
  const mailReady = mailConfigured() && allows(session.productPlan, "emailReminders");
  const whatsappReady = allows(session.productPlan, "sms");
  const whatsappSends = whatsappReady && whatsAppRemindersReady();
  const toWhatsApp = whatsappSends ? whatsAppableDues(shown).length : 0;
  const toEmail = mailReady ? emailableDues(shown).length : 0;

  function href(next: { view?: string; page?: number }) {
    const query = new URLSearchParams();
    const nextView = next.view ?? view;
    if (nextView !== "all") query.set("view", nextView);
    if (q) query.set("q", q);
    if (todo) query.set("todo", "1");
    if (next.page && next.page > 1) query.set("page", String(next.page));
    const text = query.toString();
    return text ? `/provider/dues?${text}` : "/provider/dues";
  }

  return (
    <>
      <header className="page-head with-action">
        <div>
          <h1>Payments due</h1>
          <p>
            {whatsappSends
              ? "Remind every subscriber from here, by WhatsApp or email. Each person gets at most one of each in a day."
              : "Remind every subscriber from here. WhatsApp opens with the message ready, and it goes from the WhatsApp signed in on this phone or computer once you press Send."}
          </p>
        </div>
        {toEmail > 0 || toWhatsApp > 0 ? (
          <div className="demo-row">
            {toWhatsApp > 0 ? <WhatsAppAllDues count={toWhatsApp} view={view} q={q} todo={todo} /> : null}
            {toEmail > 0 ? <EmailAllDues count={toEmail} view={view} q={q} todo={todo} /> : null}
          </div>
        ) : null}
      </header>
      <Banner error={params.error} notice={params.notice} />
      <section className="stats dues-stats" aria-label="Payments due summary">
        {DUE_VIEWS.map((item) => {
          const group = all.filter((row) => inDueView(row, item.value));
          return (
            <FilterLink key={item.value} className={`stat${view === item.value ? " on" : ""}`} href={href({ view: item.value })}>
              <span>{item.label}</span>
              <b>{formatInr(group.reduce((sum, row) => sum + row.balance, 0))}</b>
              <span>
                {group.length} subscriber{group.length === 1 ? "" : "s"}
              </span>
            </FilterLink>
          );
        })}
      </section>
      <FilterForm className="filters" key={[view, q, todo].join("|")}>
        {view !== "all" ? <input type="hidden" name="view" value={view} /> : null}
        <input name="q" aria-label="Search" placeholder="Name, user ID, mobile, email" defaultValue={q} />
        <select name="todo" aria-label="Reminder" defaultValue={todo ? "1" : ""}>
          <option value="">Everyone</option>
          <option value="1">Not reminded today</option>
        </select>
        <FilterButton>Filter</FilterButton>
        <FilterLink className="btn small" href="/provider/dues">
          Reset
        </FilterLink>
      </FilterForm>
      {!mailReady ? <p className="fine">Email is not connected on this server, so only WhatsApp is shown.</p> : null}
      <article className="card">
        {rows.length === 0 ? (
          <p>{all.length === 0 ? "No payments are overdue or due in the next 7 days." : "Nobody matches this list."}</p>
        ) : (
          <div className="table-wrap dues-table">
            <table>
              <thead>
                <tr>
                  <th>Subscriber</th>
                  <th className="num">Amount due</th>
                  <th>Due date</th>
                  <th>Last reminder</th>
                  <th>Remind</th>
                  <th>Payment</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <Link className="rowlink" href={`/provider/subscriber/${row.id}`}>
                        {row.name}
                      </Link>
                      <div className="fine">
                        {row.mobile || "No mobile"} · {row.planName}
                      </div>
                    </td>
                    <td className="num">
                      {formatInr(row.balance)}
                      {row.dates.length > 1 && !row.left ? <div className="fine">{row.dates.length} unpaid bills</div> : null}
                      {row.partPaid > 0 ? (
                        <div className="fine">
                          {formatInr(Math.min(row.partPaid, row.bill))} of {formatInr(row.bill)} paid
                        </div>
                      ) : null}
                    </td>
                    <td>
                      <span className={`pill ${row.days < 0 ? "bad" : "soon"}`}>{dueLabel(row.dueOn)}</span>
                      <div className="fine">
                        {formatDate(row.dueOn)}
                        {row.promised ? " · Promise to Pay" : ""}
                        {row.left ? ` · Left ${formatDate(row.left)}` : row.status !== "active" ? ` · ${lineStatusLabel(row.status)}` : ""}
                      </div>
                      {row.cutFailed ? <div className="due-failed">Still connected. {row.cutFailed}</div> : null}
                    </td>
                    <td className="fine">
                      {row.whatsappAt ? (
                        <div>
                          {WHATSAPP_LABEL[row.whatsappStatus] ?? "WhatsApp sent"} {formatStamp(row.whatsappAt)}
                        </div>
                      ) : null}
                      {row.whatsappStatus === "failed" ? <div className="due-failed">WhatsApp not delivered. {row.whatsappError}</div> : null}
                      {row.emailAt ? <div>Emailed {formatStamp(row.emailAt)}</div> : null}
                      {!row.whatsappAt && !row.emailAt && row.whatsappStatus !== "failed" ? "None yet" : null}
                    </td>
                    <td>
                      {row.hold ? (
                        <span className="fine">
                          <Hold row={row} />
                        </span>
                      ) : (
                        <div className="due-actions">
                          {!whatsappReady ? null : !row.whatsappLink ? (
                            <span className="fine">No valid mobile</span>
                          ) : !whatsappSends || row.left ? (
                            <WhatsAppRemind id={row.id} href={row.whatsappLink} name={row.name} again={sentToday(row.whatsappAt)} />
                          ) : sentToday(row.whatsappAt) ? (
                            <span className="fine">WhatsApp today</span>
                          ) : (
                            <form action={whatsAppDueReminders}>
                              <input type="hidden" name="customer_id" value={row.id} />
                              <input type="hidden" name="view" value={view} />
                              <input type="hidden" name="q" value={q} />
                              <input type="hidden" name="todo" value={todo ? "1" : ""} />
                              <input type="hidden" name="page" value={page} />
                              <SubmitButton className="btn small primary" pendingLabel="Sending…">
                                WhatsApp
                              </SubmitButton>
                            </form>
                          )}
                          {!mailReady || !row.email ? null : sentToday(row.emailAt) ? (
                            <span className="fine">Emailed today</span>
                          ) : (
                            <form action={emailDueReminders}>
                              <input type="hidden" name="customer_id" value={row.id} />
                              <input type="hidden" name="view" value={view} />
                              <input type="hidden" name="q" value={q} />
                              <input type="hidden" name="todo" value={todo ? "1" : ""} />
                              <input type="hidden" name="page" value={page} />
                              <SubmitButton className="btn small" pendingLabel="Sending…">
                                Email
                              </SubmitButton>
                            </form>
                          )}
                        </div>
                      )}
                    </td>
                    <td>
                      <Link href={`/provider/subscriber/${row.id}?tab=invoice`}>Record payment</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {shown.length > 0 ? (
          <div className="pager">
            {page > 1 ? (
              <FilterLink className="btn" href={href({ page: page - 1 })}>
                Previous page
              </FilterLink>
            ) : null}
            <span className="fine">
              {start + 1}–{start + rows.length} of {shown.length}
            </span>
            {page < pages ? (
              <FilterLink className="btn" href={href({ page: page + 1 })}>
                Next page
              </FilterLink>
            ) : null}
          </div>
        ) : null}
      </article>
    </>
  );
}
