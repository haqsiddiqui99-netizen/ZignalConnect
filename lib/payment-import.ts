import { closeDue } from "@/lib/advance";
import { applyPayment, closeBill, keepPeriod } from "@/lib/balance";
import { owedBy } from "@/lib/owed";
import type { SheetRow } from "@/lib/catalogue-book";
import { normalizeDate, wholeUnits } from "@/lib/csv";
import { getDb, many, one, run } from "@/lib/db";
import { formatDate, formatInr, formatStamp, makeRef, nowStamp, todayISO } from "@/lib/format";
import { renewalAfterPayment } from "@/lib/off-days";
import { paymentSource } from "@/lib/payment-book";
import { isOld, samePayment } from "@/lib/payment-date";
import { getSubscriber, getUpiClaim } from "@/lib/queries";
import { applyClaim, claimCheck } from "@/lib/upi-claim";
import { normalizeUserId } from "@/lib/user-id";

/**
 * Payments read from a spreadsheet. A row that is clearly wrong is skipped. A row that may be wrong is held,
 * and somebody at the desk decides. Everything else is recorded straight away.
 */

/** `reference` is the transaction id from the file, or blank. */
export type FilePayment = { customerId: number; amount: number; method: string; paidOn: string; reference: string };
type Person = NonNullable<ReturnType<typeof getSubscriber>>;

function phoneDigits(value: string) {
  const digits = value.replace(/\D/g, "");
  return digits.length > 10 ? digits.slice(-10) : digits;
}

function findPerson(providerId: number, row: SheetRow): { id: number } | { error: string } {
  const userId = normalizeUserId(row.cells.userId ?? "");
  const email = userId ? "" : (row.cells.email ?? "").trim().toLowerCase();
  const mobile = phoneDigits(row.cells.mobile ?? "");
  const name = (row.cells.name ?? "").trim().toLowerCase();
  if (!userId && !email && !mobile) return { error: "Add the subscriber's user_id, or the mobile." };
  if (email && !/^\S+@\S+\.\S+$/.test(email)) return { error: "Email is not valid." };

  const [where, value] = userId ? ["lower(c.user_code) = ?", userId] : email ? ["lower(u.email) = ?", email] : ["replace(c.mobile, ' ', '') = ?", mobile];
  const found = many<{ id: number; name: string; mobile: string }>(
    `SELECT c.id, u.name, c.mobile FROM customers c JOIN users u ON u.id = c.user_id WHERE u.provider_id = ? AND u.role = 'customer' AND ${where}`,
    providerId,
    value,
  );
  if (found.length === 0) return { error: `No subscriber with ${userId ? `user_id ${userId}` : email ? "that email" : "that mobile"} is on this desk.` };
  if (found.length > 1) return { error: "More than one subscriber uses that mobile. Add the user_id." };
  const person = found[0];
  if (mobile && (userId || email) && phoneDigits(person.mobile) !== mobile) return { error: "That mobile does not match this subscriber." };
  if (name && person.name.trim().toLowerCase() !== name) return { error: "That name does not match this subscriber." };
  return { id: person.id };
}

function readRow(providerId: number, row: SheetRow, today: string): FilePayment | { error: string } {
  const person = findPerson(providerId, row);
  if ("error" in person) return person;
  const amount = wholeUnits(row.cells.amount ?? "");
  if (!amount) return { error: "Payment amount is whole rupees." };
  const paidOn = normalizeDate(row.cells.date ?? "");
  if (!paidOn) return { error: "Date must be YYYY-MM-DD or DD/MM/YYYY." };
  if (paidOn > today) return { error: `The date, ${formatDate(paidOn)}, is in the future. Correct it and import this row again.` };
  const method = paymentSource(row.cells.source ?? "");
  if (method === "invalid") return { error: "Source must be UPI, Cash, or Internet." };
  const reference = (row.cells.transactionId ?? "").trim();
  if (reference.length > 64) return { error: "Transaction id is too long." };
  return { customerId: person.id, amount, method, paidOn, reference };
}

