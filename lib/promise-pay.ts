import { cycleAfter, nextRenewalDate } from "@/lib/bill-cycle";
import { openBill } from "@/lib/balance";
import { recordLineCut } from "@/lib/billing-history";
import { many, one, run } from "@/lib/db";
import { addDays, indiaTime, isDate, todayISO } from "@/lib/format";
import { pushLine } from "@/lib/line-link";
import { getProvider, getSubscriber } from "@/lib/queries";

export const PROMISE_WINDOW_DAYS = 14;

export function promiseWindow(renewDate: string, today = todayISO()) {
  const due = isDate(renewDate) && renewDate > today ? renewDate : today;
  return { earliest: addDays(due, 1), latest: addDays(due, PROMISE_WINDOW_DAYS) };
}

export function promiseAllowed(person: { status: string }, due: number) {
  if (due <= 0) return false;
  return person.status === "active" || person.status === "disconnected";
}

export function renewalAfterPayment(renewDate: string, promiseOn: string, paidOn: string, cycle: string) {
  if (isDate(promiseOn) && paidOn <= promiseOn && isDate(renewDate)) return cycleAfter(renewDate, cycle);
  return nextRenewalDate(renewDate, paidOn, cycle);
}

async function pushCustomerLine(providerId: number, lineName: string, up: boolean) {
  const provider = getProvider(providerId);
  const kind = provider?.line_kind === "mikrotik" || provider?.line_kind === "radius" ? provider.line_kind : "";
  if (!kind || !lineName) return;
  return pushLine(
    {
      kind,
      host: provider?.line_host ?? "",
      port: provider?.line_port ?? 0,
      user: provider?.line_user ?? "",
      secret: provider?.line_secret ?? "",
      database: provider?.line_db ?? "",
      coaSecret: provider?.line_coa ?? "",
    },
    lineName,
    up,
  );
}

function upiWaiting(customerId: number) {
  return Boolean(one("SELECT id FROM upi_claims WHERE customer_id = ? AND status = 'pending'", customerId));
}

/** Lines are cut between 9 am and 8 pm in India, so the subscriber can reach the office. */
const CUT_FROM = 9;
const CUT_UNTIL = 20;

/**
 * "Disconnect on non-pay" for a bill with no promise: the line is turned off the day after an unpaid renewal date.
 * Each bill is acted on once, so a line the desk turns back on stays on until the next bill.
 * A line whose router does not answer stays active here and is tried again on the next hourly run.
 */
export async function cutUnpaidLines(at = Date.now()) {
  const { date: today, hour } = indiaTime(at);
  const result = { cut: 0, failed: 0 };
  if (hour < CUT_FROM || hour >= CUT_UNTIL) return result;
  const rows = many<{ id: number; provider_id: number }>(
    `SELECT c.id, u.provider_id
     FROM customers c
     JOIN users u ON u.id = c.user_id
     JOIN providers pr ON pr.id = u.provider_id
     WHERE c.disconnect_unpaid = 1 AND c.status = 'active' AND c.renew_date <> '' AND c.renew_date < ?
       AND c.promise_on = '' AND c.cut_for <> c.renew_date AND pr.closed_at = ''
     ORDER BY RANDOM()`,
    today,
  );
  // A router that is down answers nobody. After a few misses in a row the rest of that desk waits for the next run.
  // The order is random, so a few lines with a wrong username do not hold up the others every time.
  const misses = new Map<number, number>();
  for (const row of rows) {
    if ((misses.get(row.provider_id) ?? 0) >= 3) {
      result.failed += 1;
      continue;
    }
    const person = getSubscriber(row.id, row.provider_id);
    if (!person || upiWaiting(person.id) || openBill(person).balance <= 0) continue;
    const line = await pushCustomerLine(row.provider_id, person.line_name, false);
    if (line?.state === "error") {
      misses.set(row.provider_id, (misses.get(row.provider_id) ?? 0) + 1);
      result.failed += 1;
      continue;
    }
    misses.delete(row.provider_id);
    const saved = run(
      "UPDATE customers SET status = 'disconnected', cut_for = renew_date WHERE id = ? AND status = 'active' AND renew_date = ? AND promise_on = ''",
      person.id,
      person.renew_date,
    );
    if (Number(saved.changes) === 0) {
      // A payment or a promise arrived while the router was answering.
      if (getSubscriber(row.id, row.provider_id)?.status === "active") await pushCustomerLine(row.provider_id, person.line_name, true);
      continue;
    }
    recordLineCut(person, "Not paid");
    result.cut += 1;
  }
  return result;
}

export function settleExpiredDeskPromises(today = todayISO()) {
  run("UPDATE providers SET promise_on = '' WHERE promise_on <> '' AND promise_on < ?", today);
}

export async function settleExpiredPromises(today = todayISO()) {
  const due = many<{ id: number; provider_id: number }>(
    `SELECT c.id, u.provider_id
     FROM customers c
     JOIN users u ON u.id = c.user_id
     WHERE c.promise_on <> '' AND c.promise_on < ?`,
    today,
  );
  for (const row of due) {
    const person = getSubscriber(row.id, row.provider_id);
    if (!person || !person.promise_on || person.promise_on >= today) continue;
    // They have sent a UPI payment that the desk has not checked yet.
    if (upiWaiting(person.id)) continue;
    const open = openBill(person).balance;
    const cut = open > 0 && (person.disconnect_unpaid === 1 || person.promise_was_down === 1);
    if (cut && person.status !== "disconnected" && person.status !== "collection" && person.status !== "write_off") {
      run("UPDATE customers SET promise_on = '', promise_was_down = 0, status = 'disconnected' WHERE id = ?", person.id);
      if (person.status === "active") recordLineCut(person, "Promise missed");
      await pushCustomerLine(row.provider_id, person.line_name, false);
      continue;
    }
    run("UPDATE customers SET promise_on = '', promise_was_down = 0 WHERE id = ?", person.id);
  }
}
