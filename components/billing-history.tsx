import Link from "next/link";
import { formatStamp } from "@/lib/format";
import type { BillingChange } from "@/lib/billing-history";

const ACTION = { added: "Added", changed: "Changed", removed: "Removed" };

/** `more` is a link to the full list, given when older changes are not shown. */
export function BillingHistory({ changes, more }: { changes: BillingChange[]; more: string }) {
  return (
    <article className="card">
      <h2>Change history</h2>
      <p className="fine">Every change to this subscriber&apos;s plans, charges and discounts, newest first.</p>
      {changes.length === 0 ? (
        <p>No changes recorded yet. Changes made from now on are listed here.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Item</th>
                <th>What changed</th>
                <th>Changed by</th>
              </tr>
            </thead>
            <tbody>
              {changes.map((change) => (
                <tr key={change.id}>
                  <td>{formatStamp(change.created_at)}</td>
                  <td>
                    {change.name}
                    <div className="fine">
                      {change.item} · {ACTION[change.action]}
                    </div>
                  </td>
                  <td>
                    {change.action === "changed"
                      ? change.fields.map((field) => (
                          <div key={field.field}>
                            {field.field}: {field.from} → <strong>{field.to}</strong>
                          </div>
                        ))
                      : change.fields
                          .filter((field) => field.field !== "Plan" && field.field !== "Name" && (field.to || field.from) !== "—")
                          .map((field) => `${field.field}: ${field.to || field.from}`)
                          .join(" · ")}
                  </td>
                  <td>{change.changed_by}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {more ? (
        <p>
          <Link href={more}>Show all changes</Link>
        </p>
      ) : null}
    </article>
  );
}
