import Link from "next/link";
import { KeepForm } from "@/components/keep-form";
import { SubmitButton } from "@/components/submit-button";
import { changeLeft, markSubscriberLeft } from "@/lib/actions";
import { openBill } from "@/lib/balance";
import { openPeriod } from "@/lib/charges";
import { formatDate, formatInr, isDate } from "@/lib/format";
import { asLeft, leavingWindow } from "@/lib/leaving";
import type { Subscriber } from "@/lib/queries";

/** The final bill for a leaving date, before anything is saved. */
export function LeaveCard({ person, chosen }: { person: Subscriber; chosen: string }) {
  const window = leavingWindow(person);
  const leftOn = isDate(chosen) && chosen >= window.earliest && chosen <= window.latest ? chosen : window.usual;
  const bill = openBill(asLeft(person, leftOn));
  const { from } = openPeriod(person);
  return (
    <article className="card">
      <h2>Mark {person.name} as left</h2>
      <p className="fine">
        For somebody who closed their connection. The line is turned off, no more bills are made, and they stop counting toward your plan limit. The fee for
        extra subscribers is for the most you had in a month, so it goes down from next month. Payments, receipts and complaints are kept.
      </p>
      <form method="get" className="demo-row" style={{ marginTop: 16, alignItems: "end" }}>
        <input type="hidden" name="leave" value="1" />
        <label className="field">
          <span>Last day of the connection</span>
          <input name="left_on" type="date" required min={window.earliest} max={window.latest} defaultValue={leftOn} key={leftOn} />
        </label>
        <button className="btn" type="submit">
          Show the final bill
        </button>
      </form>
      <h3 style={{ marginTop: 20 }}>Final bill for {formatDate(leftOn)}</h3>
      {bill.lines.length === 0 ? (
        <p>No days are used on the open bill, so there is nothing to pay.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <tbody>
              {bill.lines.map((line, index) => (
                <tr key={`${line.description}-${index}`}>
                  <td>{line.description}</td>
                  <td className="num">{formatInr(line.amount, 2)}</td>
                </tr>
              ))}
              {bill.partPaid > 0 ? (
                <tr>
                  <td>Received earlier</td>
                  <td className="num">{formatInr(-Math.min(bill.partPaid, bill.due), 2)}</td>
                </tr>
              ) : null}
              <tr>
                <td>
                  <strong>To pay</strong>
                </td>
                <td className="num">
                  <strong>{formatInr(bill.balance, 2)}</strong>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
      {isDate(from) && from > leftOn ? (
        <p className="fine">Bills are already paid up to {formatDate(from)}. Agree with them whether to return the days after they left.</p>
      ) : null}
      {bill.ahead > 0 ? <p className="fine">{formatInr(bill.ahead)} was paid in advance and is not needed. Agree with them how to return it. The app does not send money back.</p> : null}
      <KeepForm action={markSubscriberLeft} className="demo-row" style={{ marginTop: 16, alignItems: "end" }}>
        <input type="hidden" name="customer_id" value={person.id} />
        <input type="hidden" name="left_on" value={leftOn} />
        <input type="hidden" name="due" value={bill.due} />
        <SubmitButton pendingLabel="Saving…">Mark as left on {formatDate(leftOn)}</SubmitButton>
        <Link className="btn" href={`/provider/subscriber/${person.id}`}>
          Cancel
        </Link>
      </KeepForm>
    </article>
  );
}

function Change({ id, change, label }: { id: number; change: string; label: string }) {
  return (
    <form action={changeLeft}>
      <input type="hidden" name="customer_id" value={id} />
      <input type="hidden" name="change" value={change} />
      <SubmitButton className="btn" pendingLabel="Saving…">
        {label}
      </SubmitButton>
    </form>
  );
}

/** Above every tab of somebody who has left. */
export function LeftCard({ person }: { person: Subscriber }) {
  const { balance, ahead } = openBill(person);
  const writtenOff = person.status === "write_off";
  return (
    <article className="card">
      <h2>Left on {formatDate(person.left_on)}</h2>
      <p className="fine">
        {balance > 0
          ? `The final bill has ${formatInr(balance)} to pay${writtenOff ? " and is written off" : ""}.`
          : "Nothing is left to pay."}{" "}
        {ahead > 0 ? `${formatInr(ahead)} was paid in advance and is not needed, so agree with them how to return it. ` : ""}
        They do not count toward your plan limit.{" "}
        {balance > 0 ? "To give them the internet again, record the payment first." : "If they come back, a new bill starts that day on the plans they had."}
      </p>
      <div className="demo-row" style={{ marginTop: 14 }}>
        {balance > 0 ? (
          <Link className="btn" href={`/provider/subscriber/${person.id}?tab=invoice`}>
            See the final bill
          </Link>
        ) : (
          <Change id={person.id} change="back" label="Bring back" />
        )}
        {person.left_paid ? null : <Change id={person.id} change="undo" label="Marked by mistake" />}
        {balance > 0 && !writtenOff ? <Change id={person.id} change="write_off" label="Write off this bill" /> : null}
      </div>
    </article>
  );
}
