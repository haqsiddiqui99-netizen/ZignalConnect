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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-leaving-"));
  const printed = execFileSync(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", "--import", new URL("./resolve-alias.mjs", import.meta.url).href, fileURLToPath(new URL("./leaving-run.mjs", import.meta.url))],
    { cwd: dir, env: { ...process.env, NODE_ENV: "development" }, encoding: "utf8" },
  );
  out = JSON.parse(printed.trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("the final bill is for the days up to the last one, and the preview is what is saved", () => {
  const early = [161, "A, 4 Dec 2026 to 14 Dec 2026 = 161"];
  assert.deepEqual(out.early, [early, early]);
  const late = [935, "A, 4 Nov 2026 to 4 Dec 2026 = 500", "A, 4 Dec 2026 to 31 Dec 2026 = 435"];
  assert.deepEqual(out.late, [late, late]);
  assert.deepEqual(out.months, [2435, "A, 4 Aug 2026 to 4 Sept 2026 = 500", "A, 4 Sept 2026 to 31 Dec 2026 = 1935"]);
  assert.deepEqual(out.dueDay, [500, "A, 4 Dec 2026 to 4 Jan 2027 = 500"]);
  assert.deepEqual(out.changed, [484, "B, 4 Dec 2026 to 14 Dec 2026 = 323", "A, 14 Dec 2026 to 24 Dec 2026 = 161"]);
  assert.deepEqual(out.once, [500, "A, 4 Nov 2026 to 4 Dec 2026 = 500"]);
});

test("days the line was off are not on the final bill, and paid days are not billed again", () => {
  assert.deepEqual(out.wasOff, [{ earliest: "2026-11-04", latest: "2026-12-31", usual: "2026-12-10" }, [597, "A, 4 Nov 2026 to 4 Dec 2026 = 500", "A, 4 Dec 2026 to 10 Dec 2026 = 97"]]);
  assert.equal(out.offBefore[0], 855);
  assert.deepEqual(out.paidAhead, [{ earliest: "2026-12-31", latest: "2026-12-31", usual: "2026-12-31" }, [0], [0]]);
});

test("extra plans, charges and discounts follow the same days, and one-time items are in full", () => {
  assert.deepEqual(out.lines, [
    1158,
    "A, 4 Dec 2026 to 14 Dec 2026 = 161",
    "B, 4 Dec 2026 to 14 Dec 2026 = 97",
    "B, 4 Dec 2026 to 14 Dec 2026 = 100",
    "Router, activated 4 Jan 2026 = 700",
    "Rent, 4 Dec 2026 to 14 Dec 2026 = 100",
    "Static IP, 4 Dec 2026 to 14 Dec 2026 = 20",
    "Offer on invoice = -20",
  ]);
  assert.equal(out.percent[0], 145);
});

test("a mistake can be taken back exactly", () => {
  assert.equal(out.marked.status, "disconnected");
  assert.equal(out.marked.renew_date, "2027-01-31");
  assert.equal(out.undone, true);
  assert.equal(out.undonePaused, true);
});

test("paying the final bill closes it, and the line stays off", () => {
  assert.deepEqual(out.dues, [[[1496, "2026-12-04", "Final bill", false]], 0, 1]);
  assert.equal(out.backUnpaid, false);
  assert.equal(out.part, 1296);
  assert.deepEqual(out.paid, [[0], "disconnected", "2026-12-04", 1, [], 0]);
  assert.deepEqual(out.period, { billed_from: "2026-11-04", billed_to: "2026-12-31" });
  assert.equal(out.undoPaid, false);
  assert.deepEqual(out.cancelled, [1296, "disconnected", 0, "2026-12-31"]);
});

test("a router that was not returned can be charged after the final bill is paid", () => {
  assert.deepEqual(out.router, [[900, "Router not returned, activated 4 Jan 2026 = 900"], [[900, "2026-12-04", "Final bill", false]]]);
  assert.equal(out.routerPaid, 0);
  assert.deepEqual(out.routerBack, [[900, "Router not returned, activated 4 Jan 2026 = 900"], 1]);
});

test("somebody who comes back starts a new bill that day", () => {
  const [done, state, bill] = out.back;
  assert.equal(done, true);
  assert.deepEqual([state.status, state.renew_date, state.bill_day, state.left_on, state.left_paid], ["active", "2027-01-31", 31, "", 0]);
  assert.deepEqual(bill, [800, "A, 31 Dec 2026 to 31 Jan 2027 = 500", "B, 31 Dec 2026 to 31 Jan 2027 = 300"]);
  assert.equal(out.cancelAfterBack.ok, false);
  assert.equal(out.nextBill[0], "2027-02-28");
});

test("money paid earlier closes the final bill, and what is over is kept in view", () => {
  assert.deepEqual(out.covered, [0, 1, 39, 0]);
  assert.deepEqual(out.stays, ["disconnected", "2027-01-04"]);
});

test("a final bill that will not be paid can be written off", () => {
  assert.deepEqual(out.gaveUp, [true, [], 0, false]);
  assert.equal(out.afterGiveUp, "active");
});

test("somebody who left or is written off is not counted, but can be found", () => {
  const [now, after] = out.counts;
  assert.deepEqual(now, { customers: 1, overdue: 1, renewals: 1, left: 0, active: 1, off: 0, inAll: true, inLeft: 0, found: 1, inOverdue: 1 });
  assert.deepEqual(after, { customers: 0, overdue: 0, renewals: 0, left: 1, active: 0, off: 0, inAll: false, inLeft: 1, found: 1, inOverdue: 0 });
  assert.deepEqual(out.offers, [true, false]);
  // The fee stays for this month. See fee-peak.test.mjs.
  assert.deepEqual(out.fee, [[510, 40], [490, 40]]);
});
