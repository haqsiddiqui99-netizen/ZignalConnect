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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-welcome-"));
  const args = ["--experimental-strip-types", "--no-warnings", "--import", new URL("./resolve-alias.mjs", import.meta.url).href];
  const text = execFileSync(process.execPath, [...args, fileURLToPath(new URL("./welcome-run.mjs", import.meta.url))], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: "development" },
    encoding: "utf8",
  });
  out = JSON.parse(text.trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const nothing = { sent: 0, failed: 0 };
// Each report is [sent, on the way, missing, stopped].

test("welcome emails go out in groups, once each, with a password that works", () => {
  assert.deepEqual(out.before, [0, 120, 0, 0]);
  assert.deepEqual(out.groups, [50, 50, 20]);
  assert.deepEqual(out.each, [120, true, true, 120]);
  assert.deepEqual(out.after, [120, 0, 0, 0]);
  assert.equal(out.again, 3);
});

test("they wait until email is connected", () => {
  assert.deepEqual(out.notConnected, [nothing, [0, 1, 0, 0]]);
  assert.deepEqual(out.connected, [true, [1, 0, 0, 0]]);
});

test("a refused email is tried again", () => {
  assert.deepEqual(out.busy, [[429, 429, 200], [1, 0, 0, 0]]);
  assert.deepEqual(out.oneBad, [true, [1, 0, 1, 0], "The email was refused. Check that the address is right."]);
  assert.deepEqual(out.limit, [{ sent: 0, failed: 50 }, [0, 20, 50, 0], "The mail service is busy, or the mail account reached its sending limit."]);
  assert.deepEqual(out.hourLater, [{ sent: 70, failed: 0 }, [70, 0, 0, 0]]);
});

test("the app stops after 3 days, and Send again starts over", () => {
  // At 0, 1, 3, 7, 15, 30 and 52 hours.
  assert.deepEqual(out.stopped, [7, [0, 0, 1, 1]]);
  assert.deepEqual(out.resent, [1, { sent: 1, failed: 0 }, [1, 0, 0, 0]]);
});

test("nobody who does not need it gets one", () => {
  assert.deepEqual(out.notNeeded, [nothing, true, 0, [1, 0, 0, 0]]);
  assert.deepEqual(out.corrected, [true, [1, 0, 0, 0]]);
});