/** Whether any payment on this desk already has the transaction id. */
export function referenceUsed(providerId: number, reference: string) {
  return Boolean(
    one(
      `SELECT pay.id FROM payments pay JOIN customers c ON c.id = pay.customer_id JOIN users u ON u.id = c.user_id
       WHERE u.provider_id = ? AND lower(pay.reference) = lower(?)`,
      providerId,
      reference,
    ),
  );
}

/** Why a UPI or bank reference typed by the desk cannot be used, or "". */
export function referenceProblem(providerId: number, reference: string) {
  if (reference.length > 64) return "That reference is too long.";
  if (referenceUsed(providerId, reference)) return `A payment with reference ${reference} is already recorded, so this one was not saved.`;
  const claim = claimFor(providerId, reference);
  if (claim) return `${claim.customer_name} reported reference ${reference}. Confirm it on the Overview screen instead.`;
  if (one("SELECT id FROM import_held WHERE provider_id = ? AND status = 'waiting' AND lower(reference) = lower(?)", providerId, reference)) {
    return `Reference ${reference} came with an imported bank list and is waiting for your answer on the payment import page.`;
  }
  return "";
}

/** Why the row is certainly there already, or "". */
function recordedAlready(providerId: number, pay: FilePayment) {
  if (pay.reference) {
    if (referenceUsed(providerId, pay.reference)) return "That transaction id is already recorded.";
    if (one("SELECT id FROM import_held WHERE provider_id = ? AND status = 'waiting' AND lower(reference) = lower(?)", providerId, pay.reference)) {
      return "That transaction id is already waiting for your answer.";
    }
    return "";
  }
  const same = [pay.customerId, pay.amount, pay.method, pay.paidOn];
  if (one("SELECT id FROM payments WHERE customer_id = ? AND amount = ? AND method = ? AND substr(paid_at, 1, 10) = ?", ...same)) {
    return "That payment is already on this subscriber.";
  }
  if (one("SELECT id FROM import_held WHERE customer_id = ? AND amount = ? AND method = ? AND paid_on = ? AND reference = '' AND status = 'waiting'", ...same)) {
    return "That payment is already waiting for your answer.";
  }
  return "";
}

/** The waiting UPI payment with this transaction id, whoever sent it. */
function claimFor(providerId: number, reference: string) {
  if (!reference) return undefined;
  const found = one<{ id: number }>("SELECT id FROM upi_claims WHERE provider_id = ? AND status = 'pending' AND lower(utr) = lower(?) ORDER BY id DESC", providerId, reference);
  return found && getUpiClaim(found.id, providerId);
}

/**
 * What somebody should check before this payment is recorded.
 * `token` names what was shown, and stops matching when the bill or the payments change, so nobody agrees to something they did not see.
 */
export function paymentDoubts(providerId: number, person: Person, pay: FilePayment, today = todayISO()) {
  const reasons: string[] = [];
  const keys: (string | number)[] = [];
  const doubt = (text: string, ...key: (string | number)[]) => {
    reasons.push(text);
    keys.push(...key);
  };

  if (isOld(pay.paidOn, today)) doubt(`The date, ${formatDate(pay.paidOn)}, is more than a year ago.`, "old");

  const same = samePayment(person.id, pay.amount, pay.paidOn);
  if (same) {
    doubt(`${person.name} already has a payment of ${formatInr(pay.amount)} by ${same.method}, ${formatStamp(same.paid_at)}${same.note ? ` (${same.note})` : ""}.`, "same", same.id);
  }

  const claim = claimFor(providerId, pay.reference);
  const own = claim?.customer_id === person.id ? claim : undefined;
  if (claim && !own) doubt(`${claim.customer_name} reported this same UPI reference. Check who paid.`, "other", claim.id);
  else if (own && own.amount !== pay.amount) doubt(`${person.name} reported ${formatInr(own.amount)} with this reference, but the file says ${formatInr(pay.amount)}.`, "amount", own.id);
  else if (own && own.renew_date !== person.renew_date) doubt("The line was renewed after this UPI payment was reported, so the bill may already be paid.", "renewed", own.id);
  if (!own) {
    const waiting = one<{ id: number; amount: number; utr: string }>("SELECT id, amount, utr FROM upi_claims WHERE customer_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1", person.id);
    if (waiting) {
      doubt(`A UPI payment of ${formatInr(waiting.amount)} (reference ${waiting.utr}) is waiting on the Overview screen. If this is the same money, skip this row and confirm it there.`, "waiting", waiting.id);
    }
  }

  const bill = owedBy(person, today);
  const extra = own && own.amount === pay.amount ? -claimCheck(person, own).gap : pay.amount - bill.balance;
  if (extra > 0) {
    const start = extra < pay.amount ? `The amount due is ${formatInr(pay.amount - extra)}. ${formatInr(extra)} is extra` : `Nothing is due now, so all of ${formatInr(pay.amount)} is extra`;
    doubt(`${start} and ${person.left_on ? "the subscriber has left" : "would be kept for later bills"}.`, "extra", extra);
  }
  return { reasons, token: keys.join(":") };
}

