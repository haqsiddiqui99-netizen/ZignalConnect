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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-fee-peak-"));
  const printed = execFileSync(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", "--import", new URL("./resolve-alias.mjs", import.meta.url).href, fileURLToPath(new URL("./fee-peak-run.mjs", import.meta.url))],
    { cwd: dir, env: { ...process.env, NODE_ENV: "development" }, encoding: "utf8" },
  );
  out = JSON.parse(printed.trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("marking people as left does not lower this month's fee, and the next month has only those still there", () => {
  assert.deepEqual(out.open, [[20, 0], [20, 0], 0, [0, 0], [20, 0]]);
  assert.deepEqual(out.early, [20, 0]);
});

test("extra subscribers added after the invoice was paid stay on the next one", () => {
  assert.deepEqual(out.paid, [0, 20]);
});

test("writing people off does not lower this month's fee either", () => {
  assert.deepEqual(out.writeOff, [0, 20]);
});

test("one subscriber replaced by another is not charged twice", () => {
  assert.deepEqual(out.swap, [4, 0]);
});

test("the subscribers of a free trial are not charged", () => {
  assert.deepEqual(out.trial, [0, 0]);
  // Every other desk here had somebody leave.
  assert.equal(out.others, 5);
});
