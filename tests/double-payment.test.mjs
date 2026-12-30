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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-double-"));
  const args = ["--experimental-strip-types", "--no-warnings", "--import", new URL("./resolve-alias.mjs", import.meta.url).href];
  const text = execFileSync(process.execPath, [...args, fileURLToPath(new URL("./double-payment-run.mjs", import.meta.url))], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: "development" },
    encoding: "utf8",
  });
  out = JSON.parse(text.trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("the same amount today or yesterday is asked about", () => {
  assert.match(out.same.text, /already has a payment of ₹500 by Cash, .* · 10:30 \(Recorded by Priya\)/);
  assert.match(out.yesterday.text, /₹700 by Cash/);
  assert.doesNotMatch(out.yesterday.text, /00:00/);
});

test("an older payment, another subscriber's, another amount and a cancelled one are not", () => {
  assert.deepEqual([out.none, out.otherAmount, out.samePage, out.rejected], [null, null, null, null]);
  assert.deepEqual(out.cancelled, [true, null]);
});

test("the answer holds only for the payment that was shown", () => {
  assert.equal(out.same.token, out.again.token);
  assert.notEqual(out.same.token, out.third.token);
});

test("a bill closed since the page opened, and a waiting UPI payment, are asked about", () => {
  assert.match(out.moved.text, /renewal date changed/);
  assert.match(out.claim.text, /₹999 \(reference 123456789012\) is waiting/);
});
