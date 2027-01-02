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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-several-"));
  const args = ["--experimental-strip-types", "--no-warnings", "--import", new URL("./resolve-alias.mjs", import.meta.url).href];
  const text = execFileSync(process.execPath, [...args, fileURLToPath(new URL("./several-bills-run.mjs", import.meta.url))], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: "development" },
    encoding: "utf8",
  });
  out = JSON.parse(text.trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("one receipt is for every bill that was due", () => {
  assert.equal(out.owed, 3000);
  assert.deepEqual([out.all.title, out.all.number.slice(-5), out.all.total, out.all.amounts, out.all.adds], ["Payment receipt", "00001", 3000, [1000, 1000, 1000], true]);
  assert.equal(out.names, 3);
  assert.doesNotMatch(out.all.last, /advance/i);
  assert.equal(out.due, true);
  const [from, to] = out.period.split(" to ").map((day) => new Date(day));
  assert.equal((to.getFullYear() - from.getFullYear()) * 12 + to.getMonth() - from.getMonth(), 3);
});

test("a bill paid with money received earlier uses no receipt number, and names the receipt", () => {
  assert.deepEqual(out.linked, [["", true], ["", true]]);
  assert.deepEqual([out.bill.title, out.bill.number, out.bill.amounts, out.bill.total], ["Paid bill", "Not a payment receipt", [1000, -1000], 0]);
  assert.match(out.bill.reference, /^receipt SR\/\d\d-\d\d\/00001$/);
  assert.match(out.nextNumber, /00002$/);
  assert.equal(out.two[0], true);
  assert.match(out.two[1], /^receipts SR\/.*00001, SR\/.*00002$/);
});

test("the rest is called an advance only when no bill is waiting for it", () => {
  assert.deepEqual(out.half.amounts, [1000, 500]);
  assert.match(out.half.last, /^Part payment for the bill due \d/);
  assert.equal(out.halfThen.adds, true);
  assert.deepEqual(out.ahead.amounts, [1000, 1000, 1000]);
  assert.equal(out.ahead.last, "Paid in advance for later bills");
  assert.deepEqual(out.aheadLater[0], [1000, 1000, 1000]);
  assert.match(out.aheadLater[1], /00001$/);
  assert.equal(out.afterPart.total, 2600);
  assert.equal(out.afterPart.adds, true);
  assert.match(out.afterPart.last, /^Balance of ₹3,000 bill, after ₹400 received earlier/);
});

test("GST is for all the bills together", () => {
  assert.deepEqual([out.taxed.total, out.taxed.adds, out.taxed.taxable, out.taxed.taxes], [3540, true, 3000, [{ rate: 18, cgst: 270, sgst: 270 }]]);
  // It is on the receipt for the money, so not on the bill that money paid as well.
  assert.deepEqual([out.taxedBill.amounts, out.taxedBill.total, out.taxedBill.taxes], [[1000, 180, -1180], 0, []]);
});

test("cancelling and correcting keep the receipt whole", () => {
  assert.deepEqual(out.cancel, [true, "Cancelled", [1000, 1000, 1000], true, 3000]);
  assert.deepEqual(out.corrected, [[1000, 1000, 1000], "UPI"]);
});

test("receipts from before stay as they were", () => {
  assert.deepEqual(out.old, ["Paid in advance for later bills", "Payment receipt", "SR/26-27/00099", 0]);
  assert.deepEqual(out.oldNext, [true, "Paid bill"]);
});
