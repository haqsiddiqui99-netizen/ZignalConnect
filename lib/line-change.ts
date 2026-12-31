import { billClock, lineAsPlan, lineSettlement, type StoredLine } from "@/lib/charges";
import { run } from "@/lib/db";
import { addDays, formatDate, todayISO } from "@/lib/format";
import { offDays } from "@/lib/off-days";
import { planChange, type NextPlan } from "@/lib/plan-change";
import type { CustomerCharge, CustomerExtraPlan, Subscriber } from "@/lib/queries";

/**
 * Changing or removing an extra plan or a recurring charge. Days that were already used keep their old price,
 * as they do for the main plan. Call these inside `trackBilling`.
 */

type Table = "customer_extra_plans" | "customer_charges";

/** The new price starts today, or on a new activation date. With `fix`, or on a final bill, the old price was never right. */
export function changeLine(person: Subscriber, table: Table, line: StoredLine & { id: number }, next: NextPlan, fix = false, today = todayISO()) {
  const change = planChange(lineAsPlan(person, line), next, today, fix || Boolean(person.left_on), billClock(person));
  run(
    `UPDATE ${table} SET bill_cycle = ?, amount = ?, tax_included = ?, tax_percent = ?, activated_on = ?, renews_on = ? WHERE id = ? AND customer_id = ?`,
    next.cycle,
    next.amount,
    next.taxIncluded ? 1 : 0,
    next.taxPercent,
    next.activated,
    change.renews,
    line.id,
    person.id,
  );
  // The database clears the start of a bill when its due date moves, so this comes after it.
  run(`UPDATE ${table} SET bill_from = ?, plan_parts = ? WHERE id = ? AND customer_id = ?`, change.billFrom, change.planParts, line.id, person.id);
  return change;
}

/** What is owed for a line if it is removed now. Days the internet was off after the due date were not used. */
export function lineOwed(person: Subscriber, line: StoredLine, today = todayISO()) {
  const off = offDays(person, today);
  const day = addDays(today, -off);
  return lineSettlement(person, line, day, off > 0 && person.status !== "active" ? day : addDays(day, 1));
}

export type Settlement = "full" | "prorate" | "none";

/** Takes a line off. What is owed stays on the open bill as one-time charges. Returns the rupees that were kept. */
export function removeLine(person: Subscriber, table: Table, line: (CustomerExtraPlan | CustomerCharge) & StoredLine, settlement: Settlement, today = todayISO()) {
  const { ended, running } = lineOwed(person, line, today);
  const now = !running || settlement === "none" ? [] : running[settlement];
  const keep = [...ended, ...now].filter((item) => item.planAmount > 0);
  for (const item of keep) {
    run(
      "INSERT INTO customer_charges (customer_id, kind, label, frequency, bill_cycle, amount, tax_included, tax_percent, activated_on) VALUES (?, ?, ?, 'once', '', ?, ?, ?, ?)",
      person.id,
      "kind" in line ? line.kind : "service",
      `${(item.planLine || "Internet plan").slice(0, 22)} up to ${formatDate(item.period.to)}`,
      item.planAmount,
      item.planTaxIncluded ? 1 : 0,
      item.planTaxPercent,
      item.period.from,
    );
  }
  run(`DELETE FROM ${table} WHERE id = ? AND customer_id = ?`, line.id, person.id);
  return keep.reduce((sum, item) => sum + item.planAmount, 0);
}
