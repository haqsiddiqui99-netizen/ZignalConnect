// Finds UPI payments confirmed before the fix of 30 Dec 2026 that closed a bill which had changed since the subscriber paid.
// Only reads the file, and sends nothing anywhere. Use it on a backup from Zignal settings:
//   node scripts/upi-check.mjs path/to/daily-….db.gz
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { DatabaseSync } from "node:sqlite";

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error("Give the backup file: node scripts/upi-check.mjs path/to/backup.db.gz");
  process.exit(1);
}

/** What an old record proves. `file` is a .db, or the .db.gz a backup is downloaded as. */
function check(name) {
  if (!name.endsWith(".gz")) return read(name);
  // SQLite cannot open a packed file. The unpacked copy holds customer details, so it is always deleted again.
  const copy = path.join(os.tmpdir(), `zignal-check-${crypto.randomUUID()}.db`);
  try {
    fs.writeFileSync(copy, zlib.gunzipSync(fs.readFileSync(name)), { mode: 0o600 });
    return read(copy);
  } finally {
    fs.rmSync(copy, { force: true });
  }
}

function read(name) {
  const db = new DatabaseSync(name, { readOnly: true });
  try {
    return findings(db);
  } finally {
    db.close();
  }
}

const linesOf = (text) => {
  try {
    return JSON.parse(text || "[]");
  } catch {
    return [];
  }
};
const rupees = (amount) => `₹${amount.toLocaleString("en-IN")}`;
const withTax = (charge) => charge.amount + (charge.tax_included === 0 && charge.tax_percent > 0 ? Math.round((charge.amount * charge.tax_percent) / 100) : 0);
/** A receipt line is the charge's name, sometimes followed by its dates. */
const names = (line, label) => line.amount > 0 && (line.description === label || line.description.startsWith(`${label}, `) || line.description.startsWith(`${label} `));

