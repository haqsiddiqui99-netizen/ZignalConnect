import { billCycleLabel, cycleAmount } from "@/lib/bill-cycle";
import { getDb, many, one, run } from "@/lib/db";
import { formatDate, formatInr, isDate, nowStamp } from "@/lib/format";
import { lineStatusLabel } from "@/lib/line-status";

/** One field that changed, in the words shown on the page. An added item has no `from`, and a removed one has no `to`. */
export type FieldChange = { field: string; from: string; to: string };

export type BillingChange = {
  id: number;
  created_at: string;
  changed_by: string;
  item: string;
  name: string;
  action: "added" | "changed" | "removed";
  fields: FieldChange[];
};

type Line = { item: string; name: string; fields: Record<string, string> };
export type BillingSnapshot = Map<string, Line>;

const dateText = (value: string) => (isDate(value) ? formatDate(value) : "—");
const taxText = (included: number, percent: number) => (included !== 0 || percent <= 0 ? "Included" : `${percent}%`);

const APPLIES: Record<string, string> = {
  router: "Router charge",
  installation: "Installation charge",
  service: "Service charge",
  invoice: "Full invoice",
};

function appliesText(value: string) {
  if (!value.startsWith("plan:")) return APPLIES[value] ?? value;
  return one<{ name: string }>("SELECT name FROM plans WHERE id = ?", Number(value.slice(5)))?.name ?? "Internet plan";
}

type PlanRow = { id: number; name: string; price: number; cycle: string; amount: number; tax_included: number; tax_percent: number; activated: string; renews: string };

function planLine(item: string, row: PlanRow, catalogueAmount: number): Line {
  return {
    item,
    name: row.name,
    fields: {
      Plan: row.name,
      Amount: formatInr(row.amount > 0 ? row.amount : catalogueAmount),
      Frequency: billCycleLabel(row.cycle),
      Tax: taxText(row.tax_included, row.tax_percent),
      Activation: dateText(row.activated),
      Renewal: dateText(row.renews),
    },
  };
}

/** What a subscriber is billed for right now: plans, charges and discounts. */
export function billingSnapshot(customerId: number): BillingSnapshot {
  const lines: BillingSnapshot = new Map();
  const main = one<PlanRow>(
    `SELECT c.id, CASE WHEN c.plan_label <> '' THEN c.plan_label ELSE p.name END AS name, p.price,
       CASE WHEN c.plan_cycle <> '' THEN c.plan_cycle ELSE c.bill_cycle END AS cycle, c.plan_amount AS amount,
       c.plan_tax_included AS tax_included, c.plan_tax_percent AS tax_percent, c.installation_date AS activated, c.renew_date AS renews
     FROM customers c JOIN plans p ON p.id = c.plan_id WHERE c.id = ?`,
    customerId,
  );
  if (main) lines.set("plan", planLine("Main plan", main, cycleAmount(main.price, main.cycle)));
  const extras = many<PlanRow>(
    `SELECT e.id, CASE WHEN e.label <> '' THEN e.label ELSE p.name END AS name, p.price, e.bill_cycle AS cycle, e.amount,
       e.tax_included, e.tax_percent, e.activated_on AS activated, e.renews_on AS renews
     FROM customer_extra_plans e JOIN plans p ON p.id = e.plan_id WHERE e.customer_id = ? ORDER BY e.id`,
    customerId,
  );
  for (const row of extras) lines.set(`extra:${row.id}`, planLine("Extra plan", row, cycleAmount(row.price, row.cycle)));
  const charges = many<{ id: number; label: string; frequency: string; bill_cycle: string; amount: number; tax_included: number; tax_percent: number; activated_on: string }>(
    "SELECT id, label, frequency, bill_cycle, amount, tax_included, tax_percent, activated_on FROM customer_charges WHERE customer_id = ? ORDER BY id",
    customerId,
  );
  for (const row of charges) {
    lines.set(`charge:${row.id}`, {
      item: "Charge",
      name: row.label,
      fields: {
        Name: row.label,
        Amount: formatInr(row.amount),
        Frequency: row.frequency === "once" ? "One-time" : row.bill_cycle ? billCycleLabel(row.bill_cycle) : "Every bill",
        Tax: taxText(row.tax_included, row.tax_percent),
        Activation: dateText(row.activated_on),
      },
    });
  }
  const discounts = many<{ id: number; name: string; applies_to: string; mode: string; frequency: string; value: number }>(
    "SELECT id, name, applies_to, mode, frequency, value FROM customer_discounts WHERE customer_id = ? ORDER BY id",
    customerId,
  );
  for (const row of discounts) {
    lines.set(`discount:${row.id}`, {
      item: "Discount",
      name: row.name,
      fields: {
        Name: row.name,
        Value: row.mode === "percent" ? `${row.value}%` : formatInr(row.value),
        "Applies to": appliesText(row.applies_to),
        Frequency: row.frequency === "once" ? "One-time" : "Every bill",
      },
    });
  }
  return lines;
}

