// Finds payments that an import may have recorded wrongly before it checked for this (31 Dec 2026): dates in the future, and the same money twice.
// Only reads the file, and sends nothing anywhere. Use it on a backup from Zignal settings:
//   node scripts/import-check.mjs path/to/daily-….db.gz
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { DatabaseSync } from "node:sqlite";

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error("Give the backup file: node scripts/import-check.mjs path/to/backup.db.gz");
  process.exit(1);
}

/** A backup is downloaded packed, which SQLite cannot open. The unpacked copy holds customer details, so it is always deleted again. */
function open(name) {
  if (!name.endsWith(".gz")) return read(name);
  const copy = path.join(os.tmpdir(), `zignal-check-${crypto.randomUUID()}.db`);
  try {
    fs.writeFileSync(copy, zlib.gunzipSync(fs.readFileSync(name)), { mode: 0o600 });
    return read(copy);
  } finally {
    fs.rmSync(copy, { force: true });
  }
}

const who = `JOIN customers c ON c.id = p.customer_id JOIN users u ON u.id = c.user_id JOIN providers pr ON pr.id = u.provider_id`;
const person = "pr.name AS desk, u.name AS subscriber, c.user_code AS code";

function read(name) {
  const db = new DatabaseSync(name, { readOnly: true });
  try {
    const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
    const future = db.prepare(`SELECT ${person}, p.amount, p.method, p.reference, p.paid_at FROM payments p ${who} WHERE substr(p.paid_at, 1, 10) > ? ORDER BY pr.name, u.name, p.id`).all(today);
    // Staff record by hand up to a few days after the bank received the money. Two imported rows are listed once.
    const twice = db
      .prepare(
        `SELECT ${person}, p.amount, p.method, p.reference, p.paid_at, q.method AS method2, q.reference AS reference2, q.paid_at AS paid2, q.note AS note2
         FROM payments p ${who}
         JOIN payments q ON q.customer_id = p.customer_id AND q.amount = p.amount AND q.id <> p.id
           AND substr(q.paid_at, 1, 10) BETWEEN date(substr(p.paid_at, 1, 10), '-1 day') AND date(substr(p.paid_at, 1, 10), '+3 days')
         WHERE p.note LIKE 'Imported by %' AND p.amount > 0
           AND NOT (q.note LIKE 'Imported by %' AND q.id < p.id AND substr(p.paid_at, 1, 10) BETWEEN date(substr(q.paid_at, 1, 10), '-1 day') AND date(substr(q.paid_at, 1, 10), '+3 days'))
         ORDER BY pr.name, u.name, p.id`,
      )
      .all();
    const claims = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'upi_claims'").get()
      ? db
          .prepare(
            `SELECT ${person}, k.amount, k.utr, k.created_at FROM upi_claims k JOIN payments p ON lower(p.reference) = lower(k.utr) ${who}
             WHERE k.status = 'pending' AND u.provider_id = k.provider_id ORDER BY pr.name, u.name, k.id`,
          )
          .all()
      : [];
    return { future, twice, claims };
  } finally {
    db.close();
  }
}

const rupees = (amount) => `₹${amount.toLocaleString("en-IN")}`;
const head = (row) => `\nDesk: ${row.desk}\nSubscriber: ${row.subscriber}\nUser ID: ${row.code}`;
const day = (stamp) => stamp.replace(" 00:00", "");

const { future, twice, claims } = open(file);
if (future.length + twice.length + claims.length === 0) console.log("Nothing found.");
if (future.length > 0) {
  console.log(`== ${future.length} with a date in the future. The renewal date may be wrong too.`);
  for (const row of future) console.log(`${head(row)}\nPaid: ${rupees(row.amount)} by ${row.method}, dated ${day(row.paid_at)}, reference ${row.reference}`);
}
if (twice.length > 0) {
  console.log(`\n== ${twice.length} that may be the same money twice. Two real payments can look like this, so ask the ISP first.`);
  for (const row of twice) {
    console.log(`${head(row)}\nImported: ${rupees(row.amount)} by ${row.method}, ${day(row.paid_at)}, reference ${row.reference}\nAlso there: ${rupees(row.amount)} by ${row.method2}, ${day(row.paid2)}, reference ${row.reference2} (${row.note2})`);
  }
}
if (claims.length > 0) {
  console.log(`\n== ${claims.length} UPI ${claims.length === 1 ? "payment" : "payments"} still waiting on the Overview, though the reference is already recorded. Reject, do not confirm.`);
  for (const row of claims) console.log(`${head(row)}\nReported: ${rupees(row.amount)}, reference ${row.utr}, ${row.created_at}`);
}
if (future.length + twice.length > 0) console.log("\nThe ISP can correct a payment or cancel it on the subscriber's Payment tab. Cancelling opens the bill again.");
