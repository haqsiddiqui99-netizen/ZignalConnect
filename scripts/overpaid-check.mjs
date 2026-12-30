// Lists payments that were more than the bill, from before the extra was kept for later bills (30 Dec 2026).
// Only reads the file, and sends nothing anywhere. Use it on a backup from Zignal settings:
//   node scripts/overpaid-check.mjs path/to/daily-….db.gz
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { DatabaseSync } from "node:sqlite";

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error("Give the backup file: node scripts/overpaid-check.mjs path/to/backup.db.gz");
  process.exit(1);
}

function read(name) {
  const db = new DatabaseSync(name, { readOnly: true });
  try {
    return db
      .prepare(
        `SELECT p.amount, p.method, p.reference, p.paid_at, p.line_items, pr.name AS desk, u.name AS subscriber, c.user_code AS code
         FROM payments p
         JOIN customers c ON c.id = p.customer_id
         JOIN users u ON u.id = c.user_id
         JOIN providers pr ON pr.id = u.provider_id
         WHERE p.kind = 'full' AND p.line_items LIKE '%"Additional amount"%'
         ORDER BY pr.name, u.name, p.id`,
      )
      .all();
  } finally {
    db.close();
  }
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

const rupees = (amount) => `₹${amount.toLocaleString("en-IN")}`;
const extraOf = (row) => JSON.parse(row.line_items).filter((line) => line.description === "Additional amount").reduce((sum, line) => sum + line.amount, 0);

const rows = open(file).map((row) => ({ ...row, extra: extraOf(row) }));
if (rows.length === 0) console.log("No payment was more than its bill.");
else {
  for (const row of rows) {
    console.log(`\nDesk: ${row.desk}\nSubscriber: ${row.subscriber}\nUser ID: ${row.code}\nPaid: ${rupees(row.amount)} by ${row.method}, ${row.paid_at}, reference ${row.reference}\nMore than the bill: ${rupees(row.extra)}`);
  }
  const total = rows.reduce((sum, row) => sum + row.extra, 0);
  console.log(`\n${rows.length} payment${rows.length === 1 ? "" : "s"}, ${rupees(total)} in all. Some of this may already have been returned, so ask the ISP first.`);
  console.log("To give it back on the next bill, the ISP can add a one-time discount of that amount on the subscriber's Plans tab.");
}
