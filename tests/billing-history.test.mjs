import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const hook = new URL("./resolve-alias.mjs", import.meta.url).href;
const runner = fileURLToPath(new URL("./billing-history-run.mjs", import.meta.url));
let dir;
let out;

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-history-"));
  const text = execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", hook, runner], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: "development" },
    encoding: "utf8",
  });
  out = JSON.parse(text.trim().split("\n").at(-1));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("a price change keeps the old price, the new price, who and when", () => {
  assert.deepEqual(out.empty, []);
  assert.equal(out.price.by, "Priya");
  assert.equal(out.price.action, "changed");
  assert.deepEqual(out.price.fields, [{ field: "Amount", from: "₹799", to: "₹658" }]);
  assert.match(out.stamp, /^\d{4}-\d{2}-\d{2}/);
});

test("saving without a change, or billing a charge, adds nothing", () => {
  assert.equal(out.afterSame, 1);
  assert.equal(out.billedIsNotAChange, 2);
});

test("added and removed charges are kept with their amount", () => {
  assert.equal(out.added.action, "added");
  assert.equal(out.added.fields.find((item) => item.field === "Amount").to, "₹500");
  assert.equal(out.removed.action, "removed");
  assert.equal(out.removed.name, "Router");
  assert.equal(out.removed.fields.find((item) => item.field === "Amount").from, "₹500");
});

test("a failed change leaves no history and no change", () => {
  assert.deepEqual(out.failed, { rows: 0, amount: "₹658" });
});

test("a catalogue price change shows only for people on the catalogue price", () => {
  assert.equal(out.catalogue.includes, true);
  assert.deepEqual(out.catalogue.change.fields.map((item) => [item.field, item.to]), [["Amount", "₹1,234"]]);
  assert.equal(out.catalogue.ownPrice, 0);
});

test("editing a plan keeps its renewal date unless the activation date or cycle changes", () => {
  assert.deepEqual(out.renewal, { priceOnly: "2026-12-22", newDate: "2027-01-01", newCycle: "2027-04-28", newPlan: "2026-05-28" });
});
