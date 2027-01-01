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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-states-"));
  const args = ["--experimental-strip-types", "--no-warnings", "--import", new URL("./resolve-alias.mjs", import.meta.url).href];
  const text = execFileSync(process.execPath, [...args, fileURLToPath(new URL("./states-run.mjs", import.meta.url))], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: "development" },
    encoding: "utf8",
  });
  out = JSON.parse(text.trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("a missing state is filled in from the PIN code, and a state that is set stays", () => {
  assert.deepEqual(out.shared, [
    [{ filled: 2, unknown: 0, failed: 0 }, ["400001"]],
    [["Maharashtra", "India"], ["Maharashtra", "India"], ["Gujarat", "India"], ["", "Nepal"]],
  ]);
  assert.deepEqual(out.again[1], []);
  assert.equal(out.once, 1);
});

test("other spellings of a state are understood", () => {
  assert.deepEqual(out.names, ["Puducherry", "Andaman and Nicobar Islands", "Jammu and Kashmir", "Chhattisgarh", "", true]);
});

test("an unknown PIN code is left alone for a month", () => {
  assert.deepEqual(out.unknown, [[{ filled: 1, unknown: 1, failed: 0 }, ["400999", "700001"]], "", "West Bengal"]);
  assert.deepEqual(out.hourLater, []);
  assert.deepEqual(out.monthLater, ["400999"]);
});

test("when the directory is down, the next run goes on", () => {
  assert.deepEqual(out.down, [[{ filled: 0, unknown: 0, failed: 3 }, ["110001", "110002", "110003"]], ""]);
  assert.deepEqual(out.up, [{ filled: 5, unknown: 0, failed: 0 }, true]);
});

test("the import file has a state", () => {
  assert.deepEqual(out.template, ["Maharashtra", "Residential", "arjun.mehta"]);
  assert.deepEqual(out.typed, [["State Odisha added"], [], 1]);
  assert.equal(out.saved, "Odisha");
});
