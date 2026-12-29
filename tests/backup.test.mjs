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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-backup-"));
  const args = ["--experimental-strip-types", "--no-warnings", "--import", new URL("./resolve-alias.mjs", import.meta.url).href];
  const text = execFileSync(process.execPath, [...args, fileURLToPath(new URL("./backup-run.mjs", import.meta.url))], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: "development" },
    encoding: "utf8",
  });
  out = JSON.parse(text.trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("a copy is made once a day, and before an update changes the database", () => {
  assert.deepEqual([out.fresh, out.updated, out.sameVersion, out.daily], [[], ["update"], ["update"], 1]);
  assert.equal(out.same, true);
});

test("only backup files can be downloaded", () => {
  assert.deepEqual(out.badNames, [null, null, null]);
});

test("copies go to the bucket, and a failed one is sent later", () => {
  assert.equal(out.plainHttp, false);
  assert.match(out.refused, /403 \(AccessDenied\)/);
  assert.deepEqual([out.notSent, out.sent, out.sameBytes, out.manual], [false, true, true, true]);
});

test("requests are signed the way S3 expects", () => {
  assert.equal(out.signature, "fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543");
});

test("a damaged or missing backup changes nothing", () => {
  assert.equal(out.damaged.ok, false);
  assert.match(out.damaged.text, /Nothing was changed/);
  assert.deepEqual([out.missing, out.nothingWaiting], [false, true]);
});

test("a restore takes effect at the next start and keeps the replaced database", () => {
  assert.equal(out.ready.ok, true);
  assert.deepEqual([out.beforeRestart, out.restored, out.replaced, out.usedUp], ["After", "Before", "After", true]);
});

test("the bucket copy brings everything back after the volume is lost", () => {
  assert.deepEqual([out.listed, out.fromBucket], [true, "Before"]);
});

test("the last 14 daily copies are kept", () => {
  assert.deepEqual(out.kept, [14, 1, "2027-02-20"]);
  assert.deepEqual(out.leftovers, []);
});
