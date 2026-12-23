"use client";

import { useRef, useState } from "react";
import { checkSubscriberEmail } from "@/lib/actions";

type Result = { state: "checking" | "ok" | "bad"; message: string } | null;

/** The portal email. It is checked when the cursor leaves the field, and a used email stops the form from being sent. */
export function EmailField({ value = "", customerId }: { value?: string; customerId?: number }) {
  const input = useRef<HTMLInputElement>(null);
  const checked = useRef(value.trim().toLowerCase());
  const [result, setResult] = useState<Result>(null);

  async function check() {
    const field = input.current;
    const email = field?.value.trim().toLowerCase() ?? "";
    if (!field || !email || email === checked.current) return;
    checked.current = email;
    if (!field.validity.valid) {
      setResult({ state: "bad", message: "Enter a valid email, such as name@example.com." });
      return;
    }
    setResult({ state: "checking", message: "Checking this email…" });
    try {
      const answer = await checkSubscriberEmail(email, customerId);
      // The email was edited while this answer was on its way.
      if (checked.current !== email) return;
      field.setCustomValidity(answer.available ? "" : answer.message);
      setResult({ state: answer.available ? "ok" : "bad", message: answer.message });
    } catch {
      if (checked.current !== email) return;
      checked.current = "";
      setResult(null);
    }
  }

  function onChange() {
    input.current?.setCustomValidity("");
    checked.current = "";
    setResult(null);
  }

  return (
    <div className="field">
      <label htmlFor="portal_email">
        <span>
          Portal email <i className="req" aria-hidden="true">*</i>
        </span>
      </label>
      <input
        ref={input}
        id="portal_email"
        name="email"
        type="email"
        required
        pattern="[^ @]+@[^ @]+[.][^ @]+"
        title="Enter a valid email"
        autoComplete="email"
        defaultValue={value}
        placeholder="Email to receive notification"
        aria-invalid={result?.state === "bad" || undefined}
        aria-describedby="portal_email_note"
        onChange={onChange}
        onBlur={() => void check()}
      />
      <small id="portal_email_note" className={`field-note ${result?.state ?? ""}`} role="status">
        {result?.message ?? ""}
      </small>
    </div>
  );
}
