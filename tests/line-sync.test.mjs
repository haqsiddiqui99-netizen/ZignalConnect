import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const at = (name) => fileURLToPath(new URL(name, import.meta.url));
const none = { done: 0, failed: 0, detail: "" };
let dir;
let out;

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-linesync-"));
  const args = ["--no-warnings", "--experimental-strip-types", "--import", new URL("./resolve-alias.mjs", import.meta.url).href, at("./line-sync-run.mjs")];
  out = JSON.parse(execFileSync(process.execPath, args, { cwd: dir, env: { ...process.env, NODE_ENV: "development" }, encoding: "utf8" }).trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("a line the router did not turn on is remembered", () => {
  assert.deepEqual(out.missed, ["error", true, [true]]);
  assert.deepEqual([out.stillOff.done, out.stillOff.failed], [0, 1]);
});

test("it is tried again until the router accepts, and then left alone", () => {
  assert.deepEqual(out.retried, [{ done: 1, failed: 0, detail: "" }, "", "=disabled=no", 0]);
  assert.deepEqual(out.nothingLeft, [none, 0]);
});

test("a line turned off by hand is tried again too, for that desk and subscriber only", () => {
  assert.deepEqual(out.offByHand, [none, none, { done: 1, failed: 0, detail: "" }, "=disabled=yes", false]);
});

test("a status changed during a retry is the one the router ends with", () => {
  assert.deepEqual(out.changed, [["=disabled=no", "=disabled=yes"], ""]);
});

test("a line about to be cut is not turned on first", () => {
  assert.deepEqual(out.aboutToCut, [none, 0, 0]);
  assert.deepEqual(out.cut, ["disconnected", "", "", "=disabled=yes"]);
});

test("a dead router is not tried for every line", () => {
  assert.deepEqual(out.many, [0, 5, 3]);
});

test("no network box or a closed ISP means nothing to do", () => {
  assert.deepEqual(out.noBox, [0, 0, ""]);
  assert.deepEqual(out.closed, [none, 0]);
});
