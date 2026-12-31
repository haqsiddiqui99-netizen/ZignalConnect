import { many, run } from "@/lib/db";
import { todayISO } from "@/lib/format";
import { lineBox, pushLine, type LinePush } from "@/lib/line-link";
import { getProvider, getSubscriber, subscriberSelect, type Subscriber } from "@/lib/queries";

type CutPerson = Pick<
  Subscriber,
  "status" | "renew_date" | "promise_on" | "promise_was_down" | "disconnect_unpaid" | "cut_for" | "cut_error" | "cut_error_for"
>;

/**
 * Whether an unpaid bill turns this line off: a promise that was missed, or "Disconnect on non-pay" with no promise.
 * Without a promise each bill is acted on once, so a line the desk turns back on stays on until the next bill.
 */
export function cutDue(person: CutPerson, today: string) {
  if (person.status !== "active" || person.renew_date >= today) return false;
  if (person.promise_on) return person.promise_on < today && (person.disconnect_unpaid === 1 || person.promise_was_down === 1);
  return person.disconnect_unpaid === 1 && person.renew_date !== "" && person.cut_for !== person.renew_date;
}

/** Why the last try to turn this line off failed. Empty when nothing failed, or the line no longer has to go off. */
export function failedCut(person: CutPerson, today = todayISO()) {
  return person.cut_error_for === person.renew_date && cutDue(person, today) ? person.cut_error : "";
}

/** Tells the network box, and saves nothing. Undefined when there is no box or no username, so nothing to tell. */
export async function pushCustomerLine(providerId: number, lineName: string, up: boolean) {
  const box = lineBox(getProvider(providerId));
  if (!box || !lineName) return;
  return pushLine(box, lineName, up);
}

/**
 * Keeps why the network box did not follow the status saved here. Empty means it did.
 * Nothing is saved when the status or the username changed meanwhile: that change tells the box itself.
 */
export function keepLineError(person: Pick<Subscriber, "id" | "line_name">, up: boolean, error: string) {
  run("UPDATE customers SET line_error = ? WHERE id = ? AND line_name = ? AND (status = 'active') = ?", error, person.id, person.line_name, up ? 1 : 0);
}

/** Turns a line on or off to match the status just saved. If the box does not accept it, retryLines tries again. */
export async function setLine(providerId: number, person: Pick<Subscriber, "id" | "line_name">, up: boolean): Promise<LinePush | undefined> {
  const line = await pushCustomerLine(providerId, person.line_name, up);
  // A line that is blocked but still online has not followed either.
  keepLineError(person, up, line && line.state !== "ok" ? line.detail : "");
  return line;
}

/** The status saved here never reached the network box. A line that is about to be cut is left to cutUnpaidLines. */
export function lineStuck(person: Subscriber, today = todayISO()) {
  return person.line_error !== "" && !cutDue(person, today);
}

/** Whether this ISP has a router or RADIUS database connected. */
export function hasBox(providerId: number) {
  return lineBox(getProvider(providerId)) !== null;
}

export function listStuckLines(providerId: number) {
  if (!hasBox(providerId)) return [];
  return many<Subscriber>(`${subscriberSelect} WHERE u.provider_id = ? AND c.line_error <> '' ORDER BY u.name`, providerId).filter((person) => lineStuck(person));
}

/** After this many misses in a row, the box is taken to be down and the rest of that desk waits for the next run. */
export const MISS_LIMIT = 3;

/** Tries the lines the network box did not follow again: all of them every hour, or those of one desk or one subscriber. */
export async function retryLines(only: { providerId?: number; customerId?: number } = {}) {
  const rows = many<{ id: number; provider_id: number }>(
    `SELECT c.id, u.provider_id
     FROM customers c
     JOIN users u ON u.id = c.user_id
     JOIN providers pr ON pr.id = u.provider_id
     WHERE c.line_error <> '' AND pr.closed_at = '' AND (? = 0 OR u.provider_id = ?) AND (? = 0 OR c.id = ?)
     ORDER BY RANDOM()`,
    only.providerId ?? 0,
    only.providerId ?? 0,
    only.customerId ?? 0,
    only.customerId ?? 0,
  );
  const result = { done: 0, failed: 0, detail: "" };
  const misses = new Map<number, number>();
  for (const row of rows) {
    const person = getSubscriber(row.id, row.provider_id);
    if (!person || !lineStuck(person)) continue;
    const missed = misses.get(row.provider_id) ?? 0;
    if (missed >= MISS_LIMIT) {
      result.failed += 1;
      continue;
    }
    const up = person.status === "active";
    const line = await setLine(row.provider_id, person, up);
    // The status changed while the box was answering, and the older change may have arrived last.
    const now = getSubscriber(row.id, row.provider_id);
    if (now && (now.status === "active") !== up) await setLine(row.provider_id, now, now.status === "active");
    if (line && line.state !== "ok") {
      misses.set(row.provider_id, missed + 1);
      result.failed += 1;
      result.detail = line.detail;
      continue;
    }
    misses.delete(row.provider_id);
    result.done += 1;
  }
  return result;
}
