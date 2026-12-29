// Lists subscribers whose bill goes up because a plan or charge has its own added tax, such as "Add 18%".
// Only reads the file. Use it on a backup: node scripts/tax-check.mjs path/to/lumen.db
import { DatabaseSync } from "node:sqlite";

const file = process.argv[2];
if (!file) {
  console.error("Give the database file: node scripts/tax-check.mjs path/to/lumen.db");
  process.exit(1);
}
const db = new DatabaseSync(file, { readOnly: true });
// A plan with no price of its own is billed the monthly catalogue price for its cycle.
const price = (own, cycle) =>
  `CASE WHEN ${own} > 0 THEN ${own} ELSE ROUND(p.price * CASE ${cycle} WHEN 'weekly' THEN 0.25 WHEN 'biweekly' THEN 0.5 WHEN 'quarterly' THEN 3 WHEN 'biannual' THEN 6 WHEN 'annual' THEN 12 ELSE 1 END) END`;
const mainCycle = "CASE WHEN c.plan_cycle <> '' THEN c.plan_cycle ELSE c.bill_cycle END";
const who = "pr.name AS desk, u.name AS subscriber, c.user_code AS user_id, CASE WHEN c.invoice_tax_included = 0 THEN CASE WHEN c.invoice_tax_percent > 0 THEN c.invoice_tax_percent ELSE 18 END ELSE 0 END AS invoice_rate";
const from = "JOIN users u ON u.id = c.user_id JOIN providers pr ON pr.id = u.provider_id";
const rows = db
  .prepare(
    `SELECT ${who}, CASE WHEN c.plan_label <> '' THEN c.plan_label ELSE p.name END AS item, ${price("c.plan_amount", mainCycle)} AS amount, c.plan_tax_percent AS rate
       FROM customers c ${from} JOIN plans p ON p.id = c.plan_id
       WHERE c.plan_tax_included = 0 AND c.plan_tax_percent > 0 AND NOT (c.plan_frequency = 'once' AND c.plan_billed = 1)
     UNION ALL
     SELECT ${who}, CASE WHEN e.label <> '' THEN e.label ELSE p.name END, ${price("e.amount", "e.bill_cycle")}, e.tax_percent
       FROM customer_extra_plans e JOIN customers c ON c.id = e.customer_id ${from} JOIN plans p ON p.id = e.plan_id
       WHERE e.tax_included = 0 AND e.tax_percent > 0
     UNION ALL
     SELECT ${who}, ch.label, ch.amount, ch.tax_percent
       FROM customer_charges ch JOIN customers c ON c.id = ch.customer_id ${from}
       WHERE ch.tax_included = 0 AND ch.tax_percent > 0 AND NOT (ch.frequency = 'once' AND ch.billed = 1)
     ORDER BY desk, subscriber`,
  )
  .all()
  .map((row) => {
    const tax = (rate) => Math.round((row.amount * rate) / 100);
    return { Desk: row.desk, Subscriber: row.subscriber, "User ID": row.user_id, Item: row.item, Price: row.amount, "Billed now": row.amount + tax(row.invoice_rate), "With its own tax": row.amount + tax(row.rate) };
  })
  .filter((row) => row["Billed now"] !== row["With its own tax"]);
db.close();
if (rows.length === 0) console.log("No bill changes. Nobody has a plan or charge with its own added tax.");
else {
  console.table(rows);
  console.log(`${rows.length} item${rows.length === 1 ? "" : "s"} for ${new Set(rows.map((row) => `${row.Desk}:${row["User ID"] || row.Subscriber}`)).size} subscribers. Prices are for one period, before discounts.`);
}
