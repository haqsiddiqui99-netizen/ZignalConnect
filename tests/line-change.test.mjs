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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-line-change-"));
  const printed = execFileSync(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", "--import", new URL("./resolve-alias.mjs", import.meta.url).href, fileURLToPath(new URL("./line-change-run.mjs", import.meta.url))],
    { cwd: dir, env: { ...process.env, NODE_ENV: "development" }, encoding: "utf8" },
  );
  out = JSON.parse(printed.trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("a new price on an extra plan or a repeating charge leaves the ended bill alone, and shares the next one", () => {
  for (const [table, name] of [["customer_extra_plans", "IPTV"], ["customer_charges", "Static IP"]]) {
    assert.deepEqual(out[table], [
      [810, `${name}, 4 Nov 2026 to 4 Dec 2026 = 310`],
      [850, `${name}, 4 Dec 2026 to 31 Dec 2026 = 270`, `${name}, 31 Dec 2026 to 4 Jan 2027 = 80`],
      // After its payment is cancelled, the bill is what it was.
      [810, `${name}, 4 Nov 2026 to 4 Dec 2026 = 310`],
      [1120, `${name}, 4 Jan 2027 to 4 Feb 2027 = 620`],
    ]);
  }
});

test("a wrong price is corrected on the whole bill, and going back is no change", () => {
  assert.deepEqual(out.fix, [1120, "IPTV, 4 Dec 2026 to 4 Jan 2027 = 620"]);
  assert.deepEqual(out.back, [810, "Static IP, 4 Dec 2026 to 4 Jan 2027 = 310"]);
});

test("only the month that is changed is shared on a quarterly bill", () => {
  assert.deepEqual(out.quarter, [1470, "IPTV, 4 Oct 2026 to 31 Dec 2026 = 890", "IPTV, 31 Dec 2026 to 4 Jan 2027 = 80"]);
});

test("a new frequency starts after the bill that ended", () => {
  assert.deepEqual(out.cycle, [[810, "Static IP, 4 Nov 2026 to 4 Dec 2026 = 310"], [500], "2027-03-04"]);
});

test("a final bill counts the days at each price", () => {
  assert.deepEqual(out.left, [623, "IPTV, 4 Dec 2026 to 14 Dec 2026 = 100", "IPTV, 14 Dec 2026 to 24 Dec 2026 = 200"]);
});

test("a price change in February keeps a bill day of the 31st", () => {
  assert.deepEqual(out.day31, [[920, "IPTV, 31 Jan 2027 to 14 Feb 2027 = 140", "IPTV, 14 Feb 2027 to 28 Feb 2027 = 280"], "2027-03-31"]);
});

test("removing a line keeps what was used, and the cycle in use as the desk chose", () => {
  const ended = (name) => `${name} up to 4 Dec 2026, activated 4 Nov 2026 = 310`;
  const used = (name) => `${name} up to 1 Jan 2027, activated 4 Dec 2026 = 280`;
  assert.deepEqual(out.remove.full, [620, 1120, ended("Static IP"), "Static IP up to 4 Jan 2027, activated 4 Dec 2026 = 310"]);
  assert.deepEqual(out.remove.prorate, [590, 1090, ended("Static IP"), used("Static IP")]);
  assert.deepEqual(out.remove.none, [310, 810, ended("Static IP")]);
  assert.deepEqual(out.remove.extra, [590, 1090, ended("IPTV"), used("IPTV")]);
  assert.deepEqual(out.remove.running, [280, 780, used("IPTV")]);
  assert.deepEqual(out.remove.paid, [0, 500]);
  assert.deepEqual(out.remove.changed, [520, 1020, "Static IP up to 14 Dec 2026, activated 4 Dec 2026 = 100", "Static IP up to 4 Jan 2027, activated 14 Dec 2026 = 420"]);
  assert.equal(out.kind, "router");
});

test("days the internet was off are not charged when a line is removed", () => {
  assert.deepEqual(out.remove.off, [310, 810, "Static IP up to 4 Dec 2026, activated 4 Nov 2026 = 310"]);
});
