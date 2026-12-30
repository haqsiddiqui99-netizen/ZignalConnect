import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const at = (name) => fileURLToPath(new URL(name, import.meta.url));
const node = (...args) => execFileSync(process.execPath, ["--no-warnings", ...args], { cwd: dir, env: { ...process.env, NODE_ENV: "development", TMP: dir, TEMP: dir, TMPDIR: dir }, encoding: "utf8" });
let dir;
let out;

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-promise-"));
  out = JSON.parse(node("--experimental-strip-types", "--import", new URL("./resolve-alias.mjs", import.meta.url).href, at("./missed-promise-run.mjs")).trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("nobody is cut at night for a missed promise", () => {
  assert.deepEqual(out.night, [{ cut: 0, failed: 0 }, ["active", true], { cut: 0, failed: 0 }, ["active", true]]);
});

test("a line is not marked off while its router does not answer", () => {
  const [result, state, why, history] = out.off;
  assert.deepEqual([result, state, history], [{ cut: 0, failed: 1 }, ["active", true], 0]);
  assert.match(why, /did not change/);
  assert.equal(out.row.cutFailed, why);
  assert.equal(out.row.promised, false);
  assert.equal(out.row.cutsOff, true);
});

test("a UPI payment waiting to be checked holds the cut", () => {
  assert.deepEqual(out.claimed, [{ cut: 0, failed: 0 }, ["active", true], ""]);
});

test("it is tried again, and marked off once the router has done it", () => {
  assert.deepEqual(out.on, [{ cut: 1, failed: 0 }, ["disconnected", false], "", "Promise to pay missed"]);
  assert.equal(out.told, true);
  assert.deepEqual(out.again, { cut: 0, failed: 0 });
  assert.deepEqual(out.turnedOn, [{ cut: 0, failed: 0 }, ["active", false]]);
});

test("only an unpaid line that is due and on is cut", () => {
  assert.equal(out.whoCut.cut, 1);
  assert.deepEqual(out.who, {
    notAsked: ["active", false],
    wasDown: ["disconnected", false],
    covered: ["active", false],
    lastDay: ["active", true],
    paused: ["suspended", false],
    moved: ["active", false],
    claimed: ["active", true],
  });
});

test("a promise saved during the cut turns the line back on", () => {
  assert.deepEqual(out.renewed, [{ cut: 0, failed: 0 }, ["active", true], ["=disabled=yes", "=disabled=no"]]);
});

test("a dead router is not tried for every line, and each line says why it is on", () => {
  assert.deepEqual(out.many, [{ cut: 0, failed: 5 }, 2, true]);
});

test("the check lists only lines the old version marked off, and changes nothing", () => {
  const file = path.join(dir, "data", "lumen.db");
  const hash = () => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const was = hash();
  const text = node(at("../scripts/missed-promise-check.mjs"), file);
  assert.match(text, /PPPoE username: old-cut[^]*\n1 line to compare/);
  assert.equal(hash(), was);
  const packed = path.join(dir, "daily.db.gz");
  fs.writeFileSync(packed, zlib.gzipSync(fs.readFileSync(file)));
  assert.equal(node(at("../scripts/missed-promise-check.mjs"), packed), text);
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.startsWith("zignal-check")), []);
});
