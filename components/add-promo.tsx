"use client";

import { useState } from "react";
import { ALSO } from "@/components/keep-form";
import { SubmitButton } from "@/components/submit-button";

/** Goes inside a KeepForm: Apply sends that form to its `promo` action, or to its own when it has only one. */
export function AddPromo({ code }: { code?: string }) {
  const [open, setOpen] = useState(Boolean(code));
  if (!open) {
    return (
      <button type="button" className="promo-toggle" onClick={() => setOpen(true)}>
        Have a promo code
      </button>
    );
  }
  return (
    <div className="promo-row">
      <label className="field">
        <span>Promo code (optional)</span>
        <input name="promo" defaultValue={code ?? ""} placeholder="Enter a code" autoComplete="off" />
      </label>
      <SubmitButton className="btn small" name={ALSO} value="promo" formNoValidate pendingLabel="Checking…">
        Apply
      </SubmitButton>
    </div>
  );
}
