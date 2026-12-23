import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const runner = fileURLToPath(new URL("./form-problem-run.mjs", import.meta.url));
const out = JSON.parse(execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", runner], { encoding: "utf8" }));

test("an error on the same page stays with the form", () => {
  assert.deepEqual(out.samePage, { error: out.text });
});

test("a good save, another page, and a crash all carry on", () => {
  assert.equal(out.saved, null);
  assert.equal(out.otherPage, null);
  assert.equal(out.signIn, null);
  assert.equal(out.crash, null);
});
