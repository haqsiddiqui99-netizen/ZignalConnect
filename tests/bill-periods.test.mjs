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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-periods-"));
  out = JSON.parse(start(dir, "./bill-periods-run.mjs").trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("a quarterly or yearly plan renews after its own period", () => {
  assert.deepEqual(out.quarterly, { paid: [3000, 3000], renews: "2026-10-10" });
  assert.deepEqual(out.yearly, { paid: [9000], renews: "2027-06-01" });
});

test("a yearly extra plan and a yearly charge are billed once a year on a monthly account", () => {
  assert.deepEqual(out.mixed, [...Array(11).fill(750), 13250, 750]);
  assert.deepEqual(out.mixedRenews, ["2027-03-05", "2028-01-05", "2028-01-05"]);
});

test("a monthly extra on a quarterly bill is charged for each month", () => {
  assert.deepEqual(out.short.lines[1], ["Extra (3 × monthly)", 300]);
  assert.deepEqual(out.short.paid, [3300, 3300, 3300]);
});

test("lines on the same cycle are charged once a bill, from any start day", () => {
  assert.deepEqual(out.offset, [700, 800, 800, 800]);
  assert.deepEqual(out.monthEnd, Array(12).fill(800));
});

test("adding a line with an old activation date does not charge the years before", () => {
  assert.deepEqual(out.old, [2000, 800]);
});

test("a late payment and a kept promise both keep the bill day of every line", () => {
  assert.deepEqual(out.late, [800, "2026-03-05", "2026-03-05", 800]);
  assert.deepEqual(out.promise, ["2026-03-05", "2026-03-05"]);
});

test("a one-time discount waits for the bill that has its plan", () => {
  assert.deepEqual(out.waiting, [700, 700, 11700, 700]);
});

test("payments due shows the same amount as the bill", () => {
  assert.deepEqual(out.listed, [700, 700]);
});

test("disconnecting an extra plan counts the running period only", () => {
  assert.deepEqual(out.leaving.running, { cycleDays: 31, usedDays: 10, prorate: 97, finished: 0 });
  // The period that ended is owed in full, and 5 to 8 April is a new one: 4 of 30 days.
  assert.deepEqual(out.leaving.ended, { cycleDays: 30, usedDays: 4, prorate: 40, finished: 300 });
  assert.deepEqual(out.leaving.prepaid, { prorate: 0, finished: 0 });
});

test("changing a cycle or adding a line picks the next renewal after the last bill", () => {
  assert.deepEqual(out.edit, { toQuarterly: "2027-01-28", extraSame: "2027-04-28", extraNew: "2027-04-28" });
});

test("an older database gets renewal dates once, without charging again for past bills", (t) => {
  const old = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-upgrade-"));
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
  withDb((db) => {
    const { id, plan_id: planId } = db.prepare("SELECT id, plan_id FROM customers LIMIT 1").get();
    for (const table of ["customers", "customer_extra_plans", "customer_charges"]) {
      db.exec(`DROP TRIGGER ${table}_bill_day; DROP TRIGGER ${table}_bill_day_new; ALTER TABLE ${table} DROP COLUMN bill_day`);
    }
    for (const table of ["customer_extra_plans", "customer_charges"]) {
      db.exec(`DROP TRIGGER ${table}_bill_from; ALTER TABLE ${table} DROP COLUMN bill_from; ALTER TABLE ${table} DROP COLUMN plan_parts`);
    }
    db.exec("ALTER TABLE customer_charges DROP COLUMN renews_on; DELETE FROM customer_charges; DELETE FROM customer_extra_plans");
    db.prepare("UPDATE customers SET bill_cycle = 'monthly', installation_date = '2025-01-05', renew_date = '2026-03-05' WHERE id = ?").run(id);
    const plan = db.prepare("INSERT INTO customer_extra_plans (customer_id, plan_id, bill_cycle, activated_on, renews_on) VALUES (?, ?, ?, ?, ?)");
    plan.run(id, planId, "monthly", "2025-01-05", "2025-02-05");
    plan.run(id, planId, "annual", "2025-01-05", "2026-01-05");
    plan.run(id, planId, "annual", "2025-08-05", "2026-08-05");
    plan.run(id, planId, "annual", "", "");
    const charge = db.prepare("INSERT INTO customer_charges (customer_id, kind, label, frequency, bill_cycle, amount) VALUES (?, 'service', 'Rent', ?, ?, 100)");
    charge.run(id, "recurring", "monthly");
    charge.run(id, "recurring", "");
    charge.run(id, "once", "");
  });
  for (const open of ["first", "second"]) {
    start(old, "./open-db.mjs");
    withDb((db) => {
      const dates = (table) => db.prepare(`SELECT renews_on FROM ${table} ORDER BY id`).all().map((row) => row.renews_on);
      assert.deepEqual(dates("customer_extra_plans"), ["2026-03-05", "2027-01-05", "2026-08-05", "2027-01-05"], `${open} start`);
      assert.deepEqual(dates("customer_charges"), ["2026-03-05", "", ""], `${open} start`);
    });
  }
});
