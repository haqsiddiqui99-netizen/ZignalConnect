"use client";

import { unstable_rethrow } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type ComponentProps, type FormEvent } from "react";
import { keepEntries, type FormAction } from "@/lib/actions";
import type { FormProblem } from "@/lib/form-problem";
import { Banner } from "@/components/ui";

/** The name of a button that sends the form to one of `actions` instead of `action`. Its value picks which. */
export const ALSO = "_also";

/**
 * A form that keeps everything typed when its save fails. The error is shown at the top of the form.
 * An error that belongs on another page still goes there, and a good save works as with a plain form.
 */
export function KeepForm({
  action,
  actions,
  children,
  ...props
}: Omit<ComponentProps<"form">, "action" | "onSubmit"> & { action: FormAction; actions?: Record<string, FormAction> }) {
  const [problem, setProblem] = useState<FormProblem | null>(null);
  const [busy, startTransition] = useTransition();
  const top = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!problem) return;
    const field = problem.field ? top.current?.closest("form")?.elements.namedItem(problem.field) : null;
    if (field instanceof HTMLElement) field.focus({ preventScroll: true });
    top.current?.scrollIntoView({ block: "center" });
  }, [problem]);

  async function send(formData: FormData) {
    const chosen = actions?.[String(formData.get(ALSO) ?? "")] ?? action;
    try {
      setProblem(await keepEntries(chosen, window.location.pathname, formData));
    } catch (error) {
      // A redirect after a good save arrives here too, and has to carry on.
      unstable_rethrow(error);
      setProblem({ error: "The form could not be sent. Nothing you typed is lost. Check the connection and try again." });
    }
  }

  // React clears a form once its action finishes, even when the save failed. Sending it from here leaves the fields alone.
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    const button = (event.nativeEvent as SubmitEvent).submitter;
    // A button with its own address, such as a preview, is not a save.
    if (button?.hasAttribute("formaction")) return;
    event.preventDefault();
    if (busy) return;
    const formData = new FormData(event.currentTarget);
    if (button instanceof HTMLButtonElement && button.name) formData.append(button.name, button.value);
    startTransition(() => send(formData));
  }

  // Not a submit button: pressing Enter in a field would press the first one, and answer the question unseen.
  function saveAnyway(form: HTMLFormElement | null) {
    if (busy || !problem?.confirm || !form?.reportValidity()) return;
    const formData = new FormData(form);
    formData.append(problem.confirm.name, problem.confirm.value);
    startTransition(() => send(formData));
  }

  return (
    <form {...props} action={send} onSubmit={onSubmit}>
      <div ref={top} role="alert" className={problem ? "form-problem" : "contents"}>
        <Banner error={problem?.error} />
        {problem?.confirm ? (
          <button type="button" className="btn" disabled={busy} onClick={(event) => saveAnyway(event.currentTarget.form)}>
            {busy ? "Saving…" : problem.confirm.label}
          </button>
        ) : null}
      </div>
      {children}
    </form>
  );
}
