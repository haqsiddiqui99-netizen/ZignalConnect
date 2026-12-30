import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const hook = new URL("./resolve-alias.mjs", import.meta.url).href;
const start = (dir, name) =>
  execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", hook, fileURLToPath(new URL(name, import.meta.url))], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: "development" },
    encoding: "utf8",
  });
let dir;
let out;
before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-off-days-"));
  out = JSON.parse(start(dir, "./off-days-run.mjs").trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("a line that stayed on keeps its bill day, however late the payment", () => {
  assert.equal(out.on, "2026-02-01");
  assert.deepEqual(out.year, [1, "2027-01-01"]);
});

test("a line that was off for ten days gets ten days more", () => {
  assert.deepEqual(out.off, ["2026-02-11", "active", "", 0]);
  assert.deepEqual(out.text, { next: "2026-02-11", off: 10, late: true, another: false });
});

test("only the days the line was off count", () => {
  assert.equal(out.partOff, "2026-02-06");
  assert.deepEqual(out.autoCut, ["disconnected", "2026-01-02"]);
  assert.equal(out.autoCutPaid, "2026-02-11");
  assert.equal(out.promise, "2026-02-05");
  assert.equal(out.twice, "2026-02-06");
});

test("days off before the due date do not move it, and an early payment does not either", () => {
  assert.deepEqual(out.beforeDue, [0, 0, 4]);
  assert.equal(out.early, "2026-03-01");
});

test("a line on for months without paying still owes each month", () => {
  assert.deepEqual(out.behind, ["2026-02-01", { next: "2026-03-01", off: 0, late: true, another: true }]);
  assert.deepEqual(out.caughtUp, [1, "2026-04-01"]);
});

test("other lines on the bill move with the plan", () => {
  assert.deepEqual(out.lines, ["2026-04-11", "2026-04-11"]);
});

test("cancelling a payment keeps the days off for the next one", () => {
  assert.deepEqual(out.cancelled, [true, "2026-01-01", 10]);
  assert.equal(out.again, "2026-02-11");
});

test("UPI confirmations and imports use the same rule", () => {
  assert.deepEqual(out.upi, ["2026-02-11", "2026-01-01"]);
  assert.deepEqual(out.imported, [1, "2026-02-01"]);
  assert.deepEqual(out.importedOff, [1, "2026-02-08"]);
});

test("a subscriber added already off, or with an old installation date, does not owe the years before", () => {
  assert.deepEqual(out.added, ["2026-01-01", 10]);
  assert.deepEqual(out.install, ["2026-12-05", "2027-01-20", "2027-01-31", "2026-12-30", "2027-03-01"]);
  assert.equal(out.installWeekly, "2026-01-15");
});

test("an older database is prepared once", (t) => {
  const old = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-off-upgrade-"));
  t.after(() => fs.rmSync(old, { recursive: true, force: true }));
  const withDb = (work) => {
    const db = new DatabaseSync(path.join(old, "data", "lumen.db"));
    try {
      return work(db);
    } finally {
      db.close();
    }
  };
  start(old, "./open-db.mjs");
  const ids = withDb((db) => {
    const rows = db.prepare("SELECT id FROM customers ORDER BY id LIMIT 4").all().map((row) => row.id);
    db.exec("ALTER TABLE customers DROP COLUMN off_since; ALTER TABLE customers DROP COLUMN off_days; DELETE FROM payments; DELETE FROM billing_changes");
    const set = db.prepare("UPDATE customers SET status = ?, installation_date = ?, renew_date = ?, bill_cycle = 'monthly', plan_cycle = '' WHERE id = ?");
    set.run("active", "2021-03-05", "2021-04-05", rows[0]); // never billed
    set.run("active", "2021-03-05", "2026-01-05", rows[1]); // really behind
    set.run("disconnected", "2025-01-01", "2026-06-01", rows[2]);
    set.run("suspended", "2025-01-01", "2026-06-01", rows[3]);
    db.prepare("INSERT INTO billing_changes (customer_id, created_at, changed_by, item, name, action, fields) VALUES (?, '2026-06-09 09:10', 'Automatic', 'Line status', 'x', 'changed', '[]')").run(rows[2]);
    return rows;
  });
  for (let count = 0; count < 2; count += 1) {
    start(old, "./open-db.mjs");
    withDb((db) => {
      const row = (id) => ({ ...db.prepare("SELECT renew_date, off_since, off_days FROM customers WHERE id = ?").get(id) });
      const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
      const first = row(ids[0]).renew_date;
      assert.ok(first <= today && first.endsWith("-05") && Date.parse(today) - Date.parse(first) < 31 * 86400e3, first);
      assert.deepEqual(row(ids[1]), { renew_date: "2026-01-05", off_since: "", off_days: 0 });
      assert.deepEqual([row(ids[2]).off_since, row(ids[3]).off_since], ["2026-06-09", "2026-06-01"]);
    });
  }
});
