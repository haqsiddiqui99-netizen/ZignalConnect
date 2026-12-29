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
const hash = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
let dir;
let file;
let found;

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-upicheck-"));
  node("--experimental-strip-types", "--import", new URL("./resolve-alias.mjs", import.meta.url).href, at("./upi-check-run.mjs"));
  file = path.join(dir, "data", "lumen.db");
  const was = hash(file);
  const text = node(at("../scripts/upi-check.mjs"), file);
  assert.equal(hash(file), was, "the file was changed");
  found = (utr) => text.split("\n\n").filter((part) => part.includes(utr));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("a charge added after the subscriber paid is found, with its tax", () => {
  for (const [utr, name, amount] of [["100000000002", "Router", "₹1,180"], ["100000000003", "Cable", "₹236"]]) {
    assert.equal(found(utr).length, 1, utr);
    assert.match(found(utr)[0], new RegExp(`${name} was never billed\\nAmount: ${amount}\\nHow sure: Certain`));
  }
  assert.match(found("100000000008").join(), /₹826/);
  assert.equal(found("100000000008").length, 1);
});

test("without any history, a charge on no receipt is still found", () => {
  assert.equal(found("100000000004").length, 1);
  assert.match(found("100000000004")[0], /Visit is on no receipt[^]*₹354[^]*Likely/);
});

test("a new price and money paid twice are listed", () => {
  assert.match(found("100000000005")[0], /Amount ₹1,000 to ₹1,500[^]*Look at it/);
  assert.match(found("100000000006")[0], /Also paid ₹400 another way/);
});

test("correct payments, and ones confirmed after the fix, are not listed", () => {
  assert.deepEqual([found("100000000001"), found("100000000007")], [[], []]);
});

test("a downloaded backup works, and no copy of it is left behind", () => {
  const packed = path.join(dir, "daily.db.gz");
  fs.writeFileSync(packed, zlib.gzipSync(fs.readFileSync(file)));
  assert.match(node(at("../scripts/upi-check.mjs"), packed), /from 8 confirmed UPI payments/);
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.startsWith("zignal-check")), []);
});
