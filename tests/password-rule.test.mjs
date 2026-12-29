import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

const url = new URL("../lib/password-rule.ts", import.meta.url).href;
const check = (who, passwords) =>
  JSON.parse(
    execFileSync(
      process.execPath,
      ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", `const { passwordProblem } = await import(${JSON.stringify(url)}); console.log(JSON.stringify(${JSON.stringify(passwords)}.map((item) => passwordProblem(item, "${who}"))))`],
      { encoding: "utf8" },
    ),
  );

test("owners, staff and the Zignal admin need every kind of character", () => {
  const problems = check("desk", ["Fibre#2026", "abc123", "fibre#2026", "FIBRE#2026", "Fibre#line", "Fibre20266", "Fi#2026"]);
  assert.equal(problems[0], "");
  assert.ok(problems.slice(1).every((problem) => problem.includes("special character")));
  assert.ok(check("desk", ["Password@123", "Admin@2026", "Welcome#1"]).every((problem) => problem.includes("easy to guess")));
});

test("subscribers need 8 characters that are not an obvious guess", () => {
  assert.deepEqual(check("subscriber", ["monsoon rain", "blue42kite"]), ["", ""]);
  assert.match(check("subscriber", ["short77"])[0], /at least 8/);
  assert.ok(check("subscriber", ["11111111", "12345678", "password1", "Password123", "qwertyuiop"]).every((problem) => problem.includes("easy to guess")));
});
