import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";

let out;
before(() => {
  const args = ["--experimental-strip-types", "--no-warnings", "--import", new URL("./resolve-alias.mjs", import.meta.url).href];
  const text = execFileSync(process.execPath, [...args, fileURLToPath(new URL("./line-rights-run.mjs", import.meta.url))], {
    env: { ...process.env, NODE_ENV: "development" },
    encoding: "utf8",
  });
  out = JSON.parse(text.trim().split("\n").at(-1));
});

const WARN = "The line is blocked for the next login, but it may still be online. The current session could not be dropped.";

test("a box that hangs up or goes silent is given up on, so the hourly job goes on", () => {
  for (const [said, quick] of [out.rude, out.later]) {
    assert.match(said.detail, /The router closed the connection/);
    assert.equal(quick, true);
  }
  assert.deepEqual(out.rudeTest, ["The router closed the connection. Check that it allows this website's address.", true]);
  assert.match(out.silent[0].detail, /did not answer/);
  assert.equal(out.silent[1], true);
  assert.deepEqual([out.job[0].failed, out.job[1]], [1, true]);
});

test("a login that cannot change lines is refused in Settings, without changing anything", () => {
  assert.deepEqual(out.rights, [true, false, false, true, false]);
  assert.equal(out.harmless, true);
  assert.equal(out.sqlRights[0], "");
  assert.match(out.sqlRights[1], /does not let it change radcheck/);
});

test("a username RADIUS does not have is an error, and nothing is saved for it", () => {
  assert.equal(out.unknown[0].detail, "That PPPoE username is not on RADIUS, so the network line did not change.");
  assert.deepEqual(out.unknown.slice(1), ["error", "error", 2]);
  assert.deepEqual(out.known, ["ok", "ok", 2, "ok"]);
  assert.deepEqual(out.on, ["ok", 1]);
});

test("the router drops somebody who is online, and is asked to do nothing else", () => {
  assert.deepEqual(out.online, { state: "warn", detail: `${WARN} Add the router login in Settings, so the app can drop it.` });
  assert.deepEqual(out.dropped, ["ok", false, false]);
  assert.equal(out.oldRecord.state, "ok");
  assert.equal(out.elsewhere.state, "warn");
  assert.match(out.elsewhere.detail, /on another one/);
  assert.equal(out.routerDown.state, "warn");
});

test("the disconnect secret still works, and a session the router no longer has is over", () => {
  assert.deepEqual(out.secret, ["ok", "ok", "warn"]);
});

test("a line that may still be online stays on Overview until it is off", () => {
  assert.deepEqual(out.cut, [1, "disconnected", 1, 1]);
  assert.deepEqual(out.over, [1, "", 0]);
  assert.equal(out.byHand, 1);
});

test("the router beside RADIUS is always encrypted, and only used with RADIUS", () => {
  assert.deepEqual(out.saved, [true, "r.example.com", true, "c", true]);
});
