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

test("one start makes every table complete, and later queries check nothing again", (t) => {
  const tables = (dir) => withDb(dir, (db) => db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all().map((row) => `${row.type} ${row.name} ${row.sql}`));
  for (const env of [{}, { NODE_ENV: "production", SEED_DEMO_DATA: "" }]) {
    const dir = workspace(t);
    openApp(dir, env);
    const first = tables(dir);
    const channel = (db) => db.prepare("PRAGMA table_info(login_codes)").all().some((column) => column.name === "channel");
    assert.ok(withDb(dir, channel));
    openApp(dir, env);
    assert.deepEqual(tables(dir), first);
  }

  const dir = workspace(t);
  const script = `
    const { getDb, one, run } = await import(${JSON.stringify(new URL("../lib/db.ts", import.meta.url).href)});
    const db = getDb();
    const real = db.exec.bind(db);
    let upgrades = 0;
    db.exec = (sql) => { upgrades += 1; return real(sql); };
    const statements = [];
    const prepare = db.prepare.bind(db);
    db.prepare = (sql) => { statements.push(sql); return prepare(sql); };
    one("SELECT 1 AS n");
    run("UPDATE users SET name = name WHERE id = 0");
    console.log(JSON.stringify([upgrades, statements]));
  `;
  const printed = execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", hook, "--input-type=module", "-e", script], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: "development" },
    encoding: "utf8",
  });
  assert.deepEqual(JSON.parse(printed), [0, ["SELECT 1 AS n", "UPDATE users SET name = name WHERE id = 0"]]);
});

test("an update that failed is tried again by the next query", (t) => {
  const dir = workspace(t);
  const script = `
    const { getDb, one } = await import(${JSON.stringify(new URL("../lib/db.ts", import.meta.url).href)});
    const db = getDb();
    db.exec("DROP TABLE login_codes");
    delete globalThis.schema;
    const real = db.exec;
    db.exec = () => { throw new Error("disk is full"); };
    let failed = "";
    try { getDb(); } catch (error) { failed = error.message; }
    db.exec = real;
    console.log(JSON.stringify([failed, one("SELECT COUNT(*) AS n FROM login_codes WHERE channel = ''").n]));
  `;
  const printed = execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", hook, "--input-type=module", "-e", script], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: "development" },
    encoding: "utf8",
  });
  assert.deepEqual(JSON.parse(printed), ["disk is full", 0]);
});
