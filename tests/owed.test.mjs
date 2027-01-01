import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";

let out;
before(() => {
  const args = ["--experimental-strip-types", "--no-warnings", "--import", new URL("./resolve-alias.mjs", import.meta.url).href];
  const text = execFileSync(process.execPath, [...args, fileURLToPath(new URL("./owed-run.mjs", import.meta.url))], {
    env: { ...process.env, NODE_ENV: "development" },
    encoding: "utf8",
  });
  out = JSON.parse(text.trim().split("\n").at(-1));
});

test("every bill that is due is added up, and the reminder names them", () => {
  assert.deepEqual(out.owed, { dates: out.due.slice(0, 4), due: 2000, received: 0, balance: 2000, next: out.due[4] });
  assert.deepEqual(out.row.slice(0, 5), [2000, 2000, 4, out.due[0], "Payment overdue"]);
  assert.match(out.row[5], /^You have 4 unpaid bills for .+ and .+\. The total to pay is ₹2,000\. Please pay now to keep your connection running\./);
});

test("one payment for all of them closes each bill at once, and can be cancelled", () => {
  assert.deepEqual(out.paid, [
    { dates: [out.due[4]], due: 500, received: 0, balance: 500, next: out.paid[0].next },
    [[2000, "full", 1500], [0, "full", 1000], [0, "full", 500], [0, "full", 0]],
    "active",
  ]);
  assert.deepEqual(out.cancelled, [true, 2000, 0]);
});

test("a smaller payment closes the oldest bills first", () => {
  assert.deepEqual(out.some, { dates: out.due.slice(2, 4), due: 1000, received: 200, balance: 800, next: out.due[4] });
});

test("one bill, a final bill, and days off are as before", () => {
  assert.deepEqual(out.one, [1, 500, true]);
  assert.equal(out.left, 1);
  assert.equal(out.off, 1);
});

test("UPI and a bank list take the whole amount without calling it extra", () => {
  assert.deepEqual(out.upi, [0, "full", 0, 500, 1]);
  assert.deepEqual(out.upiOne, [1500, 1500]);
  assert.deepEqual(out.file, [1, 0, 0, 500]);
});

test("the total worked out ahead is what closing each bill gives", () => {
  assert.deepEqual(out.same, [true, true, []]);
});

test("the words for one bill and for several", () => {
  assert.deepEqual(out.words, [
    "10 Sept 2026",
    "10 Sept 2026, 10 Oct 2026 and 10 Nov 2026",
    "every bill from 10 Jan 2026 to 10 Aug 2026",
    "2 bills for Home are unpaid: 10 Sept 2026 and 10 Oct 2026. Please pay ₹1,000 in total to keep it running.",
    "₹2,000 for 4 unpaid bills",
    "₹500",
  ]);
});
