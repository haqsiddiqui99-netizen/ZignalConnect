import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";

let out;
before(() => {
  const args = ["--experimental-strip-types", "--no-warnings", "--import", new URL("./resolve-alias.mjs", import.meta.url).href];
  const text = execFileSync(process.execPath, [...args, fileURLToPath(new URL("./line-security-run.mjs", import.meta.url))], {
    env: { ...process.env, NODE_ENV: "development" },
    encoding: "utf8",
  });
  out = JSON.parse(text.trim().split("\n").at(-1));
});

test("a router's certificate is read without sending the login", () => {
  assert.deepEqual([out.probe, out.probeHeard], [true, 0]);
  assert.match(out.fingerprint, /^[0-9a-f]{64}$/);
});

test("a line is cut over the encrypted connection", () => {
  assert.equal(out.login, "");
  assert.equal(out.wrongPassword, "The router refused the login.");
  assert.equal(out.cut.state, "ok");
  assert.equal(out.disabled, true);
});

test("a router with another certificate never gets the password", () => {
  assert.equal(out.noPin.state, "error");
  assert.match(out.impostor.detail, /certificate is not the one saved/);
  assert.equal(out.impostorHeard, 0);
  assert.match(out.closed.error, /api-ssl/);
});

test("a box saved before encryption still works", () => {
  assert.equal(out.old.state, "ok");
  assert.equal(out.radiusOld, "");
});

test("the RADIUS login travels encrypted, to the saved server only", () => {
  assert.deepEqual([out.radiusProbe, out.radiusProbeHeard, out.radiusLogin, out.radiusHeard], [true, 0, "", true]);
  assert.match(out.radiusPush.detail, /missing radcheck/);
  assert.match(out.radiusImpostor.detail, /certificate is not the one saved/);
  assert.equal(out.radiusImpostorHeard, 0);
});

test("a RADIUS database without TLS is refused", () => {
  assert.match(out.radiusBare.error, /encrypted connection/);
  assert.equal(out.radiusBarePush.state, "error");
  assert.equal(out.radiusBareHeard, 0);
});

test("the live site only connects to public addresses", () => {
  const open = Object.entries(out.addresses).filter(([, allowed]) => allowed).map(([ip]) => ip);
  assert.deepEqual(open, ["8.8.8.8", "103.21.244.5", "2606:4700::1"]);
  assert.ok(out.names.every((answer) => answer !== "allowed"), out.names.join());
  assert.match(out.live.detail, /private network/);
  assert.match(out.liveRadius.error, /private network/);
});
