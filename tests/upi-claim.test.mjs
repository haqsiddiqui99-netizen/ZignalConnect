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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-upi-"));
  const args = ["--experimental-strip-types", "--no-warnings", "--import", new URL("./resolve-alias.mjs", import.meta.url).href];
  const text = execFileSync(process.execPath, [...args, fileURLToPath(new URL("./upi-claim-run.mjs", import.meta.url))], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: "development" },
    encoding: "utf8",
  });
  out = JSON.parse(text.trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const picked = ({ gap, kind, left, moved, total, status, linked }) => ({ gap, kind, left, moved, total, status, linked });
const closed = { gap: 0, kind: "full", left: 0, moved: true, status: "confirmed", linked: true };

test("an unchanged bill closes as before, with or without a promo", () => {
  assert.deepEqual(picked(out.same), { ...closed, total: 1000 });
  assert.deepEqual(picked(out.promo), { ...closed, total: 900 });
  assert.deepEqual(picked(out.afterPart), { ...closed, total: 600 });
});

test("a bill that grew stays open for the rest", () => {
  assert.deepEqual(picked(out.grew), { gap: 1500, kind: "partial", left: 1500, moved: false, total: 1000, status: "confirmed", linked: true });
  assert.equal(out.grew.routerBilled, 0);
  assert.deepEqual(out.rest, { balance: 1500, partPaid: 1000 });
});

test("the promo still counts when the bill grew", () => {
  assert.deepEqual([out.promoGrew.gap, out.promoGrew.left, out.promoGrew.kind], [1500, 1500, "partial"]);
  assert.equal(out.cancelled, true);
  assert.equal(out.taxed.kind, "partial");
  assert.ok(Math.abs(out.taxed.left - out.taxed.gap) <= 1, `${out.taxed.left} and ${out.taxed.gap}`);
});

test("money above the bill is recorded and shown as extra", () => {
  assert.deepEqual(picked(out.lower), { ...closed, gap: -400, total: 1000 });
  assert.match(out.lower.note, /₹400 more than the bill/);
  assert.doesNotMatch(out.same.note, /more than/);
  assert.deepEqual(picked(out.alreadyPaid), { ...closed, gap: -1000, total: 1000 });
});

test("a bill renewed since is flagged", () => {
  assert.equal(out.renewed, true);
});
