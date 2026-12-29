import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const at = (name) => fileURLToPath(new URL(name, import.meta.url));
const hook = new URL("./resolve-alias.mjs", import.meta.url).href;
const node = (args, env = {}) =>
  execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", hook, ...args], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: "development", ...env },
    encoding: "utf8",
  });
let dir;
let out;

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-safety-"));
  out = JSON.parse(node([at("./desk-safety-run.mjs")]).trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("an unpaid line is cut the morning after, in office hours", () => {
  assert.deepEqual([out.night.cut, out.evening.cut, out.morning.cut], [0, 0, 2]);
  assert.deepEqual(out.states, {
    plain: "disconnected",
    off: "active",
    dueToday: "active",
    promised: "active",
    claimed: "active",
    paused: "suspended",
    partly: "disconnected",
    paid: "active",
  });
  assert.equal(out.cutHistory.changed_by, "Automatic");
  assert.equal(out.cutHistory.fields[0].to, "Disconnect");
});

test("a line turned back on is not cut again until the next bill", () => {
  assert.equal(out.backOn, "active");
  assert.equal(out.nextBill, "disconnected");
});

test("a line stays active when its router does not answer", () => {
  assert.deepEqual(out.routerDown, { cut: 0, failed: 1, status: "active" });
});

test("bills already overdue at the upgrade are left alone", () => {
  const file = path.join(dir, "data", "lumen.db");
  const db = new DatabaseSync(file);
  db.exec("UPDATE customers SET renew_date = '2020-01-01' WHERE id = 1; UPDATE customers SET renew_date = '2099-01-01' WHERE id = 2; ALTER TABLE customers DROP COLUMN cut_for");
  db.close();
  node([at("./open-db.mjs")]);
  const after = new DatabaseSync(file);
  assert.deepEqual(after.prepare("SELECT cut_for FROM customers WHERE id IN (1, 2) ORDER BY id").all().map((row) => row.cut_for), ["2020-01-01", ""]);
  after.close();
});

test("cancelling the closing payment opens the bill exactly as it was", () => {
  assert.equal(out.before.bill.total, 1570);
  assert.notDeepEqual(out.closed, out.before);
  assert.equal(out.oldRefused.ok, false);
  assert.equal(out.reopened.reopened, true);
  assert.deepEqual(out.afterCancel.bill, { total: 1570, balance: 990, partPaid: 580 });
  assert.equal(out.partCancelled.ok, true);
  assert.deepEqual(out.restored, out.before);
});

test("a cancelled payment keeps its receipt and its history", () => {
  assert.equal(out.receipt.status, "Cancelled");
  assert.equal(out.receipt.total, 1000);
  assert.equal(out.otherDesk, null);
  assert.deepEqual(out.paymentHistory[0], ["R570", "removed", "Priya"]);
  assert.equal(out.paymentHistory.length, 3);
  assert.equal(out.newId, true);
});

test("a payment that cannot be undone safely is refused", () => {
  assert.match(out.movedRefused.error, /renewal date was changed/);
  assert.equal(out.noUndoRefused.ok, false);
});

test("a part payment's receipt uses the plan's own tax rate", () => {
  assert.deepEqual(out.part, { line: 500, taxes: [{ rate: 12, cgst: 30, sgst: 30 }], taxable: 500, total: 560 });
  assert.deepEqual(out.partCorrected, { line: 250, taxes: [{ rate: 12, cgst: 15, sgst: 15 }], taxable: 250, total: 280 });
  assert.equal(out.partBefore.taxes, undefined);
});

test("sign-in codes match the standard and work once", () => {
  assert.deepEqual(out.rfc, [true, true, true]);
  assert.equal(out.rfcLate, 0);
  assert.deepEqual([out.offAtFirst, out.sameSecret, out.wrong, out.confirmed, out.on, out.usedAgain], [false, true, false, true, true, false]);
  assert.deepEqual(out.recovery, [true, false, false]);
  assert.equal(out.sealed, true);
});

test("dates are India's whatever clock the server uses", () => {
  const code = `
    const f = await import(${JSON.stringify(new URL("../lib/format.ts", import.meta.url).href)});
    const late = Date.parse("2026-12-31T19:00:00Z");
    Date.now = () => late;
    console.log(JSON.stringify([f.nowStamp(), f.todayISO(), f.daysUntil("2027-01-04"), f.greeting(), f.stampMillis("2027-01-01 00:30") === late, f.addMonths("2027-01-31", 1)]));`;
  for (const TZ of ["UTC", "Asia/Kolkata", "America/New_York"]) {
    assert.deepEqual(JSON.parse(node(["--input-type=module", "-e", code], { TZ })), ["2027-01-01 00:30", "2027-01-01", 3, "Good morning", true, "2027-02-28"], TZ);
  }
});

test("the reset script turns the admin's sign-in code off", () => {
  const file = path.join(dir, "data", "lumen.db");
  node([at("../scripts/reset-admin-code.mjs"), file]);
  const db = new DatabaseSync(file);
  assert.equal(db.prepare("SELECT totp_secret FROM platform_admins").get().totp_secret, "");
  db.close();
});
