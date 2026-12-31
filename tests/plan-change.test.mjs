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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-plan-change-"));
  const printed = execFileSync(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", "--import", new URL("./resolve-alias.mjs", import.meta.url).href, fileURLToPath(new URL("./plan-change-run.mjs", import.meta.url))],
    { cwd: dir, env: { ...process.env, NODE_ENV: "development" }, encoding: "utf8" },
  );
  out = JSON.parse(printed.trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("a bill that has ended keeps its plan, and the next one is shared", () => {
  assert.deepEqual(out.ended, [
    [500, "2026-12-04", "A, 4 Nov 2026 to 4 Dec 2026 = 500"],
    [564, "2027-01-04", "A, 4 Dec 2026 to 31 Dec 2026 = 435", "B, 31 Dec 2026 to 4 Jan 2027 = 129"],
    [1000, "2027-02-04", "B, 4 Jan 2027 to 4 Feb 2027 = 1000"],
  ]);
});

test("an upgrade and a downgrade are billed for the days each plan was used", () => {
  assert.deepEqual(out.up, [564, "2027-01-04", "A, 4 Dec 2026 to 31 Dec 2026 = 435", "B, 31 Dec 2026 to 4 Jan 2027 = 129"]);
  assert.deepEqual(out.down, [936, "2027-01-04", "A, 4 Dec 2026 to 31 Dec 2026 = 871", "B, 31 Dec 2026 to 4 Jan 2027 = 65"]);
  assert.deepEqual(out.ahead, [1000, "2027-02-04", "B, 4 Jan 2027 to 4 Feb 2027 = 1000"]);
  assert.deepEqual(out.onDueDay, [500, "2027-01-04", "A, 4 Dec 2026 to 4 Jan 2027 = 500"]);
  assert.deepEqual(out.three, [6300, "2027-01-04", "A, 4 Dec 2026 to 14 Dec 2026 = 1000", "B, 14 Dec 2026 to 24 Dec 2026 = 2000", "A, 24 Dec 2026 to 4 Jan 2027 = 3300"]);
});

test("a wrong entry can be fixed without a split", () => {
  assert.deepEqual(out.fix, [1000, "2027-01-04", "B, 4 Dec 2026 to 4 Jan 2027 = 1000"]);
  assert.deepEqual(out.fixAfter, [742, "2027-01-04", "A, 4 Dec 2026 to 20 Dec 2026 = 258", "B, 20 Dec 2026 to 4 Jan 2027 = 484"]);
  assert.deepEqual(out.twice, out.up);
  assert.deepEqual(out.back, [500, "2027-01-04", "A, 4 Dec 2026 to 4 Jan 2027 = 500", ""]);
});

test("a new activation date starts the new plan, and the days before it are still billed", () => {
  assert.deepEqual(out.restart, [1435, "2027-01-31", "A, 4 Dec 2026 to 31 Dec 2026 = 435", "B, 31 Dec 2026 to 31 Jan 2027 = 1000"]);
  assert.deepEqual(out.dateOnly, [500, "2026-12-20", "A, 20 Nov 2026 to 20 Dec 2026 = 500"]);
});

test("another cycle does not bill paid months again, or make bills for days behind us", () => {
  assert.deepEqual(out.annual, [
    [567, "2027-01-04", "A, 4 Dec 2026 to 31 Dec 2026 = 435", "B, 31 Dec 2026 to 4 Jan 2027 = 132"],
    [12000, "2028-01-04", "B, 4 Jan 2027 to 4 Jan 2028 = 12000"],
  ]);
  assert.deepEqual(out.annualLater, [4512, "2027-05-04", "A, 4 Dec 2026 to 31 Dec 2026 = 435", "B, 31 Dec 2026 to 4 May 2027 = 4077"]);
  assert.deepEqual(out.annualBack, [500, "2027-01-04", "A, 4 Dec 2026 to 4 Jan 2027 = 500", ""]);
  assert.deepEqual(out.monthly, [
    [10978, "2027-01-04", "A, 4 Feb 2026 to 31 Dec 2026 = 10849", "B, 31 Dec 2026 to 4 Jan 2027 = 129"],
    [1000, "2027-02-04", "B, 4 Jan 2027 to 4 Feb 2027 = 1000"],
  ]);
  assert.equal(out.arrears[0][0], 1500);
  assert.deepEqual(out.arrears[0].slice(1), ["2026-12-04", "A, 4 Sept 2026 to 4 Dec 2026 = 1500"]);
  assert.equal(out.arrears[1][2], "A, 4 Dec 2026 to 31 Dec 2026 = 435");
});

test("cancelling a payment opens the bill with the plans it had", () => {
  assert.deepEqual(out.cancelled, out.up);
});

test("tax, discounts and month ends follow each part", () => {
  assert.equal(out.taxed[0], Math.round((435 - 44 + 129 - 13) * 1.18));
  assert.deepEqual(out.monthEnd, [
    [4600, "2027-02-28", "A, 31 Jan 2027 to 10 Feb 2027 = 1000", "B, 10 Feb 2027 to 28 Feb 2027 = 3600"],
    [5600, "2027-03-31", "B, 28 Feb 2027 to 31 Mar 2027 = 5600"],
  ]);
  assert.deepEqual(out.cycles.map((n) => Math.round(n * 1000) / 1000), [1, 2, 1, 1, 0, 2.429]);
});

test("expected revenue is the new price a month, and the shared bill next month", () => {
  assert.deepEqual(out.expected, [1000, 564]);
  assert.equal(out.followed, true);
});
