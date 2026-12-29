"use client";

import { useState } from "react";
import { KeepForm } from "@/components/keep-form";
import { SubmitButton } from "@/components/submit-button";
import type { FormAction } from "@/lib/actions";

type Kind = "" | "mikrotik" | "radius";

export function NetworkBoxFields({
  action,
  kind,
  host,
  port,
  user,
  hasSecret,
  database,
  hasCoa,
  open,
  fingerprint,
  trusted,
}: {
  action: FormAction;
  kind: string;
  host: string;
  port: number;
  user: string;
  hasSecret: boolean;
  database: string;
  hasCoa: boolean;
  /** Saved before encryption was available, and still not encrypted. */
  open: boolean;
  fingerprint: string;
  trusted: boolean;
}) {
  const initial: Kind = kind === "mikrotik" || kind === "radius" ? kind : "";
  const [chosen, setChosen] = useState<Kind>(initial);
  const [encrypted, setEncrypted] = useState(!open);
  const [portValue, setPortValue] = useState(port ? String(port) : "");

  function choose(next: Kind) {
    setChosen(next);
    setPortValue((current) => {
      if (next === "mikrotik" && (current === "" || current === "3306")) return "";
      if (next === "radius" && (current === "" || current === "8728" || current === "8729")) return "";
      return current;
    });
  }

  function chooseSecurity(next: boolean) {
    setEncrypted(next);
    if (chosen === "mikrotik") setPortValue((current) => (current === "8728" || current === "8729" ? (next ? "8729" : "8728") : current));
  }

  const connection = (
    <label className="field">
      <span>Connection</span>
      <select name="line_kind" value={chosen} onChange={(event) => choose(event.target.value as Kind)}>
        <option value="">Not connected</option>
        <option value="mikrotik">MikroTik</option>
        <option value="radius">RADIUS</option>
      </select>
    </label>
  );

  return (
    <KeepForm action={action} className="stack">
      {chosen ? (
        <>
          <div className="network-line">
            {connection}
            <label className="field">
              <span>Address</span>
              <input
                name="line_host"
                defaultValue={host}
                autoComplete="off"
                placeholder={chosen === "mikrotik" ? "router.example.com" : "radius.example.com"}
              />
            </label>
            <label className="field">
              <span>Port</span>
              <input
                name="line_port"
                inputMode="numeric"
                value={portValue}
                onChange={(event) => setPortValue(event.target.value)}
                placeholder={chosen === "radius" ? "3306" : encrypted ? "8729" : "8728"}
              />
            </label>
          </div>
          <div className="network-pair">
            <label className="field">
              <span>Login name</span>
              <input name="line_user" defaultValue={user} autoComplete="off" />
            </label>
            <label className="field">
              <span>Password</span>
              <input name="line_secret" type="password" autoComplete="new-password" placeholder={hasSecret ? "Saved. Leave blank to keep it." : ""} />
            </label>
          </div>
          {chosen === "radius" ? (
            <div className="network-pair">
              <label className="field">
                <span>Database name</span>
                <input name="line_db" defaultValue={database} autoComplete="off" />
              </label>
              <label className="field">
                <span>Disconnect secret</span>
                <input name="line_coa" type="password" autoComplete="new-password" placeholder={hasCoa ? "Saved. Leave blank to keep it." : ""} />
              </label>
            </div>
          ) : null}
          {open && chosen === kind ? (
            <label className="field">
              <span>Security</span>
              <select name="line_tls" value={encrypted ? "1" : "0"} onChange={(event) => chooseSecurity(event.target.value === "1")}>
                <option value="0">Not encrypted (as it is now)</option>
                <option value="1">Encrypted</option>
              </select>
            </label>
          ) : null}
          {fingerprint && chosen === kind ? (
            <p className="fine" style={{ overflowWrap: "anywhere" }}>
              Encrypted. Certificate fingerprint: <code>{fingerprint}</code>
            </p>
          ) : null}
          {trusted && chosen === kind ? <p className="fine">Encrypted, with a public certificate for this address.</p> : null}
          {(fingerprint || trusted) && chosen === kind ? (
            <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input type="checkbox" name="trust_new" value="yes" style={{ width: "auto" }} /> Trust its new certificate (only if you replaced it)
            </label>
          ) : null}
          <p className="fine">
            {chosen === "radius"
              ? "Leave a password blank to keep the saved one. The disconnect secret is optional."
              : "Leave a password blank to keep the saved one."}
          </p>
        </>
      ) : (
        <>
          {connection}
          <p className="fine">The desk still saves line status. The network line does not change.</p>
        </>
      )}
      <SubmitButton className="btn small" pendingLabel="Connecting…">
        Save network box
      </SubmitButton>
    </KeepForm>
  );
}
