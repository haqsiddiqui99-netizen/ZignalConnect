"use client";

import { emailDueReminders, noteWhatsAppReminder, whatsAppDueReminders } from "@/lib/actions";
import { SubmitButton } from "@/components/submit-button";

/** A plain link, so the browser opens WhatsApp itself and no pop-up blocker gets in the way. */
export function WhatsAppRemind({ id, href, name, again }: { id: number; href: string; name: string; again: boolean }) {
  return (
    <a
      className={again ? "btn small" : "btn small primary"}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Remind ${name} on WhatsApp`}
      // Leaving for WhatsApp can cut this request off. The message still opens, so a missed note is not an error.
      onClick={() => void noteWhatsAppReminder(id).catch(() => {})}
    >
      {again ? "Open again" : "WhatsApp"}
    </a>
  );
}

export function EmailAllDues({ count, view, q, todo }: { count: number; view: string; q: string; todo: boolean }) {
  return (
    <form
      action={emailDueReminders}
      onSubmit={(event) => {
        if (!window.confirm(`Email a payment reminder to ${count} subscriber${count === 1 ? "" : "s"} now?`)) event.preventDefault();
      }}
    >
      <input type="hidden" name="view" value={view} />
      <input type="hidden" name="q" value={q} />
      <input type="hidden" name="todo" value={todo ? "1" : ""} />
      <SubmitButton pendingLabel="Sending…">Email all {count}</SubmitButton>
    </form>
  );
}

/** Shown when the app can send WhatsApp itself. */
export function WhatsAppAllDues({ count, view, q, todo }: { count: number; view: string; q: string; todo: boolean }) {
  return (
    <form
      action={whatsAppDueReminders}
      onSubmit={(event) => {
        if (!window.confirm(`Send a WhatsApp payment reminder to ${count} subscriber${count === 1 ? "" : "s"} now? Meta charges for each message.`)) event.preventDefault();
      }}
    >
      <input type="hidden" name="view" value={view} />
      <input type="hidden" name="q" value={q} />
      <input type="hidden" name="todo" value={todo ? "1" : ""} />
      <SubmitButton pendingLabel="Sending…">WhatsApp all {count}</SubmitButton>
    </form>
  );
}
