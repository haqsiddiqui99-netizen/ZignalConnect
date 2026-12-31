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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-bill-day-"));
  out = JSON.parse(start(dir, "./bill-day-run.mjs").trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("a bill of the 29th, 30th or 31st comes back to its day after a short month", () => {
  assert.deepEqual(out.day31, ["02-28", "03-31", "04-30", "05-31", "06-30", "07-31"]);
  assert.deepEqual(out.day30, [30, "03-30", "04-30"]);
  assert.deepEqual(out.leap, ["01-29", "02-29", "03-29", "04-29"]);
  assert.deepEqual(out.quarterly, ["02-28", "05-31", "08-31"]);
  assert.deepEqual(out.day28, [28, "03-28", "04-28"]);
});

test("extra plans and charges keep the same day, and are billed once a month", () => {
  assert.deepEqual(out.together, ["2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31", "2027-06-30"].map((day) => `1150 ${day} ${day} ${day}`));
});

test("days off give a new bill day, and cancelling brings the old one back", () => {
  assert.deepEqual(out.off, ["2027-02-28", 31, "03-31", "04-30"]);
  assert.deepEqual(out.offOne, ["2027-02-28", 30]);
  assert.deepEqual(out.cancelled, ["2027-01-29", 29]);
  assert.equal(out.again, "2027-03-31");
});

test("a due date set by hand gives a new bill day", () => {
  assert.deepEqual(out.byHand, [10, "04-10"]);
  assert.equal(out.oldInstall, "2027-02-28");
  assert.deepEqual(out.plain, ["2027-03-28", "2027-03-31", "2027-04-03"]);
});

test("each line shows only the days it is billed for", () => {
  assert.deepEqual(out.lines, [
    "Home 300, 4 Dec 2026 to 4 Jan 2027",
    "Extra, 20 Dec 2026 to 4 Jan 2027",
    "Router, 4 Dec 2026 to 4 Jan 2027",
    "Visit, activated 20 Dec 2026",
  ]);
  assert.deepEqual(out.next, ["Home 300, 4 Jan 2027 to 4 Feb 2027", "Extra, 4 Jan 2027 to 4 Feb 2027", "Router, 4 Jan 2027 to 4 Feb 2027"]);
  assert.deepEqual(out.quarter, [1300, "Home 300, 30 Nov 2026 to 28 Feb 2027", "Extra (3 × monthly), 30 Nov 2026 to 28 Feb 2027"]);
  assert.deepEqual(out.annual, ["Home 300, 28 Feb 2026 to 28 Feb 2027"]);
});

test("the receipt has the same period as the bill, and older ones do not change", () => {
  assert.equal(out.part[0], "4 Dec 2026 to 4 Jan 2027");
  assert.equal(out.receipt[0], "4 Dec 2026 to 4 Jan 2027");
  assert.match(out.receipt[1], /Home 300, 4 Dec 2026 to 4 Jan 2027/);
  assert.equal(out.old[0], "4 Dec 2026 to 4 Jan 2027");
});

test("expected revenue counts one bill in April for a line of the 31st", () => {
  assert.equal(out.expected, 1000);
});

test("an older database gets its real bill days back only where the payments show them", (t) => {
  const old = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-bill-day-upgrade-"));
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
    const rows = db.prepare("SELECT id FROM customers ORDER BY id LIMIT 6").all().map((row) => row.id);
    for (const table of ["customers", "customer_extra_plans", "customer_charges"]) {
      db.exec(`DROP TRIGGER ${table}_bill_day; DROP TRIGGER ${table}_bill_day_new; ALTER TABLE ${table} DROP COLUMN bill_day`);
    }
    db.exec("DELETE FROM payments; DELETE FROM customer_extra_plans");
    const set = db.prepare("UPDATE customers SET installation_date = ?, renew_date = ?, bill_cycle = 'monthly', plan_cycle = '' WHERE id = ?");
    const paid = db.prepare("INSERT INTO payments (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind, undo) VALUES (?, 1, 'Cash', 'R', '2026-01-01 10:00', ?, ?, '', 'full', ?)");
    const chain = (id, installed, dates) => {
      set.run(installed, dates.at(-1), id);
      dates.slice(1).forEach((date, at) => paid.run(id, dates[at], date, at % 2 ? JSON.stringify({ renewDate: dates[at] }) : ""));
    };
    chain(rows[0], "2025-12-31", ["2026-01-31", "2026-02-28", "2026-03-28", "2026-04-28"]); // moved to the 28th
    chain(rows[1], "2025-12-31", ["2026-01-31", "2026-03-10", "2026-04-10"]); // restarted by a late payment
    chain(rows[2], "2025-12-31", ["2026-02-10", "2026-03-28", "2026-04-28"]); // the 28th, for another reason
    chain(rows[3], "2025-12-31", ["2026-02-28"]); // never paid
    chain(rows[4], "2025-06-05", ["2026-01-30", "2026-02-28", "2026-03-28"]); // the 30th, not from installation
    chain(rows[5], "2025-12-31", ["2026-03-28"]); // the 28th, and nothing to show why
    db.prepare("INSERT INTO customer_extra_plans (customer_id, plan_id, bill_cycle, amount, label, activated_on, renews_on) VALUES (?, (SELECT MIN(id) FROM plans), 'monthly', 1, 'X', '2026-01-28', '2026-04-28')").run(rows[0]);
    return rows;
  });
  for (let count = 0; count < 2; count += 1) {
    start(old, "./open-db.mjs");
    withDb((db) => {
      assert.deepEqual(ids.map((id) => db.prepare("SELECT renew_date || ' ' || bill_day AS at FROM customers WHERE id = ?").get(id).at), [
        "2026-04-28 31", "2026-04-10 10", "2026-04-28 28", "2026-02-28 31", "2026-03-28 30", "2026-03-28 28",
      ]);
      assert.equal(db.prepare("SELECT bill_day AS at FROM customer_extra_plans").get().at, 31);
    });
  }
});
