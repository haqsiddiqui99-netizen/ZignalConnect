import { inviteStaff, reissueStaffPassword, removeStaff } from "@/lib/actions";
import { KeepForm } from "@/components/keep-form";
import { SubmitButton } from "@/components/submit-button";
import { Banner } from "@/components/ui";
import { requireRole } from "@/lib/auth";
import { STAFF_OVERAGE_RATE, limitLabel } from "@/lib/entitlements";
import { formatInr } from "@/lib/format";
import { getUsage, listStaff } from "@/lib/queries";

export const metadata = { title: "My team" };

export default async function TeamPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; notice?: string }>;
}) {
  const session = await requireRole("admin");
  const query = await searchParams;
  const usage = getUsage(session.providerId);
  const staff = listStaff(session.providerId);

  return (
    <>
      <header className="page-head">
        <div>
          <h1>My team</h1>
          <p>
            {usage.staff} staff on {usage.catalog.label}. {limitLabel(usage.staffCap)} included
            {usage.staffOverage > 0
              ? `, and ${usage.staffOverage} extra at ₹${STAFF_OVERAGE_RATE} each (${formatInr(usage.staffOverageDue)} per month)`
              : ""}
            . A new staff member gets an email with a link to choose their own password. Nobody, including you, can see it.
          </p>
        </div>
      </header>
      <Banner error={query.error} notice={query.notice} />
      <section className="stack">
        <article className="card">
          <h2>People with a desk login</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Mobile</th>
                  <th>Email</th>
                  {session.isOwner ? <th>Password</th> : null}
                  <th>Role</th>
                  {session.isOwner ? <th></th> : null}
                </tr>
              </thead>
              <tbody>
                {staff.map((person) => (
                  <tr key={person.id}>
                    <td>{person.name}</td>
                    <td>{person.mobile || "—"}</td>
                    <td>{person.email}</td>
                    {session.isOwner ? (
                      <td>
                        {person.is_owner ? (
                          "Set when this desk was opened"
                        ) : (
                          <form action={reissueStaffPassword}>
                            <input type="hidden" name="staff_id" value={person.id} />
                            <SubmitButton className="btn small" pendingLabel="Sending…">
                              Send password link
                            </SubmitButton>
                          </form>
                        )}
                      </td>
                    ) : null}
                    <td>{person.is_owner ? "Owner" : "Staff"}</td>
                    {session.isOwner ? (
                      <td>
                        {person.is_owner ? null : (
                          <details>
                            <summary>Remove</summary>
                            <form action={removeStaff} className="stack">
                              <input type="hidden" name="staff_id" value={person.id} />
                              <p className="fine">{person.name} is signed out at once and cannot sign in again. Their open complaints move to you.</p>
                              <SubmitButton className="btn small" pendingLabel="Removing…">
                                Remove {person.name}
                              </SubmitButton>
                            </form>
                          </details>
                        )}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </article>
        <article className="card">
          <h2>Add staff</h2>
          {session.isOwner ? (
            usage.staffSlots <= 0 ? (
              <p className="fine">
                {usage.catalog.label} includes {limitLabel(usage.staffCap)} staff logins. Another login is ₹{STAFF_OVERAGE_RATE} per month.
              </p>
            ) : null
          ) : null}
          {session.isOwner ? (
            <KeepForm action={inviteStaff} className="stack">
              <label className="field">
                <span>Name</span>
                <input name="name" required />
              </label>
              <label className="field">
                <span>Mobile</span>
                <input name="mobile" inputMode="numeric" required placeholder="10-digit mobile" />
              </label>
              <label className="field">
                <span>Email</span>
                <input name="email" type="email" required />
              </label>
              <SubmitButton pendingLabel="Sending link…">Create staff login and email a link</SubmitButton>
            </KeepForm>
          ) : (
            <p className="fine">Only the owner can add staff.</p>
          )}
        </article>
      </section>
    </>
  );
}
