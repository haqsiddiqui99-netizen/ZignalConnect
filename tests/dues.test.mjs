import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const hook = new URL("./resolve-alias.mjs", import.meta.url).href;
const runner = fileURLToPath(new URL("./dues-run.mjs", import.meta.url));
let dir;
let out;

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-dues-"));
  const text = execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", hook, runner], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: "development" },
    encoding: "utf8",
  });
  out = JSON.parse(text.trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("lists overdue, today, and the next 7 days, oldest first, and leaves out paused and later lines", () => {
  assert.deepEqual([...out.order].sort(), ["claim", "overdue", "part", "promised", "soon", "today"]);
  assert.equal(out.order[0], "overdue");
  assert.equal(out.order.at(-1), "soon");
  assert.deepEqual(out.views.today, ["today"]);
  assert.deepEqual(out.views.soon, ["promised", "soon"]);
});

test("another desk sees none of them", () => {
  assert.equal(out.otherDesk, 0);
  assert.equal(out.crossDesk, 0);
  assert.deepEqual(out.single, ["today"]);
});

test("a promise moves the due date", () => {
  assert.equal(out.rows.promised.days, 2);
  assert.equal(out.rows.promised.promised, true);
});

test("a part payment on this bill is taken off, and one from a closed bill is not", () => {
  const row = out.rows.part;
  assert.equal(row.partPaid, 100);
  assert.equal(row.balance, row.bill - 100);
  assert.match(row.body, /balance/);
});

test("the WhatsApp link has the Indian number and the whole message", () => {
  const link = new URL(out.rows.overdue.whatsappLink);
  assert.equal(link.origin + link.pathname, "https://wa.me/919849012276");
  const text = link.searchParams.get("text");
  assert.ok(text.includes(out.rows.overdue.name) && text.includes("was due on") && text.endsWith("Lumen & Co"));
  assert.equal(out.rows.today.whatsappLink, "");
});

test("reminders are held for a waiting UPI payment and for people who turned them off", () => {
  assert.equal(out.rows.claim.hold, "claim");
  assert.equal(out.rows.soon.hold, "off");
  assert.equal(out.rows.claim.whatsappLink, "");
});

test("someone reminded today is not emailed twice, and drops off the to-do list", () => {
  assert.deepEqual([...out.emailable].sort(), ["overdue", "part", "promised"]);
  assert.deepEqual([...out.todo].sort(), ["part", "promised"]);
  assert.equal(out.whatsappNotes, 1);
});

test("a typed message is kept but does not count as a payment reminder", () => {
  assert.equal(out.typedNotes, 3);
  assert.equal(out.partAfter.whatsappAt, "");
  assert.equal(out.partAfter.emailAt, "");
});
