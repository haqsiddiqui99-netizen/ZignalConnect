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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-reminder-"));
  const args = ["--experimental-strip-types", "--no-warnings", "--import", new URL("./resolve-alias.mjs", import.meta.url).href];
  const text = execFileSync(process.execPath, [...args, fileURLToPath(new URL("./reminder-email-run.mjs", import.meta.url))], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: "development", RESEND_API_KEY: "test", SMTP_FROM: "desk@example.test" },
    encoding: "utf8",
  });
  out = JSON.parse(text.trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const warning = /connection will be disconnected/;

test("nothing goes at night, or from a closed desk", () => {
  assert.deepEqual([out.night, out.closed], [{}, {}]);
});

test("only those who still owe on the day, or in 3 days, get one", () => {
  assert.deepEqual(Object.keys(out.first).sort(), ["cut", "promiseToday", "soon", "stays"]);
  assert.deepEqual(out.again, {});
});

test("a waiting UPI payment holds the email until it is rejected", () => {
  assert.deepEqual(out.rejected, ["claim"]);
});

test("a promise moves the email to the promised date", () => {
  assert.ok(out.first.promiseToday.includes(out.date));
  assert.deepEqual(Object.keys(out.promiseNear), ["promised"]);
});

test("the standard message warns only the lines that are cut", () => {
  assert.match(out.first.cut, warning);
  assert.match(out.first.promiseToday, warning);
  assert.doesNotMatch(out.first.stays, warning);
  assert.match(out.first.stays, /last day to pay ₹1,000/);
  assert.doesNotMatch(out.savedDefault, warning);
  assert.match(out.own, /Pay ₹1,000 or be disconnected\./);
});
