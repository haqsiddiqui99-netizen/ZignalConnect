"use client";

import { type ReactNode, useState } from "react";
import { BILL_CYCLES, billCycleAdvance, nextDue, renewalAfterEdit, renewalAfterInstallation, type BillClock } from "@/lib/bill-cycle";

export function PlanTerm({
  frequency,
  activated,
  renewal = "",
  billDay,
  bill,
  amount,
  children,
}: {
  frequency: string;
  activated: string;
  /** The renewal date now, when editing a plan. */
  renewal?: string;
  /** The real bill day behind that date. */
  billDay?: number;
  /** The account's bill, for an extra plan. */
  bill?: BillClock;
  amount: ReactNode;
  children?: ReactNode;
}) {
  const [cycle, setCycle] = useState(frequency || "monthly");
  const [installed, setInstalled] = useState(activated);
  const renews = installed ? renewalAfterEdit({ activated, cycle: frequency, renews: renewal, day: billDay }, installed, cycle, bill) : "";
  const advance = billCycleAdvance(cycle);
  const kept = renewal !== "" && installed === activated && cycle === frequency;
  const hint = kept
    ? "Stays the same unless you change the activation date or frequency."
    : installed && renews !== renewalAfterInstallation(installed, cycle)
      ? "The next renewal after the last bill, counted from the activation date."
      : installed && renews !== nextDue(installed, cycle)
        ? "The latest due date that has come, counted from the activation date."
        : `${advance.charAt(0).toUpperCase()}${advance.slice(1)} after the activation date.`;

  return (
    <>
      <div className="row-2">
        <label className="field">
          <span>Frequency</span>
          <select name="frequency" value={cycle} onChange={(event) => setCycle(event.target.value)}>
            {BILL_CYCLES.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        {amount}
      </div>
      {children}
      <div className="row-2">
        <label className="field">
          <span>Activation date</span>
          <input name="activated_on" type="date" required value={installed} onChange={(event) => setInstalled(event.target.value)} />
        </label>
        <label className="field">
          <span>Renewal date</span>
          <input type="date" value={renews} disabled />
          <input type="hidden" name="renews_on" value={renews} />
          <small className="fine">{hint}</small>
        </label>
      </div>
    </>
  );
}
