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

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-series-"));
  const args = ["--no-warnings", "--experimental-strip-types", "--import", new URL("./resolve-alias.mjs", import.meta.url).href, at("./receipt-series-run.mjs")];
  out = JSON.parse(execFileSync(process.execPath, args, { cwd: dir, env: { ...process.env, NODE_ENV: "development" }, encoding: "utf8" }).trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("each ISP has its own series, starting again on 1 April", () => {
  assert.deepEqual(out.numbers, ["SR/26-27/00001", "SR/26-27/00001", "SR/26-27/00002", "SR/27-28/00001", "SR/26-27/00003"]);
  assert.equal(out.century, "SR/99-00/00001");
  assert.equal(out.idKept, true);
  assert.equal(out.printed, "SR/26-27/00003");
});

test("a cancelled receipt keeps its number, and no number is lost or used twice", () => {
  assert.equal(out.cancelled, true);
  assert.deepEqual(out.cancelledNumber, ["SR/26-27/00003", "Cancelled"]);
  assert.equal(out.afterCancel, "SR/26-27/00004");
  assert.equal(out.afterRollback, "SR/26-27/00005");
});

test("receipts from before keep their number and their GST", () => {
  assert.deepEqual(out.old, [true, true]);
});

test("without a GSTIN the amounts stay and nothing is called GST", () => {
  assert.equal(out.plain.due, 1000);
  assert.deepEqual([out.plain.taxes, out.plain.grand, out.plain.note], [0, 1000, ""]);
  assert.equal(out.added.due, 1180);
  assert.match(out.added.last, /^18% added on /);
  assert.deepEqual([out.added.taxes, out.added.grand, out.added.note], [0, 1180, ""]);
  assert.deepEqual(out.partReceipt, { taxes: [], taxable: 180, total: 180, sum: 180, gst: false, seller: "GSTIN not registered" });
  assert.deepEqual(out.fullReceipt, { taxes: [], taxable: 1000, total: 1000, sum: 1000, gst: false, seller: "GSTIN not registered" });
  assert.deepEqual(out.closed, { subtotal: 1180, taxes: [], grand: 1180 });
});

test("subscribers with tax on top are counted and listed", () => {
  assert.deepEqual(out.counted, [1, 1, 0]);
});

test("a GSTIN added later counts from then on", () => {
  assert.deepEqual(out.later, out.fullReceipt);
  assert.match(out.registered.last, /^GST 18% on /);
  assert.equal(out.registered.taxes, 1);
  assert.equal(out.registeredReceipt.taxes.length, 1);
  assert.equal(out.registeredReceipt.seller, "GSTIN 27AAAAA0000A1Z5");
  assert.deepEqual(out.valid, [false, false, true, true]);
});