function findings(db) {
  const has = (table, column) => db.prepare(`SELECT COUNT(*) AS n FROM pragma_table_info('${table}') WHERE name = ?`).get(column).n > 0;
  if (!has("upi_claims", "payment_id")) return { claims: 0, rows: [], history: false };
  const history = has("billing_changes", "fields");
  const claims = db
    .prepare(
      `SELECT k.id, k.customer_id, k.amount, k.utr, k.created_at, k.decided_at, k.line_items, k.payment_id, p.line_items AS paid_lines,
         ${has("payments", "undo") ? "p.undo" : "''"} AS undo, pr.name AS desk, u.name AS subscriber, c.user_code AS code
       FROM upi_claims k
       JOIN payments p ON p.id = k.payment_id AND p.kind = 'full'
       JOIN customers c ON c.id = k.customer_id
       JOIN users u ON u.id = c.user_id
       JOIN providers pr ON pr.id = k.provider_id
       WHERE k.status = 'confirmed' ORDER BY pr.name, u.name, k.id`,
    )
    .all();
  const rows = [];
  // The old way copied the lines from when the subscriber paid. The fix writes them again, so a changed bill has other lines.
  const old = claims.filter((claim) => claim.line_items && claim.paid_lines === claim.line_items);
  const add = (claim, what, amount, sure) =>
    rows.push({ Desk: claim.desk, Subscriber: claim.subscriber, "User ID": claim.code, "UPI reference": claim.utr, Paid: claim.amount, Sent: claim.created_at, Confirmed: claim.decided_at, "What changed": what, Amount: amount, "How sure": sure });

  const seen = new Set();
  for (const claim of old) {
    const lines = linesOf(claim.line_items);
    const changes = history
      ? db
          .prepare("SELECT item, name, action, fields FROM billing_changes WHERE customer_id = ? AND created_at BETWEEN ? AND ? ORDER BY id")
          .all(claim.customer_id, claim.created_at, claim.decided_at)
          .map((row) => ({ ...row, fields: linesOf(row.fields) }))
      : [];
    const added = new Set(changes.filter((row) => row.item === "Charge" && row.action === "added").map((row) => row.name));

    // One-time charges this payment closed. Newer records list them. In older ones the history has to show it.
    const charges = db.prepare("SELECT id, label, amount, tax_included, tax_percent FROM customer_charges WHERE customer_id = ? AND frequency = 'once' AND billed = 1").all(claim.customer_id);
    const closed = claim.undo ? new Set(JSON.parse(claim.undo).charges) : null;
    const missed = new Set();
    for (const charge of charges) {
      if (closed ? !closed.has(charge.id) : !added.has(charge.label)) continue;
      // Two charges can share a name, so each line on the bill accounts for one of them only.
      const at = lines.findIndex((line) => names(line, charge.label));
      if (at >= 0) {
        lines.splice(at, 1);
        continue;
      }
      seen.add(charge.id);
      missed.add(charge.label);
      add(claim, `${charge.label} was never billed`, withTax(charge), "Certain");
    }

    for (const row of changes) {
      if (!["Main plan", "Extra plan", "Charge", "Discount"].includes(row.item) || missed.has(row.name)) continue;
      // Times are kept to the minute, so something added just before the subscriber paid can look later. It is on their bill then.
      if (row.action === "added" && linesOf(claim.line_items).some((line) => names(line, row.name))) continue;
      const fields = row.fields.filter((field) => ["Amount", "Value", "Tax", "Frequency"].includes(field.field));
      if (fields.length === 0) continue;
      const detail = row.action === "changed" ? fields.map((field) => `${field.field} ${field.from} to ${field.to}`).join(", ") : `${row.action}, ${fields.map((field) => field.to || field.from).join(", ")}`;
      add(claim, `${row.item} ${row.name}: ${detail}`, "", "Look at it");
    }

    const cash = db
      .prepare("SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE customer_id = ? AND kind = 'partial' AND id < ? AND paid_at BETWEEN ? AND ? AND id > COALESCE((SELECT MAX(id) FROM payments WHERE customer_id = ? AND kind = 'full' AND id < ?), 0)")
      .get(claim.customer_id, claim.payment_id, claim.created_at, claim.decided_at, claim.customer_id, claim.payment_id).n;
    if (cash > 0) add(claim, `Also paid ${rupees(cash)} another way, so may have paid too much`, cash, "Likely");
  }

  // Before the history was kept: a one-time charge marked as billed that is on none of the subscriber's receipts.
  for (const id of new Set(old.map((claim) => claim.customer_id))) {
    const receipts = db.prepare("SELECT line_items FROM payments WHERE customer_id = ? AND kind = 'full'").all(id);
    if (receipts.some((row) => !row.line_items)) continue; // An old receipt without lines may have had it.
    const lines = receipts.flatMap((row) => linesOf(row.line_items));
    for (const charge of db.prepare("SELECT id, label, amount, tax_included, tax_percent FROM customer_charges WHERE customer_id = ? AND frequency = 'once' AND billed = 1").all(id)) {
      const at = lines.findIndex((line) => names(line, charge.label));
      if (at >= 0) lines.splice(at, 1);
      else if (!seen.has(charge.id)) add(old.findLast((claim) => claim.customer_id === id), `${charge.label} is on no receipt. This may not be the payment that missed it`, withTax(charge), "Likely");
    }
  }
  return { claims: claims.length, rows, history };
}

const { claims, rows, history } = check(file);
if (rows.length === 0) console.log(`Nothing found in ${claims} confirmed UPI payment${claims === 1 ? "" : "s"}.`);
else {
  for (const row of rows) console.log(`\n${Object.entries(row).filter(([, value]) => value !== "").map(([name, value]) => `${name}: ${typeof value === "number" ? rupees(value) : value}`).join("\n")}`);
  console.log(`\n${rows.length} thing${rows.length === 1 ? "" : "s"} to look at, from ${claims} confirmed UPI payments. Check each one with the ISP before billing or refunding anyone.`);
}
if (claims > 0) console.log(history ? "Price changes made before 24 Dec 2026 were not recorded, so those cannot be found." : "This file has no change history, so changed prices cannot be found.");
