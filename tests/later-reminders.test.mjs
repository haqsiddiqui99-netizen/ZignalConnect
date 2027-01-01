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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-later-"));
  const args = ["--experimental-strip-types", "--no-warnings", "--import", new URL("./resolve-alias.mjs", import.meta.url).href];
  const text = execFileSync(process.execPath, [...args, fileURLToPath(new URL("./later-reminders-run.mjs", import.meta.url))], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: "development", RESEND_API_KEY: "test", SMTP_FROM: "desk@example.test" },
    encoding: "utf8",
  });
  out = JSON.parse(text.trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("people already behind get a reminder for each new bill, on the day and 3 days before", () => {
  const { day, email } = out;
  assert.deepEqual(Object.keys(email).sort(), ["dueSoon", "dueToday"]);
  assert.match(email.dueToday[0], /Payment overdue/);
  assert.ok(email.dueToday[1].includes(`You have 3 unpaid bills for Home: ${day[-14]}, ${day[-7]} and ${day[0]}. The total to pay is ₹300.`), email.dueToday[1]);
  assert.match(email.dueSoon[0], /next bill in 3 days/);
  assert.ok(email.dueSoon[1].includes(`2 bills (${day[-11]} and ${day[-4]}) for Home are unpaid: ₹200. The next bill of ₹100 is due on ${day[3]}. Please pay ₹300 in total by then`), email.dueSoon[1]);
});

test("each goes once, and one that failed is tried again", () => {
  assert.deepEqual(out.failed, { emailed: 0, failed: 2 });
  assert.deepEqual([out.again, out.whatsappAgain, out.paid], [{}, {}, {}]);
});

test("WhatsApp goes to the same people with the same total", () => {
  const { day } = out;
  assert.deepEqual(out.whatsapp, {
    dueToday: ["₹300 for 3 unpaid bills", "Home", `${day[-14]} (overdue)`],
    dueSoon: ["₹300 for 3 unpaid bills", "Home", `${day[3]} (2 bills are overdue)`],
  });
});

test("an ISP's own words stay, with the bills after them", () => {
  const { day, own } = out;
  assert.match(own.dueSoon[0], /Hello/);
  assert.ok(own.dueSoon[1].includes(`Pay ₹300 by ${day[3]}. This is for 3 bills: ${day[-11]}, ${day[-4]} and ${day[3]}.`), own.dueSoon[1]);
  assert.ok(own.dueToday[1].includes(`This is for 3 bills: ${day[-14]}, ${day[-7]} and ${day[0]}.`));
  assert.ok(out.longest <= 400);
});

test("a line that is cut for non-payment is still warned", () => {
  assert.match(out.warned, /connection will be disconnected/);
  assert.doesNotMatch(out.email.dueToday[1], /will be disconnected/);
});
