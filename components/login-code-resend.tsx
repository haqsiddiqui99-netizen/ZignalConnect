"use client";

import { useEffect, useState } from "react";
import { resendLoginCode } from "@/lib/actions";
import { SubmitButton } from "@/components/submit-button";

function formatWait(seconds: number) {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function LoginCodeResend({ sentAt, waitMs }: { sentAt: number; waitMs: number }) {
  const [left, setLeft] = useState(() => Math.max(0, Math.ceil((sentAt + waitMs - Date.now()) / 1000)));

  useEffect(() => {
    const tick = () => setLeft(Math.max(0, Math.ceil((sentAt + waitMs - Date.now()) / 1000)));
    tick();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [sentAt, waitMs]);

  if (left > 0) {
    return (
      <p className="login-resend" role="status" aria-live="polite">
        Code not received? Send a new code in <strong>{formatWait(left)}</strong>
      </p>
    );
  }

  return (
    <form action={resendLoginCode} className="login-resend ready">
      <span>Code not received?</span>
      <SubmitButton className="btn" pendingLabel="Sending…">
        Send a new code
      </SubmitButton>
    </form>
  );
}
