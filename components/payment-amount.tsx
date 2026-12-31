"use client";

import { useState, type ReactNode } from "react";
import { formatInr } from "@/lib/format";

/** The amount of a recorded payment. When it is corrected to less than the bill needed, it asks what happens to the rest. */
export function PaymentAmount({
  amount,
  needed,
  later,
  reopens,
  bill,
  children,
}: {
  amount: number;
  /** What this payment had to bring in for its bill. Null while the bill is open, because nothing is lost then. */
  needed: number | null;
  /** Money recorded after this payment, which counts toward the bill once it is open again. */
  later: number;
  /** Whether the bill can open again. Otherwise the rest goes on the open bill. */
  reopens: boolean;
  /** The due date of that bill, in words. */
  bill: string;
  children: ReactNode;
}) {
  const [typed, setTyped] = useState(String(amount));
  const next = Number(typed);
  const short = needed !== null && Number.isInteger(next) && next > 0 && next !== amount ? Math.max(0, needed - next) : 0;
  const left = Math.max(0, short - later);
  return (
    <>
      <div className="row-2">
        <label className="field">
          <span>Amount (₹)</span>
          <input name="amount" type="number" min={1} step={1} required value={typed} onChange={(event) => setTyped(event.target.value)} />
        </label>
        {children}
      </div>
      {short > 0 ? (
        <div className="settle-list">
          <p className="fine">
            This bill needed {formatInr(needed ?? 0)}. What about the other {formatInr(short)}?
          </p>
          <label>
            <input type="radio" name="rest" value="due" defaultChecked />
            <span>
              It is still to be paid.{" "}
              {reopens
                ? `The bill due ${bill} opens again, with ${formatInr(left)} left to pay. The line stays as it is.`
                : `It goes on the open bill as a one-time charge.`}
            </span>
          </label>
          <label>
            <input type="radio" name="rest" value="waived" />
            <span>It is waived. The bill stays closed, and the receipt shows what was taken off</span>
          </label>
        </div>
      ) : null}
    </>
  );
}
