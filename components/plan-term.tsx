"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { BILL_CYCLES, billCycleAdvance, nextDue, periodsOnBill, renewalAfterEdit, renewalAfterInstallation, type BillClock } from "@/lib/bill-cycle";
import { linePlanLines, periodText, type BillPerson } from "@/lib/charges";
import { formatDate, formatInr, todayISO } from "@/lib/format";
import { planChange } from "@/lib/plan-change";

/** What the form holds, for the preview. A charge has a name in place of a plan. */
function readEntry(form: HTMLFormElement) {
  const data = new FormData(form);
  const text = (name: string) => String(data.get(name) ?? "").trim();
  const picked = form.querySelector<HTMLSelectElement>('[name="plan_id"]')?.selectedOptions[0]?.text ?? "";
  const custom = text("plan_id") === "__custom__";
  return {
    planId: custom ? 0 : Number(text("plan_id")),
    name: custom ? text("plan_custom_name") || "Custom" : text("label") || picked.split(" · ")[0],
    amount: Number(text("amount")),
    taxIncluded: text("tax") === "included",
    taxPercent: Number(text("tax_percent")) || 0,
    fix: text("plan_from") === "fix",
  };
}

export function PlanTerm({
  frequency,
  activated,
  renewal = "",
  billDay,
  bill,
  main,
  name = "Main plan",
  amount,
  children,
}: {
  frequency: string;
  activated: string;
  /** The renewal date now, when editing a plan. */
  renewal?: string;
  /** The real bill day behind that date. */
  billDay?: number;
  /** The account's bill, for an extra plan or a charge. */
  bill?: BillClock;
  /** The plan that is changed: the subscriber for their main plan, or `lineAsPlan` for an extra plan or a charge. */
  main?: BillPerson & { plan_label: string };
  /** What to call it in the preview. */
  name?: string;
  amount: ReactNode;
  children?: ReactNode;
}) {
  const [cycle, setCycle] = useState(frequency || "monthly");
  const [installed, setInstalled] = useState(activated);
  const [entry, setEntry] = useState<ReturnType<typeof readEntry> | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const isMain = Boolean(main);
  useEffect(() => {
    const form = root.current?.closest("form");
    if (!isMain || !form) return;
    const follow = () => setEntry(readEntry(form));
    follow();
    form.addEventListener("input", follow);
    form.addEventListener("change", follow);
    return () => {
      form.removeEventListener("input", follow);
      form.removeEventListener("change", follow);
    };
  }, [isMain]);
  const ready = main && entry && installed && Number.isInteger(entry.amount) && entry.amount > 0;
  const plan = ready ? { ...entry, planId: entry.planId || (main.plan_label ? (main.plan_id ?? 0) : 0), cycle, activated: installed } : null;
  const change = main && plan ? planChange(main, plan, todayISO(), plan.fix, bill) : null;
  const renews = change ? change.renews : installed ? renewalAfterEdit({ activated, cycle: frequency, renews: renewal, day: billDay }, installed, cycle, bill) : "";
  const advance = billCycleAdvance(cycle);
  const kept = renewal !== "" && installed === activated && cycle === frequency;
  const moved = change?.repriced && !plan?.fix && cycle !== frequency && installed === activated;
  const hint = moved
    ? change.renews <= todayISO()
      ? "Bills that have ended stay due on the old price. The new frequency starts after them."
      : "The first renewal of the new frequency after today."
    : kept
    ? "Stays the same unless you change the activation date or frequency."
    : installed && renews !== renewalAfterInstallation(installed, cycle)
      ? "The next renewal after the last bill, counted from the activation date."
      : installed && renews !== nextDue(installed, cycle)
        ? "The latest due date that has come, counted from the activation date."
        : `${advance.charAt(0).toUpperCase()}${advance.slice(1)} after the activation date.`;

  return (
    <>
      <div className="row-2" ref={root}>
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
      {main && plan && change?.repriced ? <OpenBillPreview name={name} main={main} account={bill} plan={plan} change={change} /> : null}
    </>
  );
}

/** The plan or charge on the open bill, as it will be once the form is saved. */
function OpenBillPreview({ name, main, account, plan, change }: { name: string; main: BillPerson; account?: BillClock; plan: { cycle: string; fix: boolean; amount: number }; change: ReturnType<typeof planChange> }) {
  // An extra plan or a charge can have several periods on one bill, or be left for a later one.
  const onBill = (person: BillPerson) => (account ? periodsOnBill(person.renew_date ?? "", person.plan_cycle || person.bill_cycle, account, person.bill_day) : 1);
  const linesOf = (person: BillPerson) => linePlanLines(person, Math.max(1, onBill(person)));
  const lines = linesOf(change.after).filter((line) => line.planAmount > 0);
  const what = account ? "price" : "plan";
  const from = lines[0]?.period.from ?? "";
  const next = BILL_CYCLES.find((item) => item.value === plan.cycle)?.label.toLowerCase();
  return (
    <div className="settle-list">
      <label>
        <input type="radio" name="plan_from" value="today" defaultChecked />
        <span>The {what} changes {change.starts === todayISO() ? "today" : `on ${formatDate(change.starts)}`}. Days before that stay on the old {what}</span>
      </label>
      <label>
        <input type="radio" name="plan_from" value="fix" />
        <span>Fix a wrong entry. The old price was never right</span>
      </label>
      <p className="fine">
        {name} on {onBill(change.after) > 0 ? "the open bill" : "its next bill"}, now {formatInr(linesOf(main).reduce((sum, line) => sum + line.planAmount, 0))}:
      </p>
      {lines.map((line) => (
        <p className="fine" key={line.period.from}>
          {line.planLine}, {periodText(line.period)}: <strong>{formatInr(line.planAmount)}</strong>
        </p>
      ))}
      {from > todayISO() && !plan.fix ? <p className="fine">Days before {formatDate(from)} are paid already, and are not charged again.</p> : null}
      <p className="fine">
        A full {next} bill is then {formatInr(plan.amount)}. Discounts and added tax are not in these amounts.
      </p>
    </div>
  );
}