/** Records the payment, or confirms the waiting UPI payment it belongs to. Call it inside a transaction. */
function savePayment(providerId: number, person: Person, pay: FilePayment, by: string) {
  const found = claimFor(providerId, pay.reference);
  const claim = found?.customer_id === person.id ? found : undefined;
  if (claim && claim.amount === pay.amount && claim.renew_date === person.renew_date) {
    return { ...applyClaim(person, claim, by, pay.paidOn), confirmed: true };
  }
  const { kind, lineItems, advance } = applyPayment(person, pay.amount);
  const full = kind === "full";
  // Counted to today, not to the date in the file, because the line comes back on now.
  const periodEnd = full ? renewalAfterPayment(person) : person.renew_date;
  const saved = run(
    `INSERT INTO payments
      (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, line_items)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    person.id,
    pay.amount,
    pay.method,
    pay.reference || makeRef(),
    `${pay.paidOn} 00:00`,
    person.renew_date > pay.paidOn ? pay.paidOn : person.renew_date,
    periodEnd,
    `Imported by ${by}`,
    kind,
    lineItems,
  );
  const paymentId = Number(saved.lastInsertRowid);
  if (full) closeBill(person, todayISO(), periodEnd, paymentId, advance);
  else keepPeriod(paymentId, person);
  // The desk recorded this reference after seeing that the details differ, so the report from the subscriber is settled too.
  if (claim) run("UPDATE upi_claims SET status = 'confirmed', decided_at = ?, decided_by = ?, payment_id = ? WHERE id = ?", nowStamp(), by, paymentId, claim.id);
  return { paymentId, kind, confirmed: false };
}

/** `turnedOn` are subscribers whose line was off and is now paid for, so the network has to be told. */
export function importPaymentRows(providerId: number, by: string, rows: SheetRow[], today = todayISO()) {
  const result = { batchId: 0, imported: 0, confirmed: 0, held: 0, skipped: 0, turnedOn: [] as number[] };
  const paid = new Set<number>();
  const db = getDb();
  db.exec("BEGIN");
  try {
    result.batchId = Number(
      run("INSERT INTO import_batches (provider_id, created_at, imported, updated, skipped, kind) VALUES (?, ?, 0, 0, 0, 'payments')", providerId, nowStamp()).lastInsertRowid,
    );
    const note = (row: SheetRow, message: string, kind = "") =>
      run("INSERT INTO import_issues (batch_id, line, message, kind) VALUES (?, ?, ?, ?)", result.batchId, row.line, `Payments, row ${row.line}: ${message}`, kind);
    const seen = new Set<string>();
    for (const row of rows) {
      const skip = (message: string) => {
        note(row, message);
        result.skipped += 1;
      };
      const pay = readRow(providerId, row, today);
      if ("error" in pay) {
        skip(pay.error);
        continue;
      }
      const key = pay.reference.toLowerCase() || [pay.customerId, pay.amount, pay.method, pay.paidOn].join(":");
      const already = seen.has(key) ? `That ${pay.reference ? "transaction id" : "payment"} is already on this file.` : recordedAlready(providerId, pay);
      if (already) {
        skip(already);
        continue;
      }
      const person = getSubscriber(pay.customerId, providerId);
      if (!person) {
        skip("That subscriber was not found.");
        continue;
      }
      seen.add(key);
      if (paymentDoubts(providerId, person, pay, today).reasons.length > 0) {
        run(
          `INSERT INTO import_held (provider_id, batch_id, customer_id, line, amount, method, paid_on, reference, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          providerId,
          result.batchId,
          pay.customerId,
          row.line,
          pay.amount,
          pay.method,
          pay.paidOn,
          pay.reference,
          nowStamp(),
        );
        result.held += 1;
        continue;
      }
      const saved = savePayment(providerId, person, pay, by);
      if (saved.confirmed) {
        result.confirmed += 1;
        note(row, `Matched the UPI payment ${person.name} reported, so that one was confirmed.`, "change");
      }
      if (saved.kind === "full" && person.status !== "active" && !person.left_on) result.turnedOn.push(person.id);
      if (saved.kind === "full") paid.add(person.id);
      result.imported += 1;
    }
    run("UPDATE import_batches SET imported = ?, skipped = ? WHERE id = ?", result.imported, result.skipped, result.batchId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  for (const id of paid) closeDue(id, providerId, `Closed by ${by}`);
  return result;
}

