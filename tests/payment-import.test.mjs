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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-payment-import-"));
  const args = ["--experimental-strip-types", "--no-warnings", "--import", new URL("./resolve-alias.mjs", import.meta.url).href];
  const text = execFileSync(process.execPath, [...args, fileURLToPath(new URL("./payment-import-run.mjs", import.meta.url))], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: "development" },
    encoding: "utf8",
  });
  out = JSON.parse(text.trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("rows with no problem are recorded straight away, and only once", () => {
  const [counts, paid, partKind, moved, stayed] = out.clean;
  assert.deepEqual(counts, { imported: 2, confirmed: 0, held: 0, skipped: 0, issues: [] });
  assert.deepEqual([paid.length, paid[0].reference, paid[0].kind, partKind, moved, stayed], [1, "T1", "full", "partial", true, true]);
  assert.deepEqual([out.again.imported, out.again.held, out.again.skipped], [0, 0, 2]);
  assert.match(out.again.issues[0], /already recorded/);
});

test("a date in the future is refused, and one over a year old is asked about", () => {
  const [counts, paid, held] = out.future;
  assert.deepEqual([counts.skipped, paid, held], [2, 0, 0]);
  assert.match(counts.issues[1], /31 Dec 2062, is in the future/);
  assert.deepEqual(out.edge.slice(0, 2), [1, 1]);
  assert.match(out.edge[2][0], /more than a year ago/);
});

test("money already recorded by hand is held, not recorded again", () => {
  // Typed in up to 27 days after the bank received it. The next monthly payment is not the same money.
  assert.deepEqual(out.window, [0, 1, 1, 1, 1, 1, 0]);
  const [counts, reasons, paid, stayed] = out.repeat;
  assert.deepEqual([counts.imported, counts.held, paid, stayed], [0, 1, 1, true]);
  assert.match(reasons[0], /already has a payment of ₹1,000 by UPI, .* · 18:00 \(GPay\)/);
  assert.match(out.repeatAgain.issues[0], /already waiting for your answer/);
});

test("a held row is recorded once, by its own desk, for the reasons that were shown", () => {
  assert.match(out.stale.error, /Something changed/);
  assert.equal(out.otherDesk.ok, false);
  assert.deepEqual(out.record, [true, 2, true, 0, false]);
  assert.match(out.usedSince.error, /X1 is already recorded/);
});

test("skipping records nothing, and Skip all leaves rows that came later", () => {
  assert.deepEqual(out.skip, [1, 0, 1, ["B3", "B4"], 1]);
});

test("more than the amount due is asked about", () => {
  assert.match(out.extra[0][0], /amount due is ₹1,000\. ₹9,000 is extra/);
});

test("a waiting UPI payment with the same reference and amount is confirmed", () => {
  const [counts, claim, days, moved] = out.claim;
  assert.deepEqual([counts.imported, counts.confirmed, counts.held], [1, 1, 0]);
  assert.deepEqual([claim, days, moved], [{ status: "confirmed", linked: 1 }, [true], true]);
});

test("a waiting UPI payment that does not match is asked about", () => {
  assert.match(out.claimAmount[0][0], /reported ₹1,000 with this reference, but the file says ₹900/);
  assert.deepEqual(out.claimAmount.slice(1), [true, { status: "confirmed", linked: 1 }, [900]]);
  assert.match(out.claimOther[0][0][0], /reported this same UPI reference/);
  assert.match(out.claimOther[0][1][0], /waiting on the Overview screen/);
  assert.equal(out.claimOther[1].status, "pending");
  assert.match(out.claimRenewed[0][0], /renewed after/);
  assert.equal(out.claimRenewed[1].status, "pending");
});

test("a line is not cut while its payment waits for a check", () => {
  assert.deepEqual(out.due, [[false, false], [true, true]]);
  assert.deepEqual(out.cut, ["active", "disconnected"]);
});

test("the check script finds old mistakes and stays quiet without any", () => {
  assert.match(out.script, /1 with a date in the future/);
  assert.match(out.script, /1 that may be the same money twice/);
  assert.match(out.script, /1 UPI payment still waiting/);
  assert.match(out.scriptClean, /^Nothing found\./);
});
