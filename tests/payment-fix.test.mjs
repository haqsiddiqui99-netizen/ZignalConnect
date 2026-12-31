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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-payment-fix-"));
  const printed = execFileSync(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", "--import", new URL("./resolve-alias.mjs", import.meta.url).href, fileURLToPath(new URL("./payment-fix-run.mjs", import.meta.url))],
    { cwd: dir, env: { ...process.env, NODE_ENV: "development" }, encoding: "utf8" },
  );
  out = JSON.parse(printed.trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("lowering a payment asks about the rest before anything is saved", () => {
  assert.deepEqual(out.closed, [out.next, 500, 0, 500]);
  assert.deepEqual(out.asks, { ok: false, error: "The bill needed ₹600. Choose what happens to the other ₹550." });
  assert.deepEqual(out.untouched, out.closed);
  assert.deepEqual(out.form, { needed: 600, way: "reopen", later: 0 });
});

test("when the rest is still due, the bill opens again with a part payment, and the line stays on", () => {
  assert.deepEqual(out.reopen, [true, [out.due, 600, 50, 550], "partial", 0]);
  assert.deepEqual(out.part, [50, true]);
  assert.deepEqual(out.cut, ["active", "disconnected"]);
  assert.deepEqual(out.paidAgain, [out.next, 500, 0, 500]);
});

test("when the rest is waived, the bill stays closed and the receipt adds up", () => {
  assert.deepEqual(out.waived, [true, [out.next, 500, 0, 500], [300, 300, 300]]);
  assert.deepEqual(out.raised, [true, [out.next, 500, 0, 500], [500, 500, 500]]);
  assert.deepEqual(out.over, [true, 200, [out.next, 500, 200, 300]]);
});

test("GST follows the money that came in", () => {
  const half = [{ rate: 18, cgst: 22.5, sgst: 22.5 }];
  assert.deepEqual(out.taxed, [[out.due, 590, 295, 295], half]);
  assert.deepEqual(out.taxedWaived, { subtotal: 250, taxes: half, grand: 295 });
});

test("the rest of an older payment goes on the open bill, once, for exactly that much", () => {
  assert.deepEqual(out.older, {
    result: [true, [out.later, 910, 0, 910], [90, 90]],
    again: [true, [out.later, 810, 0, 810], 1],
    back: [true, [out.later, 500, 0, 500], 0],
    more: false,
    billed: false,
  });
  assert.deepEqual(out.olderTaxed.result, [true, [out.later, 1090, 0, 1090], [90, 90]]);
  assert.deepEqual(out.olderTaxed.back, [true, [out.later, 590, 0, 590], 0]);
});

test("a part payment on a closed bill is asked about too, and never charged twice", () => {
  assert.deepEqual(out.partClosed, [false, true, [out.next, 650, 0, 650]]);
  assert.deepEqual(out.partOpen, [true, [out.due, 500, 50, 450], 0]);
  assert.deepEqual(out.partFree, [true, [out.due, 500, 20, 480], 20]);
});

test("money recorded later counts toward the bill that opens again", () => {
  assert.deepEqual(out.laterMoney, [100, true, [out.due, 500, 150, 350]]);
});

test("a final bill opens again, and the line stays off", () => {
  assert.deepEqual(out.final, [true, 1, 0, "disconnected"]);
  assert.equal(out.history, true);
});
