import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const at = (name) => fileURLToPath(new URL(name, import.meta.url));
let dir;
let out;

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-linenames-"));
  const args = ["--no-warnings", "--experimental-strip-types", "--import", new URL("./resolve-alias.mjs", import.meta.url).href, at("./line-names-run.mjs")];
  out = JSON.parse(execFileSync(process.execPath, args, { cwd: dir, env: { ...process.env, NODE_ENV: "development" }, encoding: "utf8" }).trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("the import template has a PPPoE username", () => {
  assert.equal(out.template, "arjun.mehta");
});

test("blank or equal cells change nothing", () => {
  assert.deepEqual([out.blank.errors, out.blank.update.changed, out.blank.update.kept], [[], [], []]);
  assert.deepEqual([out.sameRow.changed, out.sameRow.kept], [[], []]);
});

test("contact details and the username change, billing and reminder settings do not", () => {
  assert.deepEqual(out.change, {
    errors: [],
    changed: ["Mobile 9820091104 to 9820091105", "PPPoE username arjun.m added"],
    kept: ["payment reminder", "disconnect on non pay", "renewal date", "notes"],
  });
  assert.deepEqual(out.saved, { name: true, mobile: "9820091105", line_name: "arjun.m", reminders: 1, disconnect_unpaid: 1, notes: "Ring twice", renew_date: "2027-01-31" });
});

test("wrong values and a username someone else has are refused", () => {
  assert.equal(out.bad.length, 3);
  assert.match(out.taken[0], /taken\.one is already on /);
  assert.deepEqual(out.owner, [true, null, null]);
});

test("subscribers without a username are counted and listed", () => {
  const [counted, listed, all] = out.missing;
  assert.equal(counted, listed);
  assert.equal(counted, all - 3);
});

test("a line without a username is not marked off while a router is connected", () => {
  const [result, status, why, heard] = out.noName;
  assert.deepEqual([result, status, heard], [{ cut: 0, failed: 0 }, "active", 0]);
  assert.match(why, /No PPPoE username/);
  assert.deepEqual(out.named, [{ cut: 1, failed: 0 }, "disconnected", true]);
  assert.deepEqual(out.noBox, [1, "disconnected"]);
});
