import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const hook = new URL("./resolve-alias.mjs", import.meta.url).href;
const runner = fileURLToPath(new URL("./whatsapp-run.mjs", import.meta.url));
const guide = fs.readFileSync(new URL("../docs/WHATSAPP.md", import.meta.url), "utf8").replaceAll("\r\n", "\n");
let dir;
let out;

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-whatsapp-"));
  const text = execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", hook, runner], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: "development" },
    encoding: "utf8",
  });
  out = JSON.parse(text.trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("the daily run is off until the owner turns it on, and never sends at night", () => {
  assert.equal(out.auto, 0);
  assert.equal(out.off.sent + out.night.sent, 0);
  assert.equal(out.beforeNoon, 0);
  assert.deepEqual(out.hours, [false, true, true, false]);
});

test("the daily run reaches people due today or in 3 days, once", () => {
  assert.equal(out.noon.sent, 2);
  assert.equal(out.again.sent, 0);
  assert.deepEqual(out.to, out.expected);
});

test("the message uses the approved template with five values", () => {
  assert.equal(out.call.url, "https://graph.facebook.com/v26.0/111/messages");
  assert.equal(out.call.auth, "Bearer test-token");
  assert.equal(out.call.body.template.name, "payment_reminder");
  const values = out.call.body.template.components[0].parameters.map((item) => item.text);
  assert.equal(values.length, 5);
  assert.ok(values.every((value) => value && !/\s{2}|\n/.test(value)));
  assert.ok(values.every((value) => out.history.includes(value)) && !out.history.includes("{{"));
});

test("the setup guide has the same wording as the app", async () => {
  const source = fs.readFileSync(new URL("../lib/reminder-text.ts", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const body = /WHATSAPP_REMINDER_BODY = `([^`]+)`/.exec(source)[1];
  assert.ok(guide.includes(body));
});

test("two people clicking at once send one message, and that person is done for the day", () => {
  assert.deepEqual(out.pair, { calls: 1, sent: 1, skipped: 1 });
  assert.ok(!out.leftToday.includes(0));
});

test("Meta's reports update the reminder, never backwards, and a failed one can be sent again", () => {
  assert.equal(out.read, "read");
  assert.deepEqual(out.failed, { status: "failed", error: "This number may not be on WhatsApp.", at: "", retry: true });
  assert.equal(out.unknown, 0);
});

test("a bad number does not stop the others, but an account problem stops the batch", () => {
  assert.equal(out.badNumber.failed, 3);
  for (const run of [out.expired, out.offline]) {
    assert.equal(run.sent, 0);
    assert.equal(run.failed, 8);
    assert.ok(run.calls <= 5);
    assert.equal(run.kept, 0);
  }
  assert.match(out.expired.detail, /expired/);
});

test("the callback needs Meta's signature and the right token", () => {
  assert.deepEqual(out.signature, [true, false, false]);
  assert.deepEqual(out.challenge, ["42", null]);
  assert.equal(out.noSecret, false);
});

test("nothing is sent until WhatsApp is connected", () => {
  assert.equal(out.notConnected.calls, 0);
});