function keepChange(customerId: number, by: string, item: string, name: string, action: BillingChange["action"], fields: FieldChange[]) {
  run(
    "INSERT INTO billing_changes (customer_id, created_at, changed_by, item, name, action, fields) VALUES (?, ?, ?, ?, ?, ?, ?)",
    customerId,
    nowStamp(),
    by,
    item,
    name,
    action,
    JSON.stringify(fields),
  );
}

/** Keeps a line that was turned off for an unpaid bill. */
export function recordLineCut(person: { id: number; plan_name: string; renew_date: string }, why: string) {
  keepChange(person.id, "Automatic", "Line status", person.plan_name, "changed", [
    { field: "Status", from: "Active", to: "Disconnect" },
    { field: "Reason", from: `Bill due ${dateText(person.renew_date)}`, to: why },
  ]);
}

/** Keeps that somebody closed their connection, or has it again. A status is given by its value, anything else as text. */
export function recordLeaving(person: { id: number; plan_name: string }, by: string, from: string, to: string) {
  const text = (value: string) => value.replace(/\d{4}-\d{2}-\d{2}$/, (date) => dateText(date));
  keepChange(person.id, by, "Line status", person.plan_name, "changed", [{ field: "Status", from: lineStatusLabel(text(from)), to: lineStatusLabel(text(to)) }]);
}

const PAYMENT_ITEM = "Payment";

export function recordPaymentChange(customerId: number, by: string, reference: string, action: "changed" | "removed", fields: FieldChange[]) {
  keepChange(customerId, by, PAYMENT_ITEM, reference, action, fields);
}

/** Compares with an earlier snapshot and keeps one row for each item that is different. Saving without a change keeps nothing. */
export function recordBillingChanges(customerId: number, before: BillingSnapshot, by: string) {
  const after = billingSnapshot(customerId);
  let kept = 0;
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(key);
    const now = after.get(key);
    const fields = Object.keys((now ?? old)!.fields)
      .map((field) => ({ field, from: old?.fields[field] ?? "", to: now?.fields[field] ?? "" }))
      .filter((change) => change.from !== change.to);
    if (fields.length === 0) continue;
    const line = (now ?? old)!;
    keepChange(customerId, by, line.item, line.name, !old ? "added" : !now ? "removed" : "changed", fields);
    kept += 1;
  }
  return kept;
}

/** Makes a billing change and writes its history together, so one is never saved without the other. Works inside a transaction too. */
export function trackBilling(customerIds: number | number[], by: string, work: () => void) {
  const db = getDb();
  db.exec("SAVEPOINT billing_change");
  try {
    const before = [customerIds].flat().map((id) => [id, billingSnapshot(id)] as const);
    work();
    for (const [id, snapshot] of before) recordBillingChanges(id, snapshot, by);
    db.exec("RELEASE billing_change");
  } catch (error) {
    db.exec("ROLLBACK TO billing_change");
    db.exec("RELEASE billing_change");
    throw error;
  }
}

/** Everyone on a catalogue plan. Their bill can change when the catalogue does. */
export function subscribersOnPlan(planId: number) {
  return many<{ id: number }>(
    "SELECT id FROM customers WHERE plan_id = ? UNION SELECT customer_id AS id FROM customer_extra_plans WHERE plan_id = ?",
    planId,
    planId,
  ).map((row) => row.id);
}

/** Newest first. Changes to payments are listed apart from changes to the bill. */
export function listBillingChanges(customerId: number, limit: number, about: "bill" | "payments" = "bill"): BillingChange[] {
  return many<Omit<BillingChange, "fields"> & { fields: string }>(
    `SELECT id, created_at, changed_by, item, name, action, fields FROM billing_changes
     WHERE customer_id = ? AND item ${about === "payments" ? "=" : "<>"} ? ORDER BY id DESC LIMIT ?`,
    customerId,
    PAYMENT_ITEM,
    limit,
  ).map((row) => ({ ...row, fields: JSON.parse(row.fields) as FieldChange[] }));
}
