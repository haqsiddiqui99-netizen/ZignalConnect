import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const at = (name) => fileURLToPath(new URL(name, import.meta.url));
let dir;
let out;
const node = (...args) => execFileSync(process.execPath, ["--no-warnings", ...args], { cwd: dir, env: { ...process.env, NODE_ENV: "development" }, encoding: "utf8" });

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-advance-"));
  const text = node("--experimental-strip-types", "--import", new URL("./resolve-alias.mjs", import.meta.url).href, at("./advance-run.mjs"));
  out = JSON.parse(text.trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const sum = (lines) => lines.reduce((total, line) => total + line.amount, 0);
const taxOf = (taxes) => Math.round(taxes.reduce((total, tax) => total + tax.cgst + tax.sgst, 0));

test("money above the bill waits for the next bills, and is on the receipt", () => {
  assert.deepEqual(out.after, { due: 1000, partPaid: 2000, balance: 0, ahead: 1000, covered: true });
  assert.equal(out.receipt.total, 3000);
  assert.ok(out.receipt.lines.some((line) => line.description === "Paid in advance for later bills" && line.amount === 2000));
});

test("each covered bill closes by itself on its due date, until the money is used up", () => {
  assert.equal(out.early, 0);
  assert.deepEqual(out.closedOn, [[1, 0, "Advance", out.months[1], 0], [1, 0, "Advance", out.months[2], 1000]]);
  assert.deepEqual(out.none, [0, { due: 1000, partPaid: 0, balance: 1000, ahead: 0, covered: false }]);
  assert.equal(out.creditReceipt.total, 0);
  assert.deepEqual(out.creditReceipt.lines.map((line) => line.amount), [1000, -1000]);
  assert.match(out.creditReceipt.lines[1].description, /^Already paid, receipt SR/);
  assert.equal(out.creditInvoice.tax.grand, 1000);
});

test("cancelling the payment opens every bill it paid", () => {
  assert.deepEqual(out.cancel, { ok: true, reopened: true, renewDate: out.today });
  assert.deepEqual(out.afterCancel, [{ due: 1000, partPaid: 0, balance: 1000, ahead: 0, covered: false }, out.today, 0, 3]);
});

test("a covered subscriber is not reminded, not cut, and keeps the renewal day", () => {
  assert.deepEqual(out.dues, [["covered", 0]]);
  assert.deepEqual(out.cut, [0, "active"]);
  assert.equal(out.onTime, true);
  assert.deepEqual(out.catchUp, [3, true, 0]);
});

test("a smaller advance comes off the next bill", () => {
  assert.deepEqual(out.some, { due: 1000, partPaid: 400, balance: 600, ahead: 0, covered: false });
  assert.deepEqual(out.rest, ["full", 0, 0]);
  assert.equal(out.mixed[0], 300);
  assert.match(out.mixed[1][0][0], /^Balance of ₹1,000 bill, after ₹400 received earlier/);
  assert.deepEqual(out.mixed[1].map((line) => line[1]), [600, 300]);
});

test("tax is counted once, on the receipt for the money and on the invoice for the bill", () => {
  assert.equal(taxOf(out.taxed.doc.taxes), 360);
  assert.equal(taxOf(out.taxed.invoice.tax.taxes), 180);
  assert.deepEqual([out.taxed.invoice.tax.grand, out.taxed.invoice.ahead], [1180, 1180]);
  assert.equal(taxOf(out.taxedNext.doc.taxes), 0);
  assert.equal(taxOf(out.taxedNext.invoice.tax.taxes), 180);
  assert.equal(sum(out.taxed.doc.lines), 2360);
});

test("correcting the amount corrects the advance, unless a later bill has used it", () => {
  assert.deepEqual(out.fixed, [[true, 0, 1000], [false, 0, 1000], [true, 0, 800], [true, 500, 1500], [true, 2000, 3000]]);
  assert.equal(out.fixUsed, false);
  assert.equal(out.older, false);
  assert.equal(out.olderKept, 3);
});

test("a UPI payment above the bill is kept too", () => assert.equal(out.upi, 500));

test("a bill with a UPI payment waiting, or of a paused line, does not close by itself", () => {
  assert.deepEqual([out.waiting, out.paused, out.pausedByHand], [0, 0, true]);
});

test("revenue expected next month is lower by the advance", () => assert.equal(out.expected, 700));

test("extra money from before is not credited, and the check lists it", () => {
  assert.equal(out.old, 0);
  const text = node(at("../scripts/overpaid-check.mjs"), path.join(dir, "data", "lumen.db"));
  assert.match(text, /More than the bill: ₹500/);
  assert.match(text, /1 payment, ₹500 in all/);
});
