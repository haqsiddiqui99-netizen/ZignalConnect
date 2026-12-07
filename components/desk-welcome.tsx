"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";

type DeskWelcomeProps = {
  providerId: number;
  ownerName: string;
  ispName: string;
  email: string;
  plan: string;
  trialEnds: string;
  fee: string;
  planCount: number;
  trialDays: number;
};

function storageKey(providerId: number) {
  return `zignal:desk-welcome:${providerId}`;
}

export function DeskWelcome({
  providerId,
  ownerName,
  ispName,
  email,
  plan,
  trialEnds,
  fee,
  planCount,
  trialDays,
}: DeskWelcomeProps) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    const params = new URLSearchParams(window.location.search);
    const force = params.get("welcome") === "1";
    const seen = window.localStorage.getItem(storageKey(providerId));
    if (!force && (seen || planCount > 0)) return;
    if (!node.open) node.showModal();
    if (force) {
      params.delete("welcome");
      const next = `${window.location.pathname}${params.toString() ? `?${params}` : ""}${window.location.hash}`;
      window.history.replaceState({}, "", next);
    }
  }, [planCount, providerId]);

  function dismiss() {
    window.localStorage.setItem(storageKey(providerId), "1");
    dialog.current?.close();
  }

  return (
    <dialog
      ref={dialog}
      className="welcome-dialog"
      onClose={() => window.localStorage.setItem(storageKey(providerId), "1")}
      onClick={(event) => {
        if (event.target === dialog.current) dismiss();
      }}
    >
      <div className="welcome-sheet">
        <header className="welcome-head">
          <p className="eyebrow">Your desk is open</p>
          <h2>Welcome to Zignal Connect, {ownerName}</h2>
        </header>
        <p>
          Your desk for <strong>{ispName}</strong> is open. The first {trialDays} days are a free trial — no card is charged
          during the trial.
        </p>
        <dl className="welcome-facts">
          <div>
            <dt>Plan</dt>
            <dd>{plan}</dd>
          </div>
          <div>
            <dt>Trial until</dt>
            <dd>{trialEnds}</dd>
          </div>
          <div>
            <dt>First desk fee</dt>
            <dd>{fee}</dd>
          </div>
          <div>
            <dt>Sign-in email</dt>
            <dd>{email}</dd>
          </div>
        </dl>
        <p className="fine">
          That fee is booked for the end of the trial. Use the password you chose when you opened the desk. The same details
          were sent by email.
        </p>
        <p className="welcome-step">
          Next: add or import your internet plans before you import subscribers. Plans are what the subscriber sheet matches
          against.
        </p>
        <div className="welcome-actions">
          <Link className="btn primary" href="/provider/plans" onClick={dismiss}>
            Import plans
          </Link>
          <Link className="btn" href="/provider/plans?tab=plan" onClick={dismiss}>
            Add a plan
          </Link>
          <button type="button" className="btn" onClick={dismiss}>
            Continue to desk
          </button>
        </div>
      </div>
    </dialog>
  );
}
