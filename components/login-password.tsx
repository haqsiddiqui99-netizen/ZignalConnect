"use client";

import { useState } from "react";

export function LoginPassword() {
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);

  return (
    <div className="password-box">
      <input
        name="password"
        type={visible ? "text" : "password"}
        autoComplete="current-password"
        aria-label="Password"
        required
        value={password}
        onChange={(event) => {
          setPassword(event.target.value);
          if (!event.target.value) setVisible(false);
        }}
      />
      {password.length > 0 ? (
        <button
          type="button"
          className="password-eye"
          aria-label={visible ? "Hide password" : "Show password"}
          aria-pressed={visible}
          onClick={() => setVisible((current) => !current)}
        >
          {visible ? (
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M3 3l18 18" fill="none" stroke="currentColor" strokeWidth="1.8" />
              <path
                d="M9.9 9.9A3.2 3.2 0 0 0 12 15.2 3.2 3.2 0 0 0 14.1 14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
              />
              <path
                d="M6.1 6.4C4.2 7.7 2.8 9.6 2 12c1.6 4.2 5.4 7 10 7 1.7 0 3.3-.4 4.7-1.1M10 5.1A10 10 0 0 1 12 5c4.6 0 8.4 2.8 10 7a12 12 0 0 1-2.2 3.4"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
              />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M2 12c1.6-4.2 5.4-7 10-7s8.4 2.8 10 7c-1.6 4.2-5.4 7-10 7s-8.4-2.8-10-7z"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
              />
              <circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" strokeWidth="1.8" />
            </svg>
          )}
        </button>
      ) : null}
    </div>
  );
}