type HeldRow = FilePayment & { id: number; line: number; createdAt: string };

const heldSelect = `SELECT id, line, customer_id AS customerId, amount, method, paid_on AS paidOn, reference, created_at AS createdAt
  FROM import_held WHERE provider_id = ? AND status = 'waiting'`;

/** The rows waiting for an answer, with the reasons as they stand now. */
export function listHeldPayments(providerId: number) {
  return many<HeldRow>(`${heldSelect} ORDER BY id`, providerId).flatMap((row) => {
    const person = getSubscriber(row.customerId, providerId);
    return person ? [{ ...row, name: person.name, userCode: person.user_code, ...paymentDoubts(providerId, person, row) }] : [];
  });
}

export function countHeldPayments(providerId: number) {
  return one<{ n: number }>("SELECT COUNT(*) AS n FROM import_held WHERE provider_id = ? AND status = 'waiting'", providerId)?.n ?? 0;
}

/** Records a held row, once somebody has seen the reasons named by `token`. `person` is the subscriber from before the payment. */
export function recordHeld(providerId: number, id: number, token: string, by: string) {
  const row = one<HeldRow>(`${heldSelect} AND id = ?`, providerId, id);
  const person = row && getSubscriber(row.customerId, providerId);
  if (!row || !person) return { ok: false as const, error: "That row was already answered." };
  if (row.reference && referenceUsed(providerId, row.reference)) {
    return { ok: false as const, error: `Transaction id ${row.reference} is already recorded, so this row was not recorded again. Skip it.` };
  }
  if (paymentDoubts(providerId, person, row).token !== token) {
    return { ok: false as const, error: `Something changed for ${person.name} since this page was opened. Read the reasons again, then decide.` };
  }
  const db = getDb();
  let saved: { kind: "full" | "partial"; paymentId: number };
  db.exec("BEGIN");
  try {
    const { paymentId, kind } = savePayment(providerId, person, row, by);
    run("UPDATE import_held SET status = 'recorded', decided_at = ?, decided_by = ?, payment_id = ? WHERE id = ?", nowStamp(), by, paymentId, id);
    db.exec("COMMIT");
    saved = { kind, paymentId };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  if (saved.kind === "full") closeDue(person.id, providerId, `Closed by ${by}`);
  return { ok: true as const, person, amount: row.amount, ...saved };
}

/** Skips one row, or with `upTo` every waiting row the page showed. */
export function skipHeld(providerId: number, by: string, which: { id: number } | { upTo: number }) {
  const [where, id] = "id" in which ? ["id = ?", which.id] : ["id <= ?", which.upTo];
  const done = run(`UPDATE import_held SET status = 'skipped', decided_at = ?, decided_by = ? WHERE provider_id = ? AND status = 'waiting' AND ${where}`, nowStamp(), by, providerId, id);
  return Number(done.changes);
}
