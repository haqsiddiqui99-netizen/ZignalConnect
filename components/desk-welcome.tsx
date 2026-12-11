"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { BrandMark } from "@/components/brand-mark";

type WelcomeStats = {
  subscribers: number;
  active: number;
  suspended: number;
  disconnected: number;
  due: number;
  overdue: number;
  booked: string;
  collected: string;
  upiWaiting: number;
  complaints: number;
  plans: number;
  capacity: string;
};

type DeskWelcomeProps = {
  name: string;
  isOwner: boolean;
  ispName: string;
  email: string;
  plan: string;
  fee: string;
  trialActive: boolean;
  trialDaysLeft: number;
  trialEnds: string;
  stats: WelcomeStats;
};

const ICONS = {
  people: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 19c0-3 2.7-5 6-5s6 2 6 5M16 5.5a3 3 0 0 1 0 5.5M18 14c2 .6 3 2.3 3 5",
  live: "M5 12.5a10 10 0 0 1 14 0M8 15.5a5.5 5.5 0 0 1 8 0M12 19h.01",
  clock: "M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z",
  alert: "M12 8v5M12 16.5h.01M10.3 3.9 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0z",
  rupee: "M7 5h10M7 9h10M7 5c5 0 6 8 0 8l7 6",
  wallet: "M4 7h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a1 1 0 0 1-1-1V7zM4 7l11-3v3M16 13h.01",
  upi: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM18 14h2M14 18h2v2",
  chat: "M4 5h16v11H8l-4 4V5z",
};

