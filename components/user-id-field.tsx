"use client";

import { useRef, useState, useTransition } from "react";
import { checkUserId } from "@/lib/actions";

type Result = { available: boolean; message: string } | null;

export function UserIdField({ value = "", customerId }: { value?: string; customerId?: number }) {
  const input = useRef<HTMLInputElement>(null);
  const [result, setResult] = useState<Result>(null);
  const [pending, start] = useTransition();

  const typedName = () => {
    const field = input.current?.form?.elements.namedItem("name");
    return field instanceof HTMLInputElement ? field.value : "";
  };

  const check = () => {
    const code = input.current?.value ?? "";
    start(async () => {
      const answer = await checkUserId(code, typedName(), customerId);
      setResult({ available: answer.available, message: answer.message });
    });
  };

  const suggest = () => {
    start(async () => {
      const answer = await checkUserId("", typedName(), customerId);
      if (input.current) input.current.value = answer.suggestion;
      setResult({ available: true, message: `${answer.suggestion} is available.` });
    });
  };

  return (
    <div className="field">
      <label htmlFor="user_code">
        <span>
          User ID <i className="req" aria-hidden="true">*</i>
        </span>
      </label>
      <input
        ref={input}
        id="user_code"
        name="user_code"
        required
        minLength={3}
        maxLength={32}
        pattern="[A-Za-z][A-Za-z0-9._\-]{2,31}"
        title="3 to 32 characters: letters, numbers, and . _ -, starting with a letter"
        autoComplete="off"
        spellCheck={false}
        defaultValue={value}
        placeholder="For example amehta1"
        onChange={() => setResult(null)}
      />
      <div className="demo-row">
        <button type="button" className="btn small" onClick={check} disabled={pending}>
          {pending ? "Checking…" : "Check availability"}
        </button>
        <button type="button" className="btn small" onClick={suggest} disabled={pending}>
          Suggest from name
        </button>
      </div>
      {result ? (
        <small className={result.available ? "pill ok" : "pill bad"} role="status">
          {result.message}
        </small>
      ) : (
        <small className="fine">Unique on this desk. Import sheets use it to match plans, charges, discounts, and payments.</small>
      )}
    </div>
  );
}
