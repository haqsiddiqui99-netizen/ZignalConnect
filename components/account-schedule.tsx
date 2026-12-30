"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { billCycleAdvance, billCycleLabel, nextDue, renewalAfterInstallation } from "@/lib/bill-cycle";

export function AccountSchedule({
  cycle,
  installation,
  renewal,
  children,
}: {
  cycle: string;
  installation: string;
  renewal: string;
  children?: ReactNode;
}) {
  const [billCycle, setBillCycle] = useState(cycle);
  const [installed, setInstalled] = useState(installation);
  const [renews, setRenews] = useState(renewal);
  const root = useRef<HTMLDivElement>(null);
  const previous = useRef({ installed: installation, billCycle: cycle });

  useEffect(() => {
    if (previous.current.installed === installed && previous.current.billCycle === billCycle) return;
    previous.current = { installed, billCycle };
    setRenews(renewalAfterInstallation(installed, billCycle));
  }, [installed, billCycle]);

  // A new account is billed by its first internet plan, chosen higher up in the same form.
  useEffect(() => {
    const form = root.current?.closest("form");
    if (!form || !form.querySelector('[name="plan_cycle"]')) return;
    const follow = () =>
      requestAnimationFrame(() => {
        const first = form.querySelector<HTMLSelectElement>('[name="plan_cycle"]');
        if (first) setBillCycle(first.value);
      });
    follow();
    form.addEventListener("change", follow);
    form.addEventListener("click", follow);
    return () => {
      form.removeEventListener("change", follow);
      form.removeEventListener("click", follow);
    };
  }, []);

  return (
    <>
      <div ref={root} className={children ? "account-meta" : "row-2"}>
        {children}
        <label className="field">
          <span>Bill cycle</span>
          <input value={billCycleLabel(billCycle)} disabled />
          <input type="hidden" name="bill_cycle" value={billCycle} />
          <small className="fine">{children ? "Follows the first internet plan's frequency." : "Follows the main plan. To change it, use Change Plan under Active plans."}</small>
        </label>
      </div>
      {children ? (
        <p className="fine">
          Goods and Services Tax (GST) at a standard rate of 18% is charged on all internet, mobile data, and broadband
          telecom services in India. A plan or charge with its own added tax is not taxed again by Tax on invoice.
        </p>
      ) : null}
      <div className="row-2">
        <label className="field">
          <span>
            Installation date <i className="req" aria-hidden="true">*</i>
          </span>
          <input type="date" name="installation_date" required value={installed} onChange={(event) => setInstalled(event.target.value)} />
        </label>
        <label className="field">
          <span>Renewal date</span>
          <input type="date" value={renews} disabled />
          <input type="hidden" name="renew_date" value={renews} />
          <small className="fine">
            {installed && renews !== nextDue(installed, billCycle)
              ? "The latest due date that has come, counted from the installation date."
              : `${billCycleAdvance(billCycle).replace(/^./, (letter) => letter.toUpperCase())} after the installation date.`}
          </small>
        </label>
      </div>
    </>
  );
}