function Icon({ path }: { path: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function greeting() {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

export function DeskWelcome({
  name,
  isOwner,
  ispName,
  email,
  plan,
  fee,
  trialActive,
  trialDaysLeft,
  trialEnds,
  stats,
}: DeskWelcomeProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [hello, setHello] = useState("Welcome back");
  const firstName = name.trim().split(/\s+/)[0] || name;
  const fresh = stats.subscribers === 0;
  const needsPlans = stats.plans === 0;

  useEffect(() => {
    setHello(greeting());
    const node = dialog.current;
    if (node && !node.open) node.showModal();
    const params = new URLSearchParams(window.location.search);
    if (params.has("welcome")) {
      params.delete("welcome");
      const next = `${window.location.pathname}${params.toString() ? `?${params}` : ""}${window.location.hash}`;
      window.history.replaceState({}, "", next);
    }
  }, []);

  function close() {
    dialog.current?.close();
  }

  function onBackdropClick(event: React.MouseEvent<HTMLDialogElement>) {
    const node = dialog.current;
    if (!node) return;
    const box = node.getBoundingClientRect();
    const outside =
      event.clientX < box.left ||
      event.clientX > box.right ||
      event.clientY < box.top ||
      event.clientY > box.bottom;
    if (outside || event.target === node) close();
  }

  const tiles: { icon: string; label: string; value: string | number; tone?: "good" | "warn" | "bad"; href: string; hint?: string }[] = [
    { icon: ICONS.people, label: "Subscribers", value: stats.subscribers, href: "/provider/subscriber", hint: stats.capacity },
    {
      icon: ICONS.live,
      label: "Active lines",
      value: stats.active,
      tone: "good",
      href: "/provider/subscriber?status=active",
      hint: stats.suspended || stats.disconnected ? `${stats.suspended} suspended · ${stats.disconnected} off` : undefined,
    },
    { icon: ICONS.clock, label: "Due in 7 days", value: stats.due, tone: stats.due ? "warn" : undefined, href: "/provider/subscriber?billing=due" },
    { icon: ICONS.alert, label: "Overdue", value: stats.overdue, tone: stats.overdue ? "bad" : undefined, href: "/provider/subscriber?billing=overdue" },
    ...(isOwner
      ? [
          { icon: ICONS.rupee, label: "Booked monthly", value: stats.booked, href: "/provider/revenue" },
          { icon: ICONS.wallet, label: "Collected this month", value: stats.collected, tone: "good" as const, href: "/provider/revenue" },
        ]
      : []),
    { icon: ICONS.upi, label: "UPI to confirm", value: stats.upiWaiting, tone: stats.upiWaiting ? "warn" : undefined, href: "/provider" },
    { icon: ICONS.chat, label: "Open complaints", value: stats.complaints, tone: stats.complaints ? "warn" : undefined, href: "/provider/complaints" },
  ];

  const attention = [
    stats.overdue ? `${stats.overdue} overdue ${stats.overdue === 1 ? "bill" : "bills"}` : "",
    stats.upiWaiting ? `${stats.upiWaiting} UPI ${stats.upiWaiting === 1 ? "payment" : "payments"} to confirm` : "",
    stats.complaints ? `${stats.complaints} open ${stats.complaints === 1 ? "complaint" : "complaints"}` : "",
  ].filter(Boolean);

  return (
    <dialog
      ref={dialog}
      className="welcome-dialog"
      aria-labelledby="desk-welcome-title"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={onBackdropClick}
    >
      <header className="welcome-hero">
        <button type="button" className="welcome-close" aria-label="Close" onClick={(event) => {
          event.stopPropagation();
          close();
        }}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </button>
        <div className="welcome-brand">
          <BrandMark />
          <span>Zignal Connect</span>
        </div>
        <p className="welcome-kicker">{fresh ? "Your desk is open" : "Today on your desk"}</p>
        <h2 id="desk-welcome-title">
          {fresh ? "Welcome to Zignal Connect" : hello}, {firstName}
        </h2>
        <p className="welcome-lede">
          {fresh ? (
            <>
              <strong>{ispName}</strong> is ready. Import your plans first, then bring in subscribers.
            </>
          ) : (
            <>
              <strong>{ispName}</strong> · {plan}
            </>
          )}
        </p>
        <div className="welcome-badges">
          {trialActive ? (
            <div className="welcome-badge">
              <b>
                {trialDaysLeft} {trialDaysLeft === 1 ? "day" : "days"} free
              </b>
              <span>Trial until {trialEnds}. No card is charged.</span>
            </div>
          ) : null}
          {!fresh && attention.length > 0 ? (
            <div className="welcome-badge alert">
              <b>Needs attention</b>
              <span>{attention.join(" · ")}</span>
            </div>
          ) : null}
          {!fresh && attention.length === 0 ? (
            <div className="welcome-badge calm">
              <b>All clear</b>
              <span>Nothing overdue or waiting on you.</span>
            </div>
          ) : null}
        </div>
      </header>

      <div className="welcome-body">
        {fresh ? (
          <section className="welcome-steps" aria-label="Getting started">
            <h3>Get started in two steps</h3>
            <ol>
              <li className={needsPlans ? "current" : "done"}>
                <b>Import your internet plans</b>
                <span>The subscriber sheet matches plan names from your catalogue, so plans come first.</span>
              </li>
              <li className={needsPlans ? undefined : "current"}>
                <b>Import your subscribers</b>
                <span>Upload the template once plans are in, and renewals and reminders start on their own.</span>
              </li>
            </ol>
          </section>
        ) : (
          <section aria-label="Subscriber summary">
            <h3 className="welcome-section">Subscriber summary</h3>
            <ul className="welcome-stats">
              {tiles.map((tile) => (
                <li key={tile.label}>
                  <Link href={tile.href} className={tile.tone ? `welcome-stat ${tile.tone}` : "welcome-stat"} onClick={close}>
                    <span className="welcome-icon">
                      <Icon path={tile.icon} />
                    </span>
                    <span className="welcome-label">{tile.label}</span>
                    <strong>{tile.value}</strong>
                    {tile.hint ? <span className="welcome-note">{tile.hint}</span> : null}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        {isOwner ? (
          <dl className="welcome-account">
            <div>
              <dt>Desk plan</dt>
              <dd>{plan}</dd>
            </div>
            <div>
              <dt>{trialActive ? "Fee after trial" : "Desk fee"}</dt>
              <dd>{fee}</dd>
            </div>
            <div>
              <dt>Signed in as</dt>
              <dd>{email}</dd>
            </div>
          </dl>
        ) : null}

        <div className="welcome-actions">
          {fresh ? (
            <>
              {needsPlans ? (
                <Link className="btn primary" href="/provider/plans" onClick={close}>
                  Import plans
                </Link>
              ) : null}
              <Link className={needsPlans ? "btn" : "btn primary"} href="/provider/import" onClick={close}>
                Import subscribers
              </Link>
            </>
          ) : (
            <Link className="btn primary" href="/provider/subscriber" onClick={close}>
              View subscribers
            </Link>
          )}
        </div>
      </div>
    </dialog>
  );
}
