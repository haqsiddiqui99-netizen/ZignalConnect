import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const hook = new URL("./resolve-alias.mjs", import.meta.url).href;
const runner = fileURLToPath(new URL("./balance-run.mjs", import.meta.url));
const sum = (lines) => lines.reduce((total, line) => total + line.amount, 0);
let dir;
let out;

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-balance-"));
  const text = execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", hook, runner], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: "development" },
    encoding: "utf8",
  });
  out = JSON.parse(text.trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("a bill with no part payment works as before", () => {
  assert.deepEqual(out.untouched, { due: 1000, partPaid: 0, balance: 1000, covered: false });
  assert.equal(out.exact, "full");
  assert.equal(out.short.kind, "partial");
});

test("a part payment comes off this subscriber's balance only", () => {
  assert.deepEqual(out.afterFirst, { due: 1000, partPaid: 400, balance: 600, covered: false });
  assert.equal(out.stillShort, "partial");
});

test("editing the renewal date does not lose the part payment", () => {
  assert.deepEqual(out.afterDateEdit, out.afterFirst);
});

test("paying the balance closes the bill, and its lines add up to what was paid", () => {
  assert.equal(out.closing.kind, "full");
  assert.equal(sum(out.closing.lines), 600);
  assert.equal(out.closedView.received, 400);
  assert.equal(out.closedView.tax.grand, 1000);
});

test("paying more than the balance shows the extra", () => {
  assert.equal(sum(out.over), 650);
  assert.ok(out.over.some((line) => line.description === "Paid in advance for later bills" && line.amount === 50));
});

test("tax added on the bill is worked out on the whole bill", () => {
  assert.deepEqual(out.taxed, { due: 1180, partPaid: 400, balance: 780, covered: false });
  assert.equal(out.taxedView.kind, "full");
  assert.equal(out.taxedView.tax.grand, 1180);
});

test("a bill covered by part payments is not cut off when a promise ends, and an unpaid one is", () => {
  assert.deepEqual(out.covered, { due: 1000, partPaid: 1000, balance: 0, covered: true });
  assert.equal(out.coveredStatus, "active");
  assert.equal(out.owingStatus, "disconnected");
});

test("after a full payment the next bill starts clean", () => {
  assert.equal(out.nextBill.partPaid, 0);
  assert.equal(out.nextBill.balance, 1000);
});
