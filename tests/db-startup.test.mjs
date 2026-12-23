import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const hook = new URL("./resolve-alias.mjs", import.meta.url).href;
const opener = fileURLToPath(new URL("./open-db.mjs", import.meta.url));

/** Each open is a new process in a temporary folder, like a server start. The project's own data is never touched. */
function openApp(dir, env = {}) {
  execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", hook, opener], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: "development", ...env },
    stdio: "pipe",
  });
}

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zignal-db-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function withDb(dir, work) {
  const db = new DatabaseSync(path.join(dir, "data", "lumen.db"));
  try {
    return work(db);
  } finally {
    db.close();
  }
}

test("a new production database opens, and opens again", (t) => {
  const dir = workspace(t);
  openApp(dir, { NODE_ENV: "production", SEED_DEMO_DATA: "" });
  openApp(dir, { NODE_ENV: "production", SEED_DEMO_DATA: "" });
});

test("sample plans get codes on the first start", (t) => {
  const dir = workspace(t);
  openApp(dir);
  withDb(dir, (db) => {
    const codes = db.prepare("SELECT code FROM plans WHERE listed = 1 ORDER BY id").all().map((row) => row.code);
    assert.ok(codes.length > 0);
    assert.deepEqual(codes, codes.map((_, i) => `RC${String(i + 1).padStart(3, "0")}`));
  });
});

test("a database from before catalogue codes is upgraded without losing rows", (t) => {
  const dir = workspace(t);
  openApp(dir);
  const before = withDb(dir, (db) => {
    for (const table of ["plans", "charge_catalogue", "discount_catalogue"]) {
      db.exec(`DROP INDEX idx_${table}_code`);
      db.exec(`ALTER TABLE ${table} DROP COLUMN code`);
    }
    const desk = db.prepare("SELECT provider_id AS id FROM plans LIMIT 1").get().id;
    const charge = db.prepare("INSERT INTO charge_catalogue (provider_id, name, kind, amount) VALUES (?, ?, 'router', 100)");
    charge.run(desk, "Test router A");
    charge.run(desk, "Test router B");
    charge.run(desk + 1000, "Test router A");
    db.prepare("INSERT INTO discount_catalogue (provider_id, name, applies_to, mode, value) VALUES (?, 'Test promo', 'invoice', 'percent', 10)").run(desk);
    db.prepare(
      "INSERT INTO plans (provider_id, name, speed_mbps, price, data_cap, description, listed) VALUES (?, 'custom:test', 0, 500, '', '', 0)",
    ).run(desk);
    return { desk, plans: db.prepare("SELECT COUNT(*) AS n FROM plans").get().n };
  });

  openApp(dir);
  withDb(dir, (db) => {
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM plans").get().n, before.plans);
    for (const table of ["plans", "charge_catalogue", "discount_catalogue"]) {
      const only = table === "plans" ? "AND listed = 1" : "";
      assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE code = '' ${only}`).get().n, 0);
    }
    assert.equal(db.prepare("SELECT code FROM plans WHERE name = 'custom:test'").get().code, "");
    // Another ISP starts its own numbering.
    assert.equal(db.prepare("SELECT code FROM charge_catalogue WHERE provider_id = ?").get(before.desk + 1000).code, "NRC001");
    // The same code twice on one desk is refused.
    const add = db.prepare("INSERT INTO charge_catalogue (provider_id, name, kind, amount, code) VALUES (?, ?, 'other', 1, 'NRC900')");
    add.run(before.desk, "Test one");
    assert.throws(() => add.run(before.desk, "Test two"), /UNIQUE/);
  });
});
