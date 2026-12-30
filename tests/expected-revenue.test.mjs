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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-expected-"));
  const args = ["--experimental-strip-types", "--no-warnings", "--import", new URL("./resolve-alias.mjs", import.meta.url).href];
  const text = execFileSync(process.execPath, [...args, fileURLToPath(new URL("./expected-revenue-run.mjs", import.meta.url))], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: "development" },
    encoding: "utf8",
  });
  out = JSON.parse(text.trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

// Each pair is the monthly amount, then what falls due in July when today is 15 June.
test("a subscriber's own price is used, and the catalogue price without one", () => {
  assert.deepEqual(out.plain, [1000, 1000]);
  assert.deepEqual(out.catalogue, [out.price, out.price]);
  assert.deepEqual(out.off, [0, 0]);
});

test("other billing periods are spread over the months, and due only when they renew", () => {
  assert.deepEqual(out.annualDue, [1000, 12000]);
  assert.deepEqual(out.annualLater, [1000, 0]);
  assert.deepEqual(out.weekly, [1300, 1200]);
  // Due on 20 April and still open on 15 June. The line is on, so the next one is on 20 July.
  assert.deepEqual(out.quarterlyLate, [1000, 3000]);
});

test("one-time items count for neither, once the bill that has them is paid", () => {
  assert.deepEqual(out.oneTime, [990, 990]);
  assert.deepEqual(out.oncePlan, [200, 200]);
});

test("extra plans count on their own period", () => {
  assert.deepEqual(out.quarterlyExtra, [1200, 1600]);
  assert.deepEqual(out.annualExtra, [1100, 1000]);
  assert.deepEqual(out.monthlyExtra, [1100, 3100]);
});

test("added GST and money already received are counted", () => {
  assert.deepEqual(out.taxed, [1180, 1180]);
  assert.deepEqual(out.partPaid, [1000, 600]);
});

test("the screens use these figures, and a big desk stays quick", () => {
  assert.deepEqual(out.screens, [5000, "Next month"]);
  assert.equal(out.big, 5000 + 5000 * 5200);
  assert.ok(out.ms < 5000, `${out.ms} ms`);
});
