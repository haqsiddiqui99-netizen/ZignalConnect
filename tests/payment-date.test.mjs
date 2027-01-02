import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

let dir;
let out;
before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-paydate-"));
  const args = ["--experimental-strip-types", "--no-warnings", "--import", new URL("./resolve-alias.mjs", import.meta.url).href];
  const text = execFileSync(process.execPath, [...args, fileURLToPath(new URL("./payment-date-run.mjs", import.meta.url))], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: "development" },
    encoding: "utf8",
  });
  out = JSON.parse(text.trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("the day received is checked", () => {
  assert.deepEqual(out.problems, [true, true, true, false, false]);
  assert.deepEqual(out.old, [true, false]);
  assert.deepEqual(out.stamps, ["2027-01-02 12:00", "2026-12-28 00:00", "28 Dec 2026"]);
});

test("receipts, reports and ratings use the day received, and the bill day does not move", () => {
  assert.deepEqual(out.typedToday, ["2 Jan 2027 · 12:00", 999, 3, "2027-01-28"]);
  assert.deepEqual(out.realDay, ["28 Dec 2026", 0, 4, "2027-01-28"]);
});

test("a bank list does not count a payment that was typed in late a second time", () => {
  assert.deepEqual(out.bankLate, [[0, 1, 0, "2027-01-28"], true]);
  assert.deepEqual(out.bankReal, [0, 1, 0, "2027-01-28"]);
  assert.deepEqual(out.bankReference, [0, 0, 1, "2027-01-28"]);
  assert.equal(out.handAfter, true);
  assert.equal(out.lastMonth, null);
  assert.equal(out.dated, null);
});

test("a bank reference is used once", () => {
  assert.match(out.reference[0], /already recorded/);
  assert.match(out.reference[1], /too long/);
  assert.equal(out.reference[2], "");
  assert.match(out.reported, /Confirm it on the Overview/);
});

test("the owner can correct the day", () => {
  assert.deepEqual(out.fixed, [true, ["28 Dec 2026", 0, 4, "2027-01-28"], true]);
  assert.equal(out.history, 1);
  assert.match(out.same, /Nothing was changed/);
  assert.match(out.otherYear.error, /another financial year/);
  assert.deepEqual(out.early, ["2026-12-30", 4]);
  assert.deepEqual(out.part, { paid_at: "2026-12-27 00:00", period_start: "2026-12-27", kind: "partial", amount: 400 });
});
