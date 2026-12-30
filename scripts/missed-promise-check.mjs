// Lists lines marked Disconnect after a missed promise to pay, from before the app waited for the router's answer (31 Dec 2026).
// Some of them may still have internet. Only reads the file, and sends nothing anywhere. Use it on a backup from Zignal settings:
//   node scripts/missed-promise-check.mjs path/to/daily-….db.gz
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { DatabaseSync } from "node:sqlite";

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error("Give the backup file: node scripts/missed-promise-check.mjs path/to/backup.db.gz");
  process.exit(1);
}

// "Promise missed" was only written by the old version. The new one writes "Promise to pay missed", after the router has answered.
function read(name) {
  const db = new DatabaseSync(name, { readOnly: true });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'billing_changes'").get()) {
      console.log("This file is from before automatic disconnects were kept in the history, so they cannot be listed.");
      return null;
    }
    return db
      .prepare(
        `SELECT pr.name AS desk, u.name AS subscriber, c.user_code AS code, c.line_name AS line, b.created_at AS at
         FROM customers c
         JOIN users u ON u.id = c.user_id
         JOIN providers pr ON pr.id = u.provider_id
         JOIN billing_changes b ON b.id = (SELECT MAX(id) FROM billing_changes WHERE customer_id = c.id AND item = 'Line status')
         WHERE c.status = 'disconnected' AND pr.line_kind <> '' AND b.fields LIKE '%"to":"Promise missed"%'
         ORDER BY pr.name, u.name`,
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

const rows = open(file);
if (rows?.length === 0) console.log("No disconnected line was cut by the old missed-promise step.");
else if (rows) {
  for (const row of rows) {
    console.log(`\nDesk: ${row.desk}\nSubscriber: ${row.subscriber}\nUser ID: ${row.code}\nPPPoE username: ${row.line || "none saved"}\nMarked Disconnect: ${row.at}`);
  }
  console.log(`\n${rows.length} line${rows.length === 1 ? "" : "s"} to compare with the router. Most are probably off already.`);
  console.log("If one is still on, turn its login off on the router.");
}
