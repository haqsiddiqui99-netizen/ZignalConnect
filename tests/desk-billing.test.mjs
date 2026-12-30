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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-deskfee-"));
  const start = (...args) => {
    const flags = ["--no-warnings", "--experimental-strip-types", "--import", new URL("./resolve-alias.mjs", import.meta.url).href];
    const text = execFileSync(process.execPath, [...flags, fileURLToPath(new URL("./desk-billing-run.mjs", import.meta.url)), ...args], {
      cwd: dir,
      env: { ...process.env, NODE_ENV: "development" },
      encoding: "utf8",
    });
    return JSON.parse(text.trim().split("\n").at(-1));
  };
  const old = start("old");
  assert.equal(old.old, true);
  out = start("new", String(old.id));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("older invoices keep their amounts, and an old online payment joins them", () => {
  assert.deepEqual(out.moved, [
    ["2026-01", 3499, true, "2026-01-31", "2026-02-28", false],
    ["2026-02", 3499, false, "2026-02-28", "2026-03-31", false],
    ["2026-05", 3499, false, "2026-05-31", "2026-06-30", false],
    ["2026-04", 34990, true, "2026-04-10", "2027-04-10", true],
  ]);
  assert.equal(out.movedText, "Ultra desk for January 2026");
  assert.equal(out.movedNext, "2027-04-10");
});

test("an invoice for days that were also paid online is only pointed out, until Zignal takes it off", () => {
  assert.deepEqual(out.movedTwice, ["2026-05"]);
  assert.equal(out.movedKept, 4);
  assert.equal(out.dropped, 0);
  assert.equal(out.droppedGone, true);
  assert.equal(out.notDouble, null);
});

test("a year paid online closes the open invoice, with a receipt and one commission", () => {
  assert.deepEqual(out.monthly, [[3499, true, true]]);
  assert.equal(out.late, true);
  assert.deepEqual([out.settled, out.again], [true, true]);
  assert.deepEqual(out.yearly, [[34990, true, "pay_1", true, true]]);
  assert.equal(out.yearlyNext, true);
  assert.deepEqual(out.yearlyDesk, ["yearly", "", "", false]);
  assert.deepEqual(out.commission, [10000]);
  assert.deepEqual(out.receipt, ["Paid", 1, 34990]);
});

test("inside a paid year only extra subscribers and staff are charged, and then the next year starts", () => {
  assert.equal(out.insideNothing, 1);
  assert.deepEqual(out.insideExtras, [[0, true, ""]]);
  assert.deepEqual(out.secondYear, [[34990, true, true]]);
});

test("a quarterly desk gets one invoice for the quarter, at the quarterly price", () => {
  assert.deepEqual(out.quarterly, [[9447, true]]);
  assert.equal(out.paidTrialOver, "");
  assert.equal(out.payTwice, false);
});

test("a desk that does not pay gets one invoice a term", () => {
  assert.deepEqual(out.unpaid, [
    ["2026-03-10", "2026-04-10"],
    ["2026-04-10", "2026-05-10"],
    ["2026-05-10", "2026-06-10"],
  ]);
  assert.equal(out.unpaidNext, "2026-06-10");
});

test("paying early never loses days", () => {
  assert.deepEqual(out.trial, [[true, true]]);
  assert.equal(out.renewed, true);
  assert.deepEqual(out.move, [true, true, "ultra"]);
  assert.equal(out.moveNext, true);
});

test("extra staff on an open invoice stays owed when the plan is paid online", () => {
  assert.deepEqual(out.extras, [
    [0, true, false, ""],
    [0, true, true, "Promo"],
  ]);
});

test("one invoice can be paid online, for the amount the ISP saw", () => {
  assert.equal(out.problemNone, "");
  assert.equal(out.problemGrown, true);
  assert.deepEqual(out.invoicePaid, [[3499, "pay_9", true]]);
  assert.equal(out.problemPaid, true);
  assert.equal(out.otherDesk, 0);
  assert.equal(out.closed, 0);
});
