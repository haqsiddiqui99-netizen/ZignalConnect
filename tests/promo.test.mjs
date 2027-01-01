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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-promo-"));
  const args = ["--experimental-strip-types", "--no-warnings", "--import", new URL("./resolve-alias.mjs", import.meta.url).href];
  const text = execFileSync(process.execPath, [...args, fileURLToPath(new URL("./promo-run.mjs", import.meta.url))], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: "development" },
    encoding: "utf8",
  });
  out = JSON.parse(text.trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const UNKNOWN = "That promo code is not on this connection.";
const ELSEWHERE = (name) => `${name} is for a plan or charge that is not on this bill.`;
const USED = (name) => `You have already used ${name}. Each code works once.`;

test("only a discount the ISP opened to subscribers works as a code", () => {
  assert.equal(out.startsOff, 0);
  assert.equal(out.plain["Old one"], UNKNOWN);
  assert.equal(out.plain.Staff, UNKNOWN);
  assert.equal(out.plain.Nothing, UNKNOWN);
  assert.equal(out.plain.Half, 500);
  assert.equal(out.plain[" hALF "], 500);
});

test("a code takes off only what it is for", () => {
  assert.equal(out.plain.Mine, 100);
  assert.equal(out.plain.Other, ELSEWHERE("Other"));
  assert.equal(out.plain.Router, ELSEWHERE("Router"));
  assert.deepEqual(out.withRouter, [300, 650, 100]);
  assert.equal(out.withPlan, 200);
  assert.deepEqual(out.taxed, [1180, 100, 590]);
  assert.equal(out.partPaid, 200);
});

test("each subscriber can use a code once", () => {
  assert.equal(out.waiting, USED("Half"));
  assert.equal(out.rejected, 500);
  assert.deepEqual(out.closed, ["full", true]);
  assert.equal(out.nextBill, USED("Half"));
  assert.equal(out.renamed, USED("Diwali"));
  assert.deepEqual(out.cancelled, [true, 500]);
  assert.equal(out.fromBefore, USED("Half"));
  assert.equal(out.whole, 1000);
  assert.equal(out.wholeAgain, USED("Free"));
  assert.equal(out.onAccount, "Half is already on your account.");
  assert.equal(out.hadIt, USED("Half"));
});

test("the desk sees what was owed and what the promo took off", () => {
  assert.deepEqual(out.screen, { owed: 1000, promo: 500, gap: 0 });
});
