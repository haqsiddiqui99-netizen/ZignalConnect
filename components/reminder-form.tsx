"use client";

import { useRef, useState, type MouseEvent } from "react";
import { noteWhatsAppMessage, sendReminder } from "@/lib/actions";
import { reminderProblem, whatsAppLink, whatsAppText, type ReminderPreset, type ReminderText } from "@/lib/reminder-text";
import { KeepForm } from "@/components/keep-form";
import { SubmitButton } from "@/components/submit-button";
import { Banner } from "@/components/ui";

const PRESETS: { value: ReminderPreset; label: string }[] = [
  { value: "upcoming", label: "Renewal reminder" },
  { value: "overdue", label: "Overdue notice" },
];

/** `presets` is null when nothing is left to pay. */
export function ReminderForm({
  customerId,
  name,
  mobile,
  isp,
  presets,
  email,
  phone,
  whatsAppSends,
}: {
  customerId: number;
  name: string;
  mobile: string;
  isp: string;
  presets: Record<ReminderPreset, ReminderText> | null;
  email: boolean;
  phone: boolean;
  /** The app is connected to WhatsApp and can send the approved payment reminder itself. */
  whatsAppSends: boolean;
}) {
  const [channel, setChannel] = useState("portal");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [note, setNote] = useState<{ error?: string; notice?: string }>({});
  const top = useRef<HTMLDivElement>(null);
  const whatsapp = channel === "whatsapp";

  const custom = { title: title.trim(), body: body.trim() };
  const linkFor = (text: string) => whatsAppLink(mobile, whatsAppText(name, text, isp));

  function open(event: MouseEvent<HTMLAnchorElement>, preset: ReminderPreset | "custom") {
    let error = "";
    if (!linkFor("")) error = "This subscriber has no valid 10-digit mobile number. Add one from Account, then Edit.";
    else if (preset === "custom") error = reminderProblem(custom);
    else if (!presets) error = "Nothing is left to pay on this bill.";
    if (error) {
      event.preventDefault();
      setNote({ error });
      top.current?.scrollIntoView({ block: "center" });
      return;
    }
    setNote({ notice: "WhatsApp opened with the message ready. Press Send there to send it." });
    // Leaving for WhatsApp can cut this request off. The message still opens, so a missed note is not an error.
    noteWhatsAppMessage(customerId, preset, custom.title, custom.body).catch(() => {});
  }

  function whatsAppButton(preset: ReminderPreset | "custom", label: string) {
    const text = preset === "custom" ? `*${custom.title}*\n\n${custom.body}` : (presets?.[preset].body ?? "");
    return (
      <a key={preset} className="btn" href={linkFor(text) || "#"} target="_blank" rel="noopener noreferrer" onClick={(event) => open(event, preset)}>
        {label}
      </a>
    );
  }

  return (
    <KeepForm action={sendReminder} className="stack">
      <input type="hidden" name="customer_id" value={customerId} />
      <div ref={top} role="status" className={note.error || note.notice ? "form-problem" : "contents"}>
        <Banner error={note.error} notice={note.notice} />
      </div>
      <div className="remind-bar">
        <label className="field">
          <span>Send as</span>
          <select
            name="channel"
            value={channel}
            onChange={(event) => {
              setChannel(event.target.value);
              setNote({});
            }}
          >
            <option value="portal">Portal message</option>
            {email ? <option value="email">Email reminder</option> : null}
            {phone ? <option value="sms">SMS</option> : null}
            {phone ? <option value="whatsapp">WhatsApp</option> : null}
          </select>
        </label>
        <div className="demo-row">
          {whatsapp && whatsAppSends ? (
            <SubmitButton className="btn primary" name="preset" value="whatsapp" pendingLabel="Sending…">
              Send payment reminder
            </SubmitButton>
          ) : null}
          {(whatsapp && whatsAppSends ? [] : PRESETS).map((item) =>
            whatsapp ? (
              whatsAppButton(item.value, item.label)
            ) : (
              <SubmitButton key={item.value} className="btn" name="preset" value={item.value} pendingLabel="Sending…">
                {item.label}
              </SubmitButton>
            ),
          )}
        </div>
      </div>
      {whatsapp ? (
        <p className="fine">
          {whatsAppSends
            ? "The payment reminder is sent for you, once a day at most. A custom message opens in your own WhatsApp for you to press Send, because WhatsApp only lets approved wording go automatically."
            : "Opens WhatsApp with the message ready, from the WhatsApp signed in on this phone or computer. You press Send. A copy is kept on the subscriber portal."}
        </p>
      ) : null}
      <div className="row-2">
        <label className="field">
          <span>Custom title</span>
          <input
            name="title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => {
              // Enter would send the form, and WhatsApp messages only go out through the buttons.
              if (whatsapp && event.key === "Enter") event.preventDefault();
            }}
            placeholder="Outage, plan change, visit booked"
          />
        </label>
        <label className="field">
          <span>Custom message</span>
          <textarea
            name="body"
            value={body}
            onChange={(event) => setBody(event.target.value)}
            placeholder={whatsapp ? "This goes in the WhatsApp message." : "This shows on the subscriber portal."}
          />
        </label>
      </div>
      {whatsapp ? (
        whatsAppButton("custom", "Open custom message in WhatsApp")
      ) : (
        <SubmitButton className="btn" name="preset" value="custom" pendingLabel="Sending…">
          Send custom reminder
        </SubmitButton>
      )}
    </KeepForm>
  );
}
