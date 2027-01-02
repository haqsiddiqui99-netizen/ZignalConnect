import crypto from "crypto";
import fs from "fs";
import path from "path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { DEMO_ADMIN, DEMO_OPERATOR } from "@/lib/demo";
import { makeBackup, swapInRestore } from "@/lib/backup-file";
import { billCycleOf, billDay, firstRenewal, nextDue, renewalAfterBill, renewalAfterInstallation, renewalBefore } from "@/lib/bill-cycle";
import { addDays, addMonths, isDate, nowStamp, todayISO } from "@/lib/format";
import { hashPassword, verifyPassword } from "@/lib/password";
import { codeNumber, nextFreeCode, type CodeCategory } from "@/lib/code-gen";
import { needsSealing, open, seal } from "@/lib/secret-box";
import { nextFreeUserId, userIdBase } from "@/lib/user-id";
import { ZIGNAL_ADMIN_EMAIL, ZIGNAL_ADMIN_NAME, ZIGNAL_ADMIN_PASSWORD_HASH } from "@/lib/zignal-admin";

const SCHEMA = 29;
const globalForDb = globalThis as unknown as { lumenDb?: DatabaseSync; schema?: number };

function openDatabase() {
  const dir = path.join(process.cwd(), "data");
  fs.mkdirSync(dir, { recursive: true });
  swapInRestore();
  const db = new DatabaseSync(path.join(dir, "lumen.db"));
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 3000");
  backUpBeforeUpdate(db);
  migrate(db);
  seed(db);
  db.exec(`PRAGMA user_version = ${SCHEMA}`);
  return db;
}

/** The file remembers which version last opened it, so a copy is made only when a newer one is about to change it. */
function backUpBeforeUpdate(db: DatabaseSync) {
  const { user_version: version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
  if (version >= SCHEMA || !db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'users'").get()) return;
  try {
    makeBackup(db, "update");
  } catch (error) {
    // A full disk must not keep the whole site down.
    console.error("backup: no copy was made before the update.", error);
  }
}

/** Every query comes through here, so the tables are brought up to date only once for each start. A change to them needs a higher SCHEMA. */
export function getDb() {
  if (!globalForDb.lumenDb) globalForDb.lumenDb = openDatabase();
  if (globalForDb.schema !== SCHEMA) {
    bringUpToDate(globalForDb.lumenDb);
    // Only now, so an update that failed is tried again by the next query.
    globalForDb.schema = SCHEMA;
  }
  return globalForDb.lumenDb;
}

/** Some steps add to a table that a later step makes, so they run again until nothing changes. */
function bringUpToDate(db: DatabaseSync) {
  const version = () => (db.prepare("PRAGMA schema_version").get() as { schema_version: number }).schema_version;
  for (let pass = 1; pass <= 5; pass += 1) {
    const before = version();
    migrate(db);
    updateTables(db);
    if (version() === before) return;
  }
  console.error("database: the tables still changed after five passes.");
}

function updateTables(db: DatabaseSync) {
  const names = columnNames(db, "users");
  if (!names.has("mobile")) {
    db.exec("ALTER TABLE users ADD COLUMN mobile TEXT NOT NULL DEFAULT ''");
  }
  if (!names.has("login_password")) {
    db.exec("ALTER TABLE users ADD COLUMN login_password TEXT NOT NULL DEFAULT ''");
  }
  if (!names.has("last_login")) {
    db.exec("ALTER TABLE users ADD COLUMN last_login TEXT NOT NULL DEFAULT ''");
  }
  if (!names.has("theme")) {
    db.exec("ALTER TABLE users ADD COLUMN theme TEXT NOT NULL DEFAULT 'light'");
  }
  const customerColumns = columnNames(db, "customers");
  if (customerColumns.size > 0 && !customerColumns.has("bill_cycle")) {
    db.exec("ALTER TABLE customers ADD COLUMN bill_cycle TEXT NOT NULL DEFAULT 'monthly'");
  }
  if (customerColumns.size > 0 && !customerColumns.has("reminders")) {
    db.exec("ALTER TABLE customers ADD COLUMN reminders INTEGER NOT NULL DEFAULT 1");
  }
  if (customerColumns.size > 0 && !customerColumns.has("pincode")) {
    db.exec("ALTER TABLE customers ADD COLUMN pincode TEXT NOT NULL DEFAULT ''");
  }
  if (customerColumns.size > 0 && !customerColumns.has("state")) {
    db.exec("ALTER TABLE customers ADD COLUMN state TEXT NOT NULL DEFAULT ''");
  }
  if (customerColumns.size > 0 && !customerColumns.has("country")) {
    db.exec("ALTER TABLE customers ADD COLUMN country TEXT NOT NULL DEFAULT ''");
  }
  if (customerColumns.size > 0 && !customerColumns.has("password_via")) {
    db.exec("ALTER TABLE customers ADD COLUMN password_via TEXT NOT NULL DEFAULT 'email'");
  }
  ensureCustomerTaxColumns(db);
  ensureLineRenewals(db);
  ensureBillDays(db);
  ensurePeaks(db);
  ensurePlatformAdmin(db);
  retirePublishedDemoLogins(db);
  const operatorColumns = columnNames(db, "platform_admins");
  if (!operatorColumns.has("theme")) {
    db.exec("ALTER TABLE platform_admins ADD COLUMN theme TEXT NOT NULL DEFAULT 'light'");
  }
  // The authenticator app: its sealed secret, one still being set up, the last code used, and the recovery codes used.
  for (const [name, definition] of [
    ["totp_secret", "TEXT NOT NULL DEFAULT ''"],
    ["totp_pending", "TEXT NOT NULL DEFAULT ''"],
    ["totp_step", "INTEGER NOT NULL DEFAULT 0"],
    ["totp_used", "TEXT NOT NULL DEFAULT ''"],
  ]) {
    if (!operatorColumns.has(name)) db.exec(`ALTER TABLE platform_admins ADD COLUMN ${name} ${definition}`);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS platform_fee_months (
      month TEXT PRIMARY KEY,
      booked INTEGER NOT NULL,
      providers INTEGER NOT NULL
    );
  `);
  ensureReceiptSchema(db);
  const profileColumns = columnNames(db, "platform_profile");
  if (profileColumns.size > 0 && !profileColumns.has("desk_mail_on")) {
    db.exec("ALTER TABLE platform_profile ADD COLUMN desk_mail_on INTEGER NOT NULL DEFAULT 1");
  }
  if (profileColumns.size > 0 && !profileColumns.has("desk_soon_title")) {
    db.exec("ALTER TABLE platform_profile ADD COLUMN desk_soon_title TEXT NOT NULL DEFAULT ''");
    db.exec("ALTER TABLE platform_profile ADD COLUMN desk_soon_body TEXT NOT NULL DEFAULT ''");
    db.exec("ALTER TABLE platform_profile ADD COLUMN desk_due_title TEXT NOT NULL DEFAULT ''");
    db.exec("ALTER TABLE platform_profile ADD COLUMN desk_due_body TEXT NOT NULL DEFAULT ''");
  }
  ensureComplaintDesk(db);
  ensureComplaintOutcomes(db);
  seedDemoComplaints(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS support_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      mobile TEXT NOT NULL,
      message TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('new', 'in_progress', 'closed', 'cancelled', 'duplicate')),
      reply TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  const supportColumns = columnNames(db, "support_requests");
  if (supportColumns.size > 0 && !supportColumns.has("resolved_at")) {
    db.exec("ALTER TABLE support_requests ADD COLUMN resolved_at TEXT NOT NULL DEFAULT ''");
    db.exec("UPDATE support_requests SET resolved_at = updated_at WHERE status = 'resolved' AND resolved_at = ''");
  }
  if (supportColumns.size > 0 && !supportColumns.has("priority")) {
    db.exec("ALTER TABLE support_requests ADD COLUMN priority TEXT NOT NULL DEFAULT ''");
  }
  if (supportColumns.size > 0 && !supportColumns.has("topic")) {
    db.exec("ALTER TABLE support_requests ADD COLUMN topic TEXT NOT NULL DEFAULT ''");
  }
  ensureSupportStatuses(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS support_followups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_support_followups_request ON support_followups(request_id);
    CREATE TABLE IF NOT EXISTS password_resets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id);
    CREATE INDEX IF NOT EXISTS idx_password_resets_token ON password_resets(token_hash);
    CREATE TABLE IF NOT EXISTS login_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      account_kind TEXT NOT NULL,
      email TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_login_codes_user ON login_codes(user_id, account_kind);
    CREATE TABLE IF NOT EXISTS desk_notices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL,
      channel TEXT NOT NULL DEFAULT 'email',
      stage TEXT NOT NULL DEFAULT '',
      cycle_date TEXT NOT NULL DEFAULT ''
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_desk_notice_once ON desk_notices(provider_id, stage, cycle_date) WHERE stage != '';
  `);
  const resetColumns = columnNames(db, "password_resets");
  if (resetColumns.size > 0 && !resetColumns.has("account_kind")) {
    db.exec("ALTER TABLE password_resets ADD COLUMN account_kind TEXT NOT NULL DEFAULT 'desk'");
  }
  ensureLineStatuses(db);
}

export function one<T>(sql: string, ...params: SQLInputValue[]) {
  return getDb().prepare(sql).get(...params) as T | undefined;
}

export function many<T>(sql: string, ...params: SQLInputValue[]) {
  return getDb().prepare(sql).all(...params) as T[];
}

export function run(sql: string, ...params: SQLInputValue[]) {
  return getDb().prepare(sql).run(...params);
}

function migrate(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'customer')),
      name TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      speed_mbps INTEGER NOT NULL,
      price INTEGER NOT NULL,
      data_cap TEXT NOT NULL,
      description TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id),
      mobile TEXT NOT NULL,
      address TEXT NOT NULL,
      city TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('active', 'suspended')),
      plan_id INTEGER NOT NULL REFERENCES plans(id),
      renew_date TEXT NOT NULL,
      installation_date TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      amount INTEGER NOT NULL,
      method TEXT NOT NULL,
      reference TEXT NOT NULL,
      paid_at TEXT NOT NULL,
      period_start TEXT NOT NULL,
      period_end TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL CHECK(kind IN ('full', 'partial'))
    );

    CREATE TABLE IF NOT EXISTS reminders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_customers_renew ON customers(renew_date);
    CREATE INDEX IF NOT EXISTS idx_payments_customer ON payments(customer_id);

    CREATE TABLE IF NOT EXISTS providers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      product_plan TEXT NOT NULL DEFAULT 'free' CHECK(product_plan IN ('free', 'pro', 'ultra', 'premium')),
      support_phone TEXT NOT NULL DEFAULT '',
      logo_letter TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS import_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_id INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      imported INTEGER NOT NULL,
      skipped INTEGER NOT NULL,
      kind TEXT NOT NULL DEFAULT 'customers'
    );

    CREATE TABLE IF NOT EXISTS import_issues (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER NOT NULL,
      line INTEGER NOT NULL,
      message TEXT NOT NULL
    );
  `);

  const userColumns = columnNames(db, "users");
  if (!userColumns.has("provider_id")) {
    db.exec("ALTER TABLE users ADD COLUMN provider_id INTEGER");
    db.exec("ALTER TABLE users ADD COLUMN is_owner INTEGER NOT NULL DEFAULT 0");
  }
  if (!userColumns.has("mobile")) {
    db.exec("ALTER TABLE users ADD COLUMN mobile TEXT NOT NULL DEFAULT ''");
  }
  if (!userColumns.has("login_password")) {
    db.exec("ALTER TABLE users ADD COLUMN login_password TEXT NOT NULL DEFAULT ''");
  }
  if (!userColumns.has("last_login")) {
    db.exec("ALTER TABLE users ADD COLUMN last_login TEXT NOT NULL DEFAULT ''");
  }
  if (!columnNames(db, "customers").has("area")) {
    db.exec("ALTER TABLE customers ADD COLUMN area TEXT NOT NULL DEFAULT ''");
  }
  if (!columnNames(db, "customers").has("bill_cycle")) {
    db.exec("ALTER TABLE customers ADD COLUMN bill_cycle TEXT NOT NULL DEFAULT 'monthly'");
  }
  if (!columnNames(db, "customers").has("reminders")) {
    db.exec("ALTER TABLE customers ADD COLUMN reminders INTEGER NOT NULL DEFAULT 1");
  }
  ensureCustomerTaxColumns(db);
  ensureLineStatuses(db);
  if (!columnNames(db, "reminders").has("channel")) {
    db.exec("ALTER TABLE reminders ADD COLUMN channel TEXT NOT NULL DEFAULT 'portal'");
  }
  if (!columnNames(db, "reminders").has("stage")) {
    db.exec("ALTER TABLE reminders ADD COLUMN stage TEXT NOT NULL DEFAULT ''");
    db.exec("ALTER TABLE reminders ADD COLUMN cycle_date TEXT NOT NULL DEFAULT ''");
  }
  if (!columnNames(db, "reminders").has("wa_status")) {
    db.exec("ALTER TABLE reminders ADD COLUMN wa_id TEXT NOT NULL DEFAULT ''");
    db.exec("ALTER TABLE reminders ADD COLUMN wa_error TEXT NOT NULL DEFAULT ''");
    db.exec("ALTER TABLE reminders ADD COLUMN wa_status TEXT NOT NULL DEFAULT ''");
  }
  db.exec("CREATE INDEX IF NOT EXISTS idx_reminder_wa ON reminders(wa_id) WHERE wa_id != ''");
  db.exec(`
    CREATE TABLE IF NOT EXISTS complaints (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      category TEXT NOT NULL,
      details TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('open', 'in_progress', 'closed', 'cancelled', 'duplicate')),
      provider_note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      assignee_id INTEGER,
      resolved_at TEXT NOT NULL DEFAULT '',
      sla_hours INTEGER NOT NULL DEFAULT 24
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_renewal_once ON reminders(customer_id, stage, cycle_date) WHERE stage != '';
    CREATE TABLE IF NOT EXISTS desk_notices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL,
      channel TEXT NOT NULL DEFAULT 'email',
      stage TEXT NOT NULL DEFAULT '',
      cycle_date TEXT NOT NULL DEFAULT ''
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_desk_notice_once ON desk_notices(provider_id, stage, cycle_date) WHERE stage != '';
  `);
  if (!columnNames(db, "plans").has("provider_id")) {
    const planCount = db.prepare("SELECT COUNT(*) AS n FROM plans").get() as { n: number };
    let providerId = 0;
    if (planCount.n > 0) {
      const existing = db.prepare("SELECT id FROM providers ORDER BY id LIMIT 1").get() as { id: number } | undefined;
      if (existing) providerId = existing.id;
      else {
        const created = db
          .prepare(
            "INSERT INTO providers (name, product_plan, support_phone, logo_letter, created_at) VALUES ('Lumen Fibre', 'ultra', '1800123456', 'L', ?)",
          )
          .run(nowStamp());
        providerId = Number(created.lastInsertRowid);
      }
    }
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec("DROP TABLE IF EXISTS plans_next");
    db.exec(`
      CREATE TABLE plans_next (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        speed_mbps INTEGER NOT NULL,
        price INTEGER NOT NULL,
        data_cap TEXT NOT NULL,
        description TEXT NOT NULL,
        code TEXT NOT NULL DEFAULT '',
        UNIQUE (provider_id, name)
      );
    `);
    if (planCount.n > 0) {
      db.prepare(
        `INSERT INTO plans_next (id, provider_id, name, speed_mbps, price, data_cap, description)
         SELECT id, ?, name, speed_mbps, price, data_cap, description FROM plans`,
      ).run(providerId);
      db.prepare(
        "UPDATE users SET provider_id = ?, is_owner = CASE WHEN role = 'admin' THEN 1 ELSE 0 END WHERE provider_id IS NULL",
      ).run(providerId);
    }
    db.exec("DROP TABLE plans");
    db.exec("ALTER TABLE plans_next RENAME TO plans");
    db.exec("PRAGMA foreign_keys = ON");
  }

  const providerSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'providers'").get() as
    | { sql: string }
    | undefined;
  if (providerSql && !providerSql.sql.includes("premium_3000") && !providerSql.sql.includes("'premium'")) {
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec("DROP TABLE IF EXISTS providers_next");
    db.exec(`
      CREATE TABLE providers_next (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        product_plan TEXT NOT NULL DEFAULT 'free' CHECK(product_plan IN ('free', 'pro', 'ultra', 'premium')),
        support_phone TEXT NOT NULL DEFAULT '',
        logo_letter TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
    `);
    db.exec(
      `INSERT INTO providers_next (id, name, product_plan, support_phone, logo_letter, created_at)
       SELECT id, name, product_plan, support_phone, logo_letter, created_at FROM providers`,
    );
    db.exec("DROP TABLE providers");
    db.exec("ALTER TABLE providers_next RENAME TO providers");
    db.exec("PRAGMA foreign_keys = ON");
  }

  const providerColumns = columnNames(db, "providers");
  if (!providerColumns.has("subscriber_base")) {
    db.exec("ALTER TABLE providers ADD COLUMN subscriber_base INTEGER NOT NULL DEFAULT 0");
  }
  if (!providerColumns.has("trial_ends")) {
    db.exec("ALTER TABLE providers ADD COLUMN trial_ends TEXT NOT NULL DEFAULT ''");
  }
  db.exec("UPDATE providers SET product_plan = 'pro' WHERE product_plan = 'free'");

  const planSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'providers'").get() as
    | { sql: string }
    | undefined;
  if (planSql && !planSql.sql.includes("'premium_3000'")) {
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec("DROP TABLE IF EXISTS providers_next");
    db.exec(`
      CREATE TABLE providers_next (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        product_plan TEXT NOT NULL DEFAULT 'pro' CHECK(product_plan IN (
          'pro', 'ultra', 'premium_3000', 'premium_5000', 'premium_10000', 'premium_20000', 'premium_30000'
        )),
        support_phone TEXT NOT NULL DEFAULT '',
        logo_letter TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        subscriber_base INTEGER NOT NULL DEFAULT 0,
        trial_ends TEXT NOT NULL DEFAULT ''
      );
    `);
    db.exec(`
      INSERT INTO providers_next (id, name, product_plan, support_phone, logo_letter, created_at, subscriber_base, trial_ends)
      SELECT id, name,
        CASE product_plan WHEN 'premium' THEN 'premium_3000' WHEN 'free' THEN 'pro' ELSE product_plan END,
        support_phone, logo_letter, created_at, subscriber_base, trial_ends
      FROM providers
    `);
    db.exec("DROP TABLE providers");
    db.exec("ALTER TABLE providers_next RENAME TO providers");
    db.exec("PRAGMA foreign_keys = ON");
  }

  ensureReceiptSchema(db);
  ensureCatalogueCodes(db);
}

function ensureReceiptSchema(db: DatabaseSync) {
  const billColumns = columnNames(db, "providers");
  if (!billColumns.has("gstin")) db.exec("ALTER TABLE providers ADD COLUMN gstin TEXT NOT NULL DEFAULT ''");
  if (!billColumns.has("address")) db.exec("ALTER TABLE providers ADD COLUMN address TEXT NOT NULL DEFAULT ''");
  if (!billColumns.has("city")) db.exec("ALTER TABLE providers ADD COLUMN city TEXT NOT NULL DEFAULT ''");
  if (!billColumns.has("state")) db.exec("ALTER TABLE providers ADD COLUMN state TEXT NOT NULL DEFAULT ''");
  if (!billColumns.has("country")) db.exec("ALTER TABLE providers ADD COLUMN country TEXT NOT NULL DEFAULT ''");
  if (!billColumns.has("pincode")) db.exec("ALTER TABLE providers ADD COLUMN pincode TEXT NOT NULL DEFAULT ''");
  if (!billColumns.has("pay_method")) db.exec("ALTER TABLE providers ADD COLUMN pay_method TEXT NOT NULL DEFAULT ''");
  if (!billColumns.has("pay_via")) db.exec("ALTER TABLE providers ADD COLUMN pay_via TEXT NOT NULL DEFAULT ''");
  if (!billColumns.has("pay_holder")) db.exec("ALTER TABLE providers ADD COLUMN pay_holder TEXT NOT NULL DEFAULT ''");
  if (!billColumns.has("pay_detail")) db.exec("ALTER TABLE providers ADD COLUMN pay_detail TEXT NOT NULL DEFAULT ''");
  if (!billColumns.has("pay_expiry")) db.exec("ALTER TABLE providers ADD COLUMN pay_expiry TEXT NOT NULL DEFAULT ''");
  if (!billColumns.has("reminder_soon_title")) db.exec("ALTER TABLE providers ADD COLUMN reminder_soon_title TEXT NOT NULL DEFAULT ''");
  if (!billColumns.has("reminder_soon_body")) db.exec("ALTER TABLE providers ADD COLUMN reminder_soon_body TEXT NOT NULL DEFAULT ''");
  if (!billColumns.has("reminder_due_title")) db.exec("ALTER TABLE providers ADD COLUMN reminder_due_title TEXT NOT NULL DEFAULT ''");
  if (!billColumns.has("reminder_due_body")) db.exec("ALTER TABLE providers ADD COLUMN reminder_due_body TEXT NOT NULL DEFAULT ''");
  if (!billColumns.has("billing_term")) db.exec("ALTER TABLE providers ADD COLUMN billing_term TEXT NOT NULL DEFAULT 'monthly'");
  if (!billColumns.has("line_kind")) db.exec("ALTER TABLE providers ADD COLUMN line_kind TEXT NOT NULL DEFAULT ''");
  if (!billColumns.has("line_host")) db.exec("ALTER TABLE providers ADD COLUMN line_host TEXT NOT NULL DEFAULT ''");
  if (!billColumns.has("line_port")) db.exec("ALTER TABLE providers ADD COLUMN line_port INTEGER NOT NULL DEFAULT 0");
  if (!billColumns.has("line_user")) db.exec("ALTER TABLE providers ADD COLUMN line_user TEXT NOT NULL DEFAULT ''");
  if (!billColumns.has("line_secret")) db.exec("ALTER TABLE providers ADD COLUMN line_secret TEXT NOT NULL DEFAULT ''");
  if (!billColumns.has("line_db")) db.exec("ALTER TABLE providers ADD COLUMN line_db TEXT NOT NULL DEFAULT ''");
  if (!billColumns.has("line_coa")) db.exec("ALTER TABLE providers ADD COLUMN line_coa TEXT NOT NULL DEFAULT ''");
  if (!billColumns.has("line_tls")) db.exec("ALTER TABLE providers ADD COLUMN line_tls INTEGER NOT NULL DEFAULT 0");
  if (!billColumns.has("line_cert")) db.exec("ALTER TABLE providers ADD COLUMN line_cert TEXT NOT NULL DEFAULT ''");
  for (const name of ["line_drop_host", "line_drop_user", "line_drop_secret", "line_drop_cert"]) {
    if (!billColumns.has(name)) db.exec(`ALTER TABLE providers ADD COLUMN ${name} TEXT NOT NULL DEFAULT ''`);
  }
  if (!billColumns.has("line_drop_port")) db.exec("ALTER TABLE providers ADD COLUMN line_drop_port INTEGER NOT NULL DEFAULT 0");
  if (!billColumns.has("quit_on")) db.exec("ALTER TABLE providers ADD COLUMN quit_on TEXT NOT NULL DEFAULT ''");
  if (!billColumns.has("quit_reason")) db.exec("ALTER TABLE providers ADD COLUMN quit_reason TEXT NOT NULL DEFAULT ''");
  if (!billColumns.has("closed_at")) db.exec("ALTER TABLE providers ADD COLUMN closed_at TEXT NOT NULL DEFAULT ''");

  const orderColumns = columnNames(db, "upgrade_orders");
  if (orderColumns.size > 0 && !orderColumns.has("billing_term")) {
    db.exec("ALTER TABLE upgrade_orders ADD COLUMN billing_term TEXT NOT NULL DEFAULT 'monthly'");
  }
  if (orderColumns.size > 0 && !orderColumns.has("promo_code")) {
    db.exec("ALTER TABLE upgrade_orders ADD COLUMN promo_code TEXT NOT NULL DEFAULT ''");
    db.exec("ALTER TABLE upgrade_orders ADD COLUMN promo_off INTEGER NOT NULL DEFAULT 0");
  }
  if (orderColumns.size > 0 && !orderColumns.has("gateway_order_id")) {
    db.exec("ALTER TABLE upgrade_orders ADD COLUMN gateway_order_id TEXT NOT NULL DEFAULT ''");
    db.exec("ALTER TABLE upgrade_orders ADD COLUMN gateway_payment_id TEXT NOT NULL DEFAULT ''");
  }

  const batchColumns = columnNames(db, "import_batches");
  if (batchColumns.size > 0 && !batchColumns.has("kind")) {
    db.exec("ALTER TABLE import_batches ADD COLUMN kind TEXT NOT NULL DEFAULT 'customers'");
  }
  if (batchColumns.size > 0 && !batchColumns.has("updated")) {
    db.exec("ALTER TABLE import_batches ADD COLUMN updated INTEGER NOT NULL DEFAULT 0");
  }
  // '' is a row that was skipped, 'change' is what a row changed.
  if (!columnNames(db, "import_issues").has("kind")) {
    db.exec("ALTER TABLE import_issues ADD COLUMN kind TEXT NOT NULL DEFAULT ''");
  }

  const paymentColumns = columnNames(db, "payments");
  if (!paymentColumns.has("receipt_snapshot")) {
    db.exec("ALTER TABLE payments ADD COLUMN receipt_snapshot TEXT NOT NULL DEFAULT ''");
  }
  if (paymentColumns.size > 0 && !paymentColumns.has("line_items")) {
    db.exec("ALTER TABLE payments ADD COLUMN line_items TEXT NOT NULL DEFAULT ''");
  }
  // What a full payment moved on, so cancelling it can put the bill back.
  if (paymentColumns.size > 0 && !paymentColumns.has("undo")) {
    db.exec("ALTER TABLE payments ADD COLUMN undo TEXT NOT NULL DEFAULT ''");
  }
  // Money left over once this payment closed its bill. It comes off the next one.
  if (paymentColumns.size > 0 && !paymentColumns.has("advance")) {
    db.exec("ALTER TABLE payments ADD COLUMN advance INTEGER NOT NULL DEFAULT 0");
  }
  // The number on the receipt. Empty on payments from before each ISP had its own series: those keep SR- and their id.
  if (paymentColumns.size > 0 && !paymentColumns.has("receipt_no")) {
    db.exec("ALTER TABLE payments ADD COLUMN receipt_no TEXT NOT NULL DEFAULT ''");
  }
  // The ISP's GSTIN on the day of the payment, so adding one later does not put GST on earlier receipts. NULL when it was not kept yet.
  if (paymentColumns.size > 0 && !paymentColumns.has("seller_gstin")) {
    db.exec("ALTER TABLE payments ADD COLUMN seller_gstin TEXT");
  }
  // The days the bill was for. Empty on payments from before they were kept, whose receipts stay as they were.
  if (paymentColumns.size > 0 && !paymentColumns.has("billed_from")) {
    db.exec("ALTER TABLE payments ADD COLUMN billed_from TEXT NOT NULL DEFAULT ''");
    db.exec("ALTER TABLE payments ADD COLUMN billed_to TEXT NOT NULL DEFAULT ''");
  }
  // On a bill closed with money received earlier: the ids of the payments that money came from. NULL on payments from before this was kept, whose receipts stay as they were.
  if (paymentColumns.size > 0 && !paymentColumns.has("paid_from")) {
    db.exec("ALTER TABLE payments ADD COLUMN paid_from TEXT");
  }
  // A trigger, so no way of recording a payment can miss its number or use one twice. The year starts on 1 April.
  // A bill closed with money received earlier brings in nothing, so it gets no number: the money is on an earlier receipt.
  db.exec(`
    DROP TRIGGER IF EXISTS payment_receipt_no;
    DROP TRIGGER IF EXISTS payment_from_advance;
    CREATE TABLE IF NOT EXISTS receipt_counters (
      provider_id INTEGER NOT NULL,
      year TEXT NOT NULL,
      last INTEGER NOT NULL,
      PRIMARY KEY (provider_id, year)
    );
    CREATE TRIGGER IF NOT EXISTS payment_receipt_no AFTER INSERT ON payments WHEN NEW.receipt_no = '' AND NEW.method <> 'Advance' BEGIN
      INSERT INTO receipt_counters (provider_id, year, last)
        SELECT u.provider_id, printf('%02d-%02d', y.n % 100, (y.n + 1) % 100), 1
        FROM customers c
        JOIN users u ON u.id = c.user_id
        JOIN (SELECT CAST(substr(NEW.paid_at, 1, 4) AS INTEGER) - (substr(NEW.paid_at, 6, 2) < '04') AS n) y
        WHERE c.id = NEW.customer_id
        ON CONFLICT (provider_id, year) DO UPDATE SET last = last + 1;
      UPDATE payments SET
        receipt_no = (
          SELECT 'SR/' || r.year || '/' || printf('%05d', r.last)
          FROM customers c
          JOIN users u ON u.id = c.user_id
          JOIN (SELECT CAST(substr(NEW.paid_at, 1, 4) AS INTEGER) - (substr(NEW.paid_at, 6, 2) < '04') AS n) y
          JOIN receipt_counters r ON r.provider_id = u.provider_id AND r.year = printf('%02d-%02d', y.n % 100, (y.n + 1) % 100)
          WHERE c.id = NEW.customer_id
        ),
        seller_gstin = (SELECT p.gstin FROM customers c JOIN users u ON u.id = c.user_id JOIN providers p ON p.id = u.provider_id WHERE c.id = NEW.customer_id),
        paid_from = COALESCE(NEW.paid_from, '')
      WHERE id = NEW.id;
    END;
    CREATE TRIGGER payment_from_advance AFTER INSERT ON payments WHEN NEW.method = 'Advance' BEGIN
      UPDATE payments SET
        seller_gstin = (SELECT p.gstin FROM customers c JOIN users u ON u.id = c.user_id JOIN providers p ON p.id = u.provider_id WHERE c.id = NEW.customer_id)
      WHERE id = NEW.id;
    END;
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS cancelled_payments (
      id INTEGER PRIMARY KEY,
      customer_id INTEGER NOT NULL,
      amount INTEGER NOT NULL,
      method TEXT NOT NULL,
      reference TEXT NOT NULL,
      paid_at TEXT NOT NULL,
      reason TEXT NOT NULL,
      cancelled_at TEXT NOT NULL,
      cancelled_by TEXT NOT NULL,
      receipt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_cancelled_payments_customer ON cancelled_payments(customer_id);
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS customer_charges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      kind TEXT NOT NULL,
      label TEXT NOT NULL,
      frequency TEXT NOT NULL CHECK(frequency IN ('once', 'recurring')),
      amount INTEGER NOT NULL,
      billed INTEGER NOT NULL DEFAULT 0,
      tax_included INTEGER NOT NULL DEFAULT 1,
      tax_percent INTEGER NOT NULL DEFAULT 0
    );
  `);
  const chargeColumns = columnNames(db, "customer_charges");
  if (chargeColumns.size > 0 && !chargeColumns.has("tax_included")) {
    db.exec("ALTER TABLE customer_charges ADD COLUMN tax_included INTEGER NOT NULL DEFAULT 1");
  }
  if (chargeColumns.size > 0 && !chargeColumns.has("tax_percent")) {
    db.exec("ALTER TABLE customer_charges ADD COLUMN tax_percent INTEGER NOT NULL DEFAULT 0");
  }
  if (chargeColumns.size > 0 && !chargeColumns.has("bill_cycle")) {
    db.exec("ALTER TABLE customer_charges ADD COLUMN bill_cycle TEXT NOT NULL DEFAULT ''");
  }
  if (chargeColumns.size > 0 && !chargeColumns.has("activated_on")) {
    db.exec("ALTER TABLE customer_charges ADD COLUMN activated_on TEXT NOT NULL DEFAULT ''");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS billing_changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      changed_by TEXT NOT NULL,
      item TEXT NOT NULL,
      name TEXT NOT NULL,
      action TEXT NOT NULL CHECK(action IN ('added', 'changed', 'removed')),
      fields TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_billing_changes_customer ON billing_changes(customer_id, id);
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS customer_discounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      applies_to TEXT NOT NULL,
      mode TEXT NOT NULL CHECK(mode IN ('amount', 'percent')),
      value INTEGER NOT NULL
    );
  `);
  const discountColumns = columnNames(db, "customer_discounts");
  if (discountColumns.size > 0 && !discountColumns.has("frequency")) {
    db.exec("ALTER TABLE customer_discounts ADD COLUMN frequency TEXT NOT NULL DEFAULT 'recurring'");
  }
  if (discountColumns.size > 0 && !discountColumns.has("billed")) {
    db.exec("ALTER TABLE customer_discounts ADD COLUMN billed INTEGER NOT NULL DEFAULT 0");
  }
  if (discountColumns.size > 0 && !discountColumns.has("activated_on")) {
    db.exec("ALTER TABLE customer_discounts ADD COLUMN activated_on TEXT NOT NULL DEFAULT ''");
  }
  if (discountColumns.size > 0 && !discountColumns.has("renews_on")) {
    db.exec("ALTER TABLE customer_discounts ADD COLUMN renews_on TEXT NOT NULL DEFAULT ''");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS customer_extra_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      plan_id INTEGER NOT NULL,
      bill_cycle TEXT NOT NULL,
      tax_included INTEGER NOT NULL DEFAULT 1,
      tax_percent INTEGER NOT NULL DEFAULT 0
    );
  `);
  const extraColumns = columnNames(db, "customer_extra_plans");
  if (extraColumns.size > 0 && !extraColumns.has("amount")) {
    db.exec("ALTER TABLE customer_extra_plans ADD COLUMN amount INTEGER NOT NULL DEFAULT 0");
  }
  if (extraColumns.size > 0 && !extraColumns.has("activated_on")) {
    db.exec("ALTER TABLE customer_extra_plans ADD COLUMN activated_on TEXT NOT NULL DEFAULT ''");
  }
  if (extraColumns.size > 0 && !extraColumns.has("renews_on")) {
    db.exec("ALTER TABLE customer_extra_plans ADD COLUMN renews_on TEXT NOT NULL DEFAULT ''");
  }

  const deskColumns = columnNames(db, "desk_payments");
  if (deskColumns.size > 0 && !deskColumns.has("unbilled_overage")) {
    db.exec("ALTER TABLE desk_payments ADD COLUMN unbilled_overage INTEGER NOT NULL DEFAULT 0");
  }
  if (deskColumns.size > 0 && !deskColumns.has("unbilled_carried")) {
    db.exec("ALTER TABLE desk_payments ADD COLUMN unbilled_carried INTEGER NOT NULL DEFAULT 0");
  }
  if (deskColumns.size > 0 && !deskColumns.has("prior_overage")) {
    db.exec("ALTER TABLE desk_payments ADD COLUMN prior_overage INTEGER NOT NULL DEFAULT 0");
  }
  if (deskColumns.size > 0 && !deskColumns.has("prior_period")) {
    db.exec("ALTER TABLE desk_payments ADD COLUMN prior_period TEXT NOT NULL DEFAULT ''");
  }
  if (deskColumns.size > 0 && !deskColumns.has("staff_overage_amount")) {
    db.exec("ALTER TABLE desk_payments ADD COLUMN staff_overage_amount INTEGER NOT NULL DEFAULT 0");
  }
  if (deskColumns.size > 0 && !deskColumns.has("unbilled_staff")) {
    db.exec("ALTER TABLE desk_payments ADD COLUMN unbilled_staff INTEGER NOT NULL DEFAULT 0");
  }
  if (deskColumns.size > 0 && !deskColumns.has("prior_staff_overage")) {
    db.exec("ALTER TABLE desk_payments ADD COLUMN prior_staff_overage INTEGER NOT NULL DEFAULT 0");
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS platform_profile (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      legal_name TEXT NOT NULL,
      gstin TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS desk_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_id INTEGER NOT NULL,
      period TEXT NOT NULL,
      plan_label TEXT NOT NULL,
      plan_amount INTEGER NOT NULL,
      overage_amount INTEGER NOT NULL,
      taxable INTEGER NOT NULL,
      tax INTEGER NOT NULL,
      total INTEGER NOT NULL,
      gst_mode TEXT NOT NULL CHECK(gst_mode IN ('none', 'cgst', 'igst')),
      seller_name TEXT NOT NULL,
      seller_gstin TEXT NOT NULL DEFAULT '',
      seller_address TEXT NOT NULL DEFAULT '',
      seller_city TEXT NOT NULL DEFAULT '',
      seller_state TEXT NOT NULL DEFAULT '',
      seller_phone TEXT NOT NULL DEFAULT '',
      seller_email TEXT NOT NULL DEFAULT '',
      buyer_name TEXT NOT NULL,
      buyer_gstin TEXT NOT NULL DEFAULT '',
      buyer_address TEXT NOT NULL DEFAULT '',
      buyer_city TEXT NOT NULL DEFAULT '',
      buyer_state TEXT NOT NULL DEFAULT '',
      buyer_phone TEXT NOT NULL DEFAULT '',
      method TEXT NOT NULL DEFAULT '',
      reference TEXT NOT NULL DEFAULT '',
      paid_at TEXT NOT NULL DEFAULT '',
      issued_at TEXT NOT NULL,
      unbilled_overage INTEGER NOT NULL DEFAULT 0,
      unbilled_carried INTEGER NOT NULL DEFAULT 0,
      prior_overage INTEGER NOT NULL DEFAULT 0,
      prior_period TEXT NOT NULL DEFAULT '',
      staff_overage_amount INTEGER NOT NULL DEFAULT 0,
      unbilled_staff INTEGER NOT NULL DEFAULT 0,
      prior_staff_overage INTEGER NOT NULL DEFAULT 0,
      UNIQUE(provider_id, period)
    );
  `);
  db.prepare(
    `INSERT OR IGNORE INTO platform_profile (id, legal_name, email) VALUES (1, 'Zignal Connect', ?)`,
  ).run(DEMO_OPERATOR.email);

  db.exec(`
    CREATE TABLE IF NOT EXISTS upgrade_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_id INTEGER NOT NULL,
      product_plan TEXT NOT NULL,
      subscriber_base INTEGER NOT NULL,
      plan_label TEXT NOT NULL,
      plan_amount INTEGER NOT NULL,
      tax INTEGER NOT NULL,
      total INTEGER NOT NULL,
      gst_mode TEXT NOT NULL CHECK(gst_mode IN ('none', 'cgst', 'igst')),
      status TEXT NOT NULL CHECK(status IN ('pending', 'paid')) DEFAULT 'pending',
      created_at TEXT NOT NULL,
      paid_at TEXT NOT NULL DEFAULT '',
      billing_term TEXT NOT NULL DEFAULT 'monthly',
      promo_code TEXT NOT NULL DEFAULT '',
      promo_off INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS plan_coupons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      mode TEXT NOT NULL CHECK(mode IN ('amount', 'percent')),
      value INTEGER NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      provider_id INTEGER NOT NULL DEFAULT 0,
      deactivated_at TEXT NOT NULL DEFAULT ''
    );
  `);
  ensureDeskTerms(db);
}

/**
 * Desk fees with the days they are for, and plans paid online in the same list.
 * Older invoices were one a calendar month. Each gets the month from the ISP's own fee day, and its amounts stay as they were.
 */
function ensureDeskTerms(db: DatabaseSync) {
  if (columnNames(db, "desk_payments").has("covers_from")) return;
  const orderColumns = columnNames(db, "upgrade_orders");
  db.exec("BEGIN");
  try {
    for (const name of ["gateway_order_id", "gateway_payment_id", "invoice"]) {
      if (!orderColumns.has(name)) db.exec(`ALTER TABLE upgrade_orders ADD COLUMN ${name} TEXT NOT NULL DEFAULT ''`);
    }
    db.exec("ALTER TABLE upgrade_orders ADD COLUMN desk_payment_id INTEGER NOT NULL DEFAULT 0");
    // One row a month was a rule of the table itself, so the table is written again without it.
    const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'desk_payments'").get() as { sql: string };
    db.exec(sql.replace(/desk_payments/, "desk_payments_next").replace(/,\s*UNIQUE\s*\(provider_id, period\)/, ""));
    db.exec("INSERT INTO desk_payments_next SELECT * FROM desk_payments");
    db.exec("DROP TABLE desk_payments");
    db.exec("ALTER TABLE desk_payments_next RENAME TO desk_payments");
    for (const name of ["covers_from", "covers_to", "term", "ended_on", "voided_at", "reported_at", "reported_method", "reported_reference", "report_note"]) {
      db.exec(`ALTER TABLE desk_payments ADD COLUMN ${name} TEXT NOT NULL DEFAULT ''`);
    }
    db.exec("ALTER TABLE desk_payments ADD COLUMN order_id INTEGER NOT NULL DEFAULT 0");
    db.exec("CREATE UNIQUE INDEX idx_desk_payments_month ON desk_payments(provider_id, period) WHERE order_id = 0");
    db.exec("CREATE UNIQUE INDEX idx_desk_payments_order ON desk_payments(order_id) WHERE order_id > 0");

    const invoices = db
      .prepare("SELECT d.id, d.period, substr(CASE WHEN p.trial_ends <> '' THEN p.trial_ends ELSE p.created_at END, 9, 2) AS day FROM desk_payments d JOIN providers p ON p.id = d.provider_id")
      .all() as { id: number; period: string; day: string }[];
    const cover = db.prepare("UPDATE desk_payments SET covers_from = ?, covers_to = ? WHERE id = ?");
    for (const row of invoices) {
      const offset = Math.max(1, Number(row.day) || 1) - 1;
      const next = addMonths(`${row.period}-01`, 1);
      const lastOf = (month: string) => addDays(addMonths(month, 1), -1);
      const on = (month: string) => (addDays(month, offset) > lastOf(month) ? lastOf(month) : addDays(month, offset));
      cover.run(on(`${row.period}-01`), on(next), row.id);
    }

    const orders = db.prepare("SELECT * FROM upgrade_orders WHERE status = 'paid' AND paid_at <> '' ORDER BY provider_id, paid_at, id").all() as {
      id: number;
      provider_id: number;
      plan_label: string;
      plan_amount: number;
      promo_off: number;
      tax: number;
      total: number;
      gst_mode: string;
      paid_at: string;
      billing_term: string;
      gateway_payment_id: string;
    }[];
    const save = db.prepare(
      `INSERT INTO desk_payments (
         provider_id, period, plan_label, plan_amount, overage_amount, taxable, tax, total, gst_mode,
         seller_name, seller_gstin, seller_address, seller_city, seller_state, seller_phone, seller_email,
         buyer_name, buyer_gstin, buyer_address, buyer_city, buyer_state, buyer_phone,
         method, reference, paid_at, issued_at, covers_from, covers_to, ended_on, term, order_id)
       SELECT p.id, ?, ?, ?, 0, ?, ?, ?, ?, z.legal_name, CASE WHEN ? = 'none' THEN '' ELSE z.gstin END, z.address, z.city, z.state, z.phone, z.email,
              p.name, p.gstin, p.address, p.city, p.state, p.support_phone, ?, ?, ?, ?, ?, ?, ?, ?, ?
       FROM providers p, platform_profile z WHERE p.id = ? AND z.id = 1`,
    );
    orders.forEach((order, index) => {
      const from = order.paid_at.slice(0, 10);
      const to = addMonths(from, order.billing_term === "yearly" ? 12 : order.billing_term === "quarterly" ? 3 : 1);
      const later = orders[index + 1]?.provider_id === order.provider_id ? orders[index + 1].paid_at.slice(0, 10) : "";
      const net = Math.max(0, order.plan_amount - order.promo_off);
      const total = Math.max(0, order.total - order.promo_off);
      save.run(
        from.slice(0, 7), order.plan_label, net, net, order.tax, total, order.gst_mode, order.gst_mode,
        total > 0 ? "Razorpay" : "Promo", order.gateway_payment_id, order.paid_at, order.paid_at,
        from, to, later && later < to ? later : "", order.billing_term, order.id, order.provider_id,
      );
    });
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function ensureLineStatuses(db: DatabaseSync) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'customers'").get() as
    | { sql: string }
    | undefined;
  if (!row || row.sql.includes("'disconnected'")) return;
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec("DROP TABLE IF EXISTS customers_next");
  db.exec(`
    CREATE TABLE customers_next (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id),
      mobile TEXT NOT NULL,
      address TEXT NOT NULL,
      city TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('active', 'suspended', 'disconnected', 'collection', 'write_off')),
      plan_id INTEGER NOT NULL REFERENCES plans(id),
      renew_date TEXT NOT NULL,
      installation_date TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      area TEXT NOT NULL DEFAULT ''
    );
  `);
  db.exec(`
    INSERT INTO customers_next (id, user_id, mobile, address, city, status, plan_id, renew_date, installation_date, notes, area)
    SELECT id, user_id, mobile, address, city, status, plan_id, renew_date, installation_date, notes, area FROM customers
  `);
  db.exec("DROP TABLE customers");
  db.exec("ALTER TABLE customers_next RENAME TO customers");
  db.exec("CREATE INDEX IF NOT EXISTS idx_customers_renew ON customers(renew_date)");
  db.exec("PRAGMA foreign_keys = ON");
}

function ensurePlatformAdmin(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS platform_admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
  const existing = db.prepare("SELECT id FROM platform_admins WHERE email = ?").get(ZIGNAL_ADMIN_EMAIL) as { id: number } | undefined;
  if (existing) return;
  db.prepare("INSERT INTO platform_admins (email, password_hash, name, created_at) VALUES (?, ?, ?, ?)").run(
    ZIGNAL_ADMIN_EMAIL,
    ZIGNAL_ADMIN_PASSWORD_HASH,
    ZIGNAL_ADMIN_NAME,
    nowStamp(),
  );
}

const PUBLISHED_DEMO_PASSWORDS = ["admin123", "welcome123"];

function retirePublishedDemoLogins(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  const retired = db.prepare("SELECT value FROM app_meta WHERE key = ?").get("published_demo_logins_retired") as
    | { value: string }
    | undefined;
  if (!retired) {
    const users = db.prepare("SELECT id, password_hash FROM users").all() as { id: number; password_hash: string }[];
    const clearLogin = db.prepare("UPDATE users SET password_hash = ?, login_password = '' WHERE id = ?");
    for (const user of users) {
      const published = PUBLISHED_DEMO_PASSWORDS.some((password) => verifyPassword(password, user.password_hash));
      if (!published) continue;
      clearLogin.run(hashPassword(crypto.randomBytes(24).toString("base64url")), user.id);
    }
    db.prepare("INSERT INTO app_meta (key, value) VALUES ('published_demo_logins_retired', '1')").run();
  }

  const rotated = db.prepare("SELECT value FROM app_meta WHERE key = ?").get("zignal_admin_password_set") as
    | { value: string }
    | undefined;
  if (!rotated) {
    const operator = db.prepare("SELECT id, password_hash FROM platform_admins WHERE email = ?").get(ZIGNAL_ADMIN_EMAIL) as
      | { id: number; password_hash: string }
      | undefined;
    if (operator && verifyPassword("zignal123", operator.password_hash)) {
      db.prepare("UPDATE platform_admins SET password_hash = ? WHERE id = ?").run(ZIGNAL_ADMIN_PASSWORD_HASH, operator.id);
    }
    db.prepare("INSERT INTO app_meta (key, value) VALUES ('zignal_admin_password_set', '1')").run();
  }
}

function ensureSupportStatuses(db: DatabaseSync) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'support_requests'").get() as
    | { sql: string }
    | undefined;
  if (!row || row.sql.includes("'cancelled'")) return;
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec("DROP TABLE IF EXISTS support_requests_next");
  db.exec(`
    CREATE TABLE support_requests_next (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      mobile TEXT NOT NULL,
      message TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('new', 'in_progress', 'closed', 'cancelled', 'duplicate')),
      reply TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      resolved_at TEXT NOT NULL DEFAULT '',
      priority TEXT NOT NULL DEFAULT '',
      topic TEXT NOT NULL DEFAULT ''
    );
  `);
  db.exec(`
    INSERT INTO support_requests_next
      (id, provider_id, user_id, mobile, message, status, reply, created_at, updated_at, resolved_at, priority, topic)
    SELECT id, provider_id, user_id, mobile, message,
      CASE status
        WHEN 'open' THEN 'new'
        WHEN 'resolved' THEN 'closed'
        WHEN 'in_progress' THEN 'in_progress'
        WHEN 'new' THEN 'new'
        WHEN 'closed' THEN 'closed'
        WHEN 'cancelled' THEN 'cancelled'
        WHEN 'duplicate' THEN 'duplicate'
        ELSE 'new'
      END,
      reply, created_at, updated_at,
      CASE
        WHEN status IN ('resolved', 'closed', 'cancelled', 'duplicate') THEN CASE WHEN resolved_at = '' THEN updated_at ELSE resolved_at END
        ELSE ''
      END,
      priority, topic
    FROM support_requests
  `);
  db.exec("DROP TABLE support_requests");
  db.exec("ALTER TABLE support_requests_next RENAME TO support_requests");
  db.exec("PRAGMA foreign_keys = ON");
}

function ensureComplaintDesk(db: DatabaseSync) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'complaints'").get() as
    | { sql: string }
    | undefined;
  if (!row || row.sql.includes("'new'") || row.sql.includes("'cancelled'")) return;
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec("DROP TABLE IF EXISTS complaints_next");
  db.exec(`
    CREATE TABLE complaints_next (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      category TEXT NOT NULL,
      details TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('new', 'assigned', 'pending', 'resolved')),
      provider_note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      assignee_id INTEGER,
      resolved_at TEXT NOT NULL DEFAULT '',
      sla_hours INTEGER NOT NULL DEFAULT 24
    );
  `);
  db.exec(`
    INSERT INTO complaints_next
      (id, customer_id, category, details, status, provider_note, created_at, updated_at, resolved_at, sla_hours)
    SELECT id, customer_id, category, details,
      CASE status WHEN 'open' THEN 'new' WHEN 'in_progress' THEN 'assigned' WHEN 'resolved' THEN 'resolved' ELSE 'new' END,
      provider_note, created_at, updated_at,
      CASE WHEN status = 'resolved' THEN updated_at ELSE '' END,
      CASE category WHEN 'no_internet' THEN 4 WHEN 'drops' THEN 8 WHEN 'slow' THEN 24 ELSE 48 END
    FROM complaints
  `);
  db.exec("DROP TABLE complaints");
  db.exec("ALTER TABLE complaints_next RENAME TO complaints");
  db.exec("PRAGMA foreign_keys = ON");
}

function ensureComplaintOutcomes(db: DatabaseSync) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'complaints'").get() as
    | { sql: string }
    | undefined;
  if (!row || row.sql.includes("'cancelled'")) return;
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec("DROP TABLE IF EXISTS complaints_next");
  db.exec(`
    CREATE TABLE complaints_next (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      category TEXT NOT NULL,
      details TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('open', 'in_progress', 'closed', 'cancelled', 'duplicate')),
      provider_note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      assignee_id INTEGER,
      resolved_at TEXT NOT NULL DEFAULT '',
      sla_hours INTEGER NOT NULL DEFAULT 24
    );
  `);
  db.exec(`
    INSERT INTO complaints_next
      (id, customer_id, category, details, status, provider_note, created_at, updated_at, resolved_at, sla_hours)
    SELECT id, customer_id, category, details,
      CASE status
        WHEN 'new' THEN 'open'
        WHEN 'assigned' THEN 'in_progress'
        WHEN 'pending' THEN 'in_progress'
        WHEN 'resolved' THEN 'closed'
        WHEN 'open' THEN 'open'
        WHEN 'in_progress' THEN 'in_progress'
        WHEN 'closed' THEN 'closed'
        WHEN 'cancelled' THEN 'cancelled'
        WHEN 'duplicate' THEN 'duplicate'
        ELSE 'open'
      END,
      provider_note, created_at, updated_at,
      CASE
        WHEN status IN ('resolved', 'closed', 'cancelled', 'duplicate') THEN CASE WHEN resolved_at = '' THEN updated_at ELSE resolved_at END
        ELSE ''
      END,
      sla_hours
    FROM complaints
  `);
  db.exec("DROP TABLE complaints");
  db.exec("ALTER TABLE complaints_next RENAME TO complaints");
  db.exec("PRAGMA foreign_keys = ON");
}

function hoursAgo(hours: number) {
  return nowStamp(Date.now() - hours * 60 * 60 * 1000);
}

function seedDemoComplaints(db: DatabaseSync) {
  const owner = db.prepare("SELECT id, provider_id FROM users WHERE email = ?").get(DEMO_ADMIN.email) as
    | { id: number; provider_id: number }
    | undefined;
  if (!owner?.provider_id) return;
  const existing = db
    .prepare(
      `SELECT COUNT(*) AS n
       FROM complaints k
       JOIN customers c ON c.id = k.customer_id
       JOIN users u ON u.id = c.user_id
       WHERE u.provider_id = ?`,
    )
    .get(owner.provider_id) as { n: number };
  if (existing.n > 0) return;
  const customers = db
    .prepare(
      `SELECT c.id FROM customers c
       JOIN users u ON u.id = c.user_id
       WHERE u.provider_id = ?
       ORDER BY c.id
       LIMIT 5`,
    )
    .all(owner.provider_id) as { id: number }[];
  if (customers.length < 4) return;
  const insert = db.prepare(
    `INSERT INTO complaints
      (customer_id, category, details, status, provider_note, created_at, updated_at, assignee_id, resolved_at, sla_hours)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const samples = [
    {
      customer_id: customers[0].id,
      category: "no_internet",
      details: "The line has been down since this morning. The ONT power light is red and the Wi-Fi light is off.",
      status: "open",
      note: "",
      created: hoursAgo(1),
      assignee: null,
      resolved: "",
      sla: 4,
    },
    {
      customer_id: customers[1].id,
      category: "drops",
      details: "The connection drops every few minutes after 7pm. It comes back on its own after a restart.",
      status: "in_progress",
      note: "Field visit booked for this evening.",
      created: hoursAgo(6),
      assignee: owner.id,
      resolved: "",
      sla: 8,
    },
    {
      customer_id: customers[2].id,
      category: "slow",
      details: "A speed test stays under 10 Mbps on the 300 Mbps plan, on both Wi-Fi and the LAN cable.",
      status: "in_progress",
      note: "Waiting for the subscriber to confirm a time for the line test.",
      created: hoursAgo(30),
      assignee: owner.id,
      resolved: "",
      sla: 24,
    },
    {
      customer_id: customers[3].id,
      category: "no_internet",
      details: "No internet after yesterday's rain. The link light on the router was off.",
      status: "closed",
      note: "Fibre joint was reseated. The line tested at the plan speed.",
      created: hoursAgo(50),
      assignee: owner.id,
      resolved: hoursAgo(47),
      sla: 4,
    },
    {
      customer_id: customers[Math.min(4, customers.length - 1)].id,
      category: "other",
      details: "The router was replaced, but the old Wi-Fi name did not come back and the TV box cannot find the line.",
      status: "closed",
      note: "New router configured and the TV box was paired again.",
      created: hoursAgo(80),
      assignee: owner.id,
      resolved: hoursAgo(20),
      sla: 48,
    },
  ];
  db.exec("BEGIN");
  try {
    for (const sample of samples) {
      insert.run(
        sample.customer_id,
        sample.category,
        sample.details,
        sample.status,
        sample.note,
        sample.created,
        sample.resolved || sample.created,
        sample.assignee,
        sample.resolved,
        sample.sla,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Gives every subscriber without a user_id one, unique on its desk, such as amehta1. */
let userCodesFilled = false;

function backfillUserCodes(db: DatabaseSync) {
  if (userCodesFilled) return;
  userCodesFilled = true;
  const blank = db
    .prepare(
      `SELECT c.id, u.name, u.provider_id FROM customers c JOIN users u ON u.id = c.user_id
       WHERE c.user_code = '' ORDER BY c.id`,
    )
    .all() as { id: number; name: string; provider_id: number | null }[];
  if (blank.length === 0) return;
  const takenByDesk = new Map<number, Set<string>>();
  const takenFor = (providerId: number) => {
    let taken = takenByDesk.get(providerId);
    if (!taken) {
      taken = new Set(
        (
          db
            .prepare(
              `SELECT lower(c.user_code) AS code FROM customers c JOIN users u ON u.id = c.user_id
               WHERE u.provider_id = ? AND c.user_code <> ''`,
            )
            .all(providerId) as { code: string }[]
        ).map((row) => row.code),
      );
      takenByDesk.set(providerId, taken);
    }
    return taken;
  };
  const update = db.prepare("UPDATE customers SET user_code = ? WHERE id = ?");
  db.exec("BEGIN");
  try {
    for (const row of blank) {
      const taken = takenFor(row.provider_id ?? 0);
      const code = nextFreeUserId(userIdBase(row.name), taken);
      taken.add(code);
      update.run(code, row.id);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

const CODED_TABLES: { table: string; category: CodeCategory; only: string }[] = [
  // A custom plan made for one subscriber is unlisted and never shows a code.
  { table: "plans", category: "RC", only: "AND listed = 1" },
  { table: "charge_catalogue", category: "NRC", only: "" },
  { table: "discount_catalogue", category: "DSC", only: "" },
];

/**
 * Gives every catalogue item a code, unique on its desk, such as RC001.
 * Runs at the end of migrate, once plans has its provider_id and both catalogue tables exist.
 * SQLite allows a partial UNIQUE only as an index, not inside CREATE TABLE.
 */
function ensureCatalogueCodes(db: DatabaseSync) {
  if (!columnNames(db, "plans").has("listed")) {
    db.exec("ALTER TABLE plans ADD COLUMN listed INTEGER NOT NULL DEFAULT 1");
  }
  for (const { table, category, only } of CODED_TABLES) {
    if (!columnNames(db, table).has("code")) db.exec(`ALTER TABLE ${table} ADD COLUMN code TEXT NOT NULL DEFAULT ''`);
    const blank = db.prepare(`SELECT id, provider_id FROM ${table} WHERE code = '' ${only} ORDER BY id`).all() as {
      id: number;
      provider_id: number;
    }[];
    if (blank.length > 0) {
      const takenByDesk = new Map<number, Set<number>>();
      const coded = db.prepare(`SELECT provider_id, code FROM ${table} WHERE code <> ''`).all() as { provider_id: number; code: string }[];
      const takenFor = (providerId: number) => {
        const taken = takenByDesk.get(providerId) ?? new Set<number>();
        takenByDesk.set(providerId, taken);
        return taken;
      };
      for (const row of coded) takenFor(row.provider_id).add(codeNumber(row.code) ?? 0);
      const update = db.prepare(`UPDATE ${table} SET code = ? WHERE id = ?`);
      db.exec("BEGIN");
      try {
        for (const row of blank) {
          const taken = takenFor(row.provider_id);
          const code = nextFreeCode(category, taken);
          taken.add(codeNumber(code) ?? 0);
          update.run(code, row.id);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_${table}_code ON ${table}(provider_id, code) WHERE code <> ''`);
  }
}

/**
 * Extra plans and recurring charges used to be on every bill, and their renewal dates never moved.
 * Runs once, when charges get a renewal date: everything up to the last bill was already charged, so each line starts at its next renewal.
 */
function ensureLineRenewals(db: DatabaseSync) {
  if (columnNames(db, "customer_charges").has("renews_on")) return;
  type Row = { id: number; bill_cycle: string; activated_on: string; renews_on: string; renew_date: string; installation_date: string; account_cycle: string };
  const next = (row: Row) => {
    const bill = { renews: row.renew_date, cycle: row.account_cycle };
    if (!isDate(row.renews_on)) return firstRenewal(isDate(row.activated_on) ? row.activated_on : row.installation_date, row.bill_cycle, bill);
    // The account's cycle is what payments moved the renewal date by, so one cycle back is the last bill.
    return renewalAfterBill(row.renews_on, row.bill_cycle, renewalBefore(bill));
  };
  db.exec("BEGIN");
  try {
    db.exec("ALTER TABLE customer_charges ADD COLUMN renews_on TEXT NOT NULL DEFAULT ''");
    for (const [table, only] of [["customer_extra_plans", ""], ["customer_charges", "WHERE l.frequency = 'recurring' AND l.bill_cycle <> ''"]]) {
      const rows = db
        .prepare(
          `SELECT l.id, l.bill_cycle, l.activated_on, l.renews_on, c.renew_date, c.installation_date, c.bill_cycle AS account_cycle
           FROM ${table} l JOIN customers c ON c.id = l.customer_id ${only}`,
        )
        .all() as unknown as Row[];
      const save = db.prepare(`UPDATE ${table} SET renews_on = ? WHERE id = ?`);
      for (const row of rows) save.run(next(row), row.id);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

const BILL_DAYS = [
  { table: "customers", due: "renew_date", start: "installation_date" },
  { table: "customer_extra_plans", due: "renews_on", start: "activated_on" },
  { table: "customer_charges", due: "renews_on", start: "activated_on" },
];

/**
 * The fee for extra subscribers follows the highest number a desk had in the month, so marking people as left, or writing
 * them off, just before the fee is settled does not lower it. The number only falls here, so it is kept right before each fall.
 * A trial is free, so the number in it does not count. Days are Indian ones, as in `todayISO`.
 */
function ensurePeaks(db: DatabaseSync) {
  const columns = columnNames(db, "providers");
  if (!columns.has("peak_month")) db.exec("ALTER TABLE providers ADD COLUMN peak_month TEXT NOT NULL DEFAULT ''");
  if (!columns.has("peak_customers")) db.exec("ALTER TABLE providers ADD COLUMN peak_customers INTEGER NOT NULL DEFAULT 0");
  const today = "date('now', '+330 minutes')";
  const month = `substr(${today}, 1, 7)`;
  const count = "(SELECT COUNT(*) FROM users u JOIN customers c ON c.user_id = u.id WHERE u.provider_id = providers.id AND c.left_on = '' AND c.status <> 'write_off')";
  db.exec(`CREATE TRIGGER IF NOT EXISTS customers_peak BEFORE UPDATE OF status, left_on ON customers
    WHEN OLD.left_on = '' AND OLD.status <> 'write_off' AND (NEW.left_on <> '' OR NEW.status = 'write_off') BEGIN
    UPDATE providers SET peak_customers = MAX(${count}, CASE WHEN peak_month = ${month} THEN peak_customers ELSE 0 END), peak_month = ${month}
      WHERE id = (SELECT provider_id FROM users WHERE id = OLD.user_id) AND (trial_ends = '' OR trial_ends < ${today});
  END`);
}

/**
 * `bill_day` is the real day of the month a line is due, so 28 February goes on to 31 March for a line of the 31st.
 * Triggers keep it, so no way of changing a due date can forget it. It changes with the due date, except on the last day
 * of a month: that date can stand for a later day, taken from a new start date, the day before, or the start date.
 */
function ensureBillDays(db: DatabaseSync) {
  if (!columnNames(db, "customers").has("bill_day")) startBillDays(db);
  // A start belongs to one bill. Whoever moves the due date and wants to keep it saves it again after that.
  db.exec(`CREATE TRIGGER IF NOT EXISTS customers_bill_from AFTER UPDATE OF renew_date ON customers WHEN NEW.renew_date <> OLD.renew_date AND NEW.bill_from <> '' BEGIN
    UPDATE customers SET bill_from = '' WHERE id = NEW.id;
  END`);
  // Extra plans and recurring charges that were changed during a bill, as the main plan has it.
  for (const table of ["customer_extra_plans", "customer_charges"]) {
    const columns = columnNames(db, table);
    for (const name of ["bill_from", "plan_parts"]) if (!columns.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} TEXT NOT NULL DEFAULT ''`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_bill_from AFTER UPDATE OF renews_on ON ${table} WHEN NEW.renews_on <> OLD.renews_on AND NEW.bill_from <> '' BEGIN
      UPDATE ${table} SET bill_from = '' WHERE id = NEW.id;
    END`);
  }
  for (const { table, due, start } of BILL_DAYS) {
    const day = (value: string) => `CAST(substr(${value}, 9, 2) AS INTEGER)`;
    const now = day(`NEW.${due}`);
    const from = day(`NEW.${start}`);
    const last = `NEW.${due} = date(NEW.${due}, 'start of month', '+1 month', '-1 day')`;
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS ${table}_bill_day_new AFTER INSERT ON ${table} BEGIN
        UPDATE ${table} SET bill_day = CASE WHEN ${last} AND ${from} >= ${now} THEN ${from} ELSE ${now} END WHERE id = NEW.id;
      END;
      CREATE TRIGGER IF NOT EXISTS ${table}_bill_day AFTER UPDATE OF ${due} ON ${table} WHEN NEW.${due} <> OLD.${due} BEGIN
        UPDATE ${table} SET bill_day = CASE
          WHEN NOT ${last} THEN ${now}
          WHEN NEW.${start} <> OLD.${start} AND ${from} >= ${now} THEN ${from}
          WHEN OLD.bill_day >= ${now} THEN OLD.bill_day
          WHEN ${from} >= ${now} THEN ${from}
          ELSE ${now} END WHERE id = NEW.id;
      END;
    `);
  }
}

/**
 * Runs once. Bills of the 29th to 31st used to move to the 28th after February and stay there. The real day comes back only
 * where the payments show it: each one moved the due date by exactly one period, back to a bill on the later day.
 * The open bill keeps its date. The one after it is on the real day again.
 */
function startBillDays(db: DatabaseSync) {
  type Person = { id: number; installed: string; renews: string; cycle: string };
  type Paid = { period_start: string; period_end: string; undo: string };
  db.exec("SAVEPOINT bill_days");
  try {
    for (const { table } of BILL_DAYS) db.exec(`ALTER TABLE ${table} ADD COLUMN bill_day INTEGER NOT NULL DEFAULT 0`);
    const people = db.prepare("SELECT id, installation_date AS installed, COALESCE(renew_date, '') AS renews, bill_cycle AS cycle FROM customers").all() as Person[];
    const payments = db.prepare("SELECT period_start, period_end, undo FROM payments WHERE customer_id = ? AND kind = 'full' ORDER BY id DESC");
    const save = db.prepare("UPDATE customers SET bill_day = ? WHERE id = ?");
    for (const person of people) {
      if (!isDate(person.renews)) continue;
      let first = person.renews;
      let whole = true;
      if (billCycleOf(person.cycle).months > 0) {
        for (const paid of payments.all(person.id) as Paid[]) {
          const due = (paid.undo && (JSON.parse(paid.undo) as { renewDate?: string }).renewDate) || paid.period_start;
          whole = isDate(due) && paid.period_end === first && nextDue(due, person.cycle) === first;
          if (!whole) break;
          first = due;
        }
      }
      save.run(Math.max(billDay(person.renews), whole ? billDay(first, person.installed) : billDay(first)), person.id);
    }
    for (const { table } of BILL_DAYS.slice(1)) {
      const lines = db
        .prepare(`SELECT l.id, l.renews_on, l.activated_on, c.renew_date, c.installation_date, c.bill_day FROM ${table} l JOIN customers c ON c.id = l.customer_id WHERE l.renews_on <> ''`)
        .all() as { id: number; renews_on: string; activated_on: string; renew_date: string; installation_date: string; bill_day: number }[];
      const saveLine = db.prepare(`UPDATE ${table} SET bill_day = ? WHERE id = ?`);
      for (const line of lines) {
        saveLine.run(line.renews_on === line.renew_date ? line.bill_day : billDay(line.renews_on, line.activated_on || line.installation_date), line.id);
      }
    }
    db.exec("RELEASE bill_days");
  } catch (error) {
    db.exec("ROLLBACK TO bill_days");
    db.exec("RELEASE bill_days");
    throw error;
  }
}

/**
 * Runs once, when the app starts to count the days a line is off. Until then a late payment restarted the bill from the
 * day of payment, so nobody minded two kinds of rows that matter now:
 * lines that are off get the day they were cut, or else the due date, which bills them as before;
 * and a subscriber added with an old installation date and never billed starts at the latest due date, not at the first ever.
 */
function startOffDays(db: DatabaseSync) {
  db.exec("SAVEPOINT off_days");
  try {
    db.exec("ALTER TABLE customers ADD COLUMN off_since TEXT NOT NULL DEFAULT ''");
    db.exec("ALTER TABLE customers ADD COLUMN off_days INTEGER NOT NULL DEFAULT 0");
    // A file too old to know part payments counts every payment.
    const full = columnNames(db, "payments").has("kind") ? "AND pay.kind = 'full'" : "";
    const unpaid = db
      .prepare(
        `SELECT id, installation_date AS installed, renew_date AS renews, CASE WHEN plan_cycle <> '' THEN plan_cycle ELSE bill_cycle END AS cycle FROM customers c
         WHERE renew_date < ? AND NOT EXISTS (SELECT 1 FROM payments pay WHERE pay.customer_id = c.id ${full})`,
      )
      .all(todayISO()) as { id: number; installed: string; renews: string; cycle: string }[];
    const claims = columnNames(db, "upi_claims").size > 0;
    for (const row of unpaid) {
      if (!isDate(row.installed) || !isDate(row.renews) || nextDue(row.installed, row.cycle) !== row.renews) continue;
      const latest = renewalAfterInstallation(row.installed, row.cycle);
      if (latest === row.renews) continue;
      db.prepare("UPDATE customers SET cut_for = CASE WHEN cut_for = renew_date THEN ? ELSE cut_for END, renew_date = ? WHERE id = ?").run(latest, latest, row.id);
      if (claims) db.prepare("UPDATE upi_claims SET renew_date = ? WHERE customer_id = ? AND renew_date = ? AND status = 'pending'").run(latest, row.id, row.renews);
    }
    db.exec("UPDATE customers SET off_since = COALESCE(renew_date, '') WHERE status <> 'active'");
    if (columnNames(db, "billing_changes").size > 0) {
      db.exec(
        `UPDATE customers SET off_since = cut.at FROM (SELECT customer_id, substr(MAX(created_at), 1, 10) AS at FROM billing_changes WHERE item = 'Line status' GROUP BY customer_id) AS cut
         WHERE cut.customer_id = customers.id AND customers.status = 'disconnected' AND cut.at > customers.renew_date`,
      );
    }
    db.exec("RELEASE off_days");
  } catch (error) {
    db.exec("ROLLBACK TO off_days");
    db.exec("RELEASE off_days");
    throw error;
  }
}

function ensureCustomerTaxColumns(db: DatabaseSync) {
  const columns = columnNames(db, "customers");
  if (columns.size === 0) return;
  const adds: [string, string][] = [
    ["plan_frequency", "TEXT NOT NULL DEFAULT 'recurring'"],
    ["plan_tax_included", "INTEGER NOT NULL DEFAULT 1"],
    ["plan_tax_percent", "INTEGER NOT NULL DEFAULT 0"],
    ["plan_billed", "INTEGER NOT NULL DEFAULT 0"],
    ["invoice_tax_included", "INTEGER NOT NULL DEFAULT 1"],
    ["invoice_tax_percent", "INTEGER NOT NULL DEFAULT 0"],
    ["plan_amount", "INTEGER NOT NULL DEFAULT 0"],
    ["plan_cycle", "TEXT NOT NULL DEFAULT ''"],
    ["plan_label", "TEXT NOT NULL DEFAULT ''"],
    ["line_name", "TEXT NOT NULL DEFAULT ''"],
    ["account_category", "TEXT NOT NULL DEFAULT 'Residential'"],
    ["disconnect_unpaid", "INTEGER NOT NULL DEFAULT 0"],
    ["promise_on", "TEXT NOT NULL DEFAULT ''"],
    ["promise_was_down", "INTEGER NOT NULL DEFAULT 0"],
    // Why the last automatic disconnect failed, and the renewal date of the bill it was for.
    ["cut_error", "TEXT NOT NULL DEFAULT ''"],
    ["cut_error_for", "TEXT NOT NULL DEFAULT ''"],
    // Why the network box did not follow the saved status. Empty when it did.
    ["line_error", "TEXT NOT NULL DEFAULT ''"],
    ["offers_opt_out", "INTEGER NOT NULL DEFAULT 0"],
    ["user_code", "TEXT NOT NULL DEFAULT ''"],
    // The main plans before this one, and where the open bill starts when a new cycle moved its due date.
    ["plan_parts", "TEXT NOT NULL DEFAULT ''"],
    ["bill_from", "TEXT NOT NULL DEFAULT ''"],
    // Somebody who closed their connection, and the status they had before. See lib/leaving.ts.
    ["left_on", "TEXT NOT NULL DEFAULT ''"],
    ["left_used", "TEXT NOT NULL DEFAULT ''"],
    ["left_paid", "INTEGER NOT NULL DEFAULT 0"],
    ["left_was", "TEXT NOT NULL DEFAULT ''"],
  ];
  for (const [name, definition] of adds) {
    if (!columns.has(name)) db.exec(`ALTER TABLE customers ADD COLUMN ${name} ${definition}`);
  }
  // The renewal date of the bill that "Disconnect on non-pay" is finished with. Bills already overdue when the
  // automatic cut arrived count as finished, so the first run does not turn off many lines at once.
  if (!columns.has("cut_for")) {
    db.exec("ALTER TABLE customers ADD COLUMN cut_for TEXT NOT NULL DEFAULT ''");
    db.prepare("UPDATE customers SET cut_for = renew_date WHERE renew_date < ?").run(todayISO());
  }
  if (!columns.has("off_since")) startOffDays(db);
  backfillUserCodes(db);
  if (!columnNames(db, "plans").has("listed")) {
    db.exec("ALTER TABLE plans ADD COLUMN listed INTEGER NOT NULL DEFAULT 1");
  }
  if (columnNames(db, "customer_extra_plans").size > 0 && !columnNames(db, "customer_extra_plans").has("label")) {
    db.exec("ALTER TABLE customer_extra_plans ADD COLUMN label TEXT NOT NULL DEFAULT ''");
  }
  const providerColumns = columnNames(db, "providers");
  if (providerColumns.size > 0 && !providerColumns.has("promise_on")) {
    db.exec("ALTER TABLE providers ADD COLUMN promise_on TEXT NOT NULL DEFAULT ''");
  }
  if (providerColumns.size > 0) {
    for (const name of ["collect_upi", "collect_payee", "bank_holder", "bank_account", "bank_ifsc", "bank_pan", "bank_status", "bank_changed_at"]) {
      if (!providerColumns.has(name)) db.exec(`ALTER TABLE providers ADD COLUMN ${name} TEXT NOT NULL DEFAULT ''`);
    }
    if (!providerColumns.has("otp_via")) db.exec("ALTER TABLE providers ADD COLUMN otp_via TEXT NOT NULL DEFAULT 'email'");
    if (!providerColumns.has("whatsapp_auto")) db.exec("ALTER TABLE providers ADD COLUMN whatsapp_auto INTEGER NOT NULL DEFAULT 0");
    if (!providerColumns.has("agent_name")) db.exec("ALTER TABLE providers ADD COLUMN agent_name TEXT NOT NULL DEFAULT ''");
    if (!providerColumns.has("agent_rate")) db.exec("ALTER TABLE providers ADD COLUMN agent_rate INTEGER NOT NULL DEFAULT 0");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_commissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_id INTEGER NOT NULL,
      desk_payment_id INTEGER NOT NULL UNIQUE,
      agent_name TEXT NOT NULL,
      product_plan TEXT NOT NULL,
      billing_term TEXT NOT NULL,
      plan_fee INTEGER NOT NULL,
      commission INTEGER NOT NULL,
      cycle_key TEXT NOT NULL,
      created_at TEXT NOT NULL,
      paid_at TEXT NOT NULL DEFAULT '',
      UNIQUE (provider_id, cycle_key)
    );
  `);
  const codeColumns = columnNames(db, "login_codes");
  if (codeColumns.size > 0 && !codeColumns.has("channel")) {
    db.exec("ALTER TABLE login_codes ADD COLUMN channel TEXT NOT NULL DEFAULT 'email'");
  }
  if (codeColumns.size > 0 && !codeColumns.has("phone")) {
    db.exec("ALTER TABLE login_codes ADD COLUMN phone TEXT NOT NULL DEFAULT ''");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS upi_claims (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_id INTEGER NOT NULL,
      customer_id INTEGER NOT NULL,
      amount INTEGER NOT NULL,
      utr TEXT NOT NULL,
      line_items TEXT NOT NULL DEFAULT '',
      promo_name TEXT NOT NULL DEFAULT '',
      renew_date TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      decided_at TEXT NOT NULL DEFAULT '',
      decided_by TEXT NOT NULL DEFAULT '',
      payment_id INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS import_held (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_id INTEGER NOT NULL,
      batch_id INTEGER NOT NULL,
      customer_id INTEGER NOT NULL,
      line INTEGER NOT NULL,
      amount INTEGER NOT NULL,
      method TEXT NOT NULL,
      paid_on TEXT NOT NULL,
      reference TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'waiting',
      created_at TEXT NOT NULL,
      decided_at TEXT NOT NULL DEFAULT '',
      decided_by TEXT NOT NULL DEFAULT '',
      payment_id INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_import_held_waiting ON import_held(provider_id, status);
    CREATE TABLE IF NOT EXISTS offers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      plan_id INTEGER NOT NULL DEFAULT 0,
      discount_id INTEGER NOT NULL DEFAULT 0,
      valid_until TEXT NOT NULL DEFAULT '',
      audience TEXT NOT NULL DEFAULT '',
      channels TEXT NOT NULL DEFAULT 'portal',
      sent INTEGER NOT NULL DEFAULT 0,
      failed INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_offers_provider ON offers(provider_id, created_at);
    CREATE TABLE IF NOT EXISTS offer_recipients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      offer_id INTEGER NOT NULL,
      customer_id INTEGER NOT NULL,
      email_status TEXT NOT NULL DEFAULT 'skipped',
      interested_at TEXT NOT NULL DEFAULT '',
      dismissed_at TEXT NOT NULL DEFAULT ''
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_offer_recipient_once ON offer_recipients(offer_id, customer_id);
    CREATE INDEX IF NOT EXISTS idx_offer_recipients_customer ON offer_recipients(customer_id);
  `);
  if (columnNames(db, "plan_coupons").size > 0 && !columnNames(db, "plan_coupons").has("provider_id")) {
    db.exec("ALTER TABLE plan_coupons ADD COLUMN provider_id INTEGER NOT NULL DEFAULT 0");
  }
  if (columnNames(db, "plan_coupons").size > 0 && !columnNames(db, "plan_coupons").has("deactivated_at")) {
    db.exec("ALTER TABLE plan_coupons ADD COLUMN deactivated_at TEXT NOT NULL DEFAULT ''");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS charge_catalogue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      amount INTEGER NOT NULL,
      tax_included INTEGER NOT NULL DEFAULT 1,
      tax_percent INTEGER NOT NULL DEFAULT 0,
      code TEXT NOT NULL DEFAULT '',
      UNIQUE (provider_id, name)
    );
    CREATE TABLE IF NOT EXISTS discount_catalogue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      applies_to TEXT NOT NULL,
      frequency TEXT NOT NULL DEFAULT 'recurring',
      mode TEXT NOT NULL,
      value INTEGER NOT NULL,
      code TEXT NOT NULL DEFAULT '',
      UNIQUE (provider_id, name)
    );
  `);
  // Off for every discount that was already there: only the ISP can say which ones subscribers may use as a code.
  if (!columnNames(db, "discount_catalogue").has("online")) {
    db.exec("ALTER TABLE discount_catalogue ADD COLUMN online INTEGER NOT NULL DEFAULT 0");
  }
  if (!columnNames(db, "upi_claims").has("promo_id")) {
    db.exec("ALTER TABLE upi_claims ADD COLUMN promo_id INTEGER NOT NULL DEFAULT 0");
  }
  if (!columnNames(db, "payments").has("promo_id")) {
    db.exec("ALTER TABLE payments ADD COLUMN promo_id INTEGER NOT NULL DEFAULT 0");
  }
  // Every desk page filters users by provider and counts customers by plan. These keep that fast on a big book.
  // rate_hits holds recent sign-in, reset and signup attempts (see lib/rate-limit.ts).
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_users_provider ON users(provider_id);
    CREATE INDEX IF NOT EXISTS idx_customers_plan ON customers(plan_id);
    CREATE INDEX IF NOT EXISTS idx_users_lower_email ON users(lower(email));
    CREATE INDEX IF NOT EXISTS idx_customers_lower_code ON customers(lower(user_code));
    CREATE INDEX IF NOT EXISTS idx_customers_lower_line ON customers(lower(line_name));
    CREATE TABLE IF NOT EXISTS welcome_mails (
      user_id INTEGER PRIMARY KEY,
      provider_id INTEGER NOT NULL,
      batch_id INTEGER NOT NULL DEFAULT 0,
      since INTEGER NOT NULL,
      tries INTEGER NOT NULL DEFAULT 0,
      next_at INTEGER NOT NULL,
      sent_at INTEGER NOT NULL DEFAULT 0,
      problem TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_welcome_mails_open ON welcome_mails(sent_at, next_at);
    CREATE TABLE IF NOT EXISTS unknown_pins (
      pincode TEXT PRIMARY KEY,
      asked_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS rate_hits (
      key TEXT NOT NULL,
      at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_rate_hits_key ON rate_hits(key, at);
  `);
  // A desk owner who signs up must confirm the email before the desk opens. Every login that already exists counts as confirmed.
  if (!columnNames(db, "users").has("email_verified")) {
    db.exec("ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 1");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS email_confirms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token_hash TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_email_confirms_token ON email_confirms(token_hash);
    CREATE INDEX IF NOT EXISTS idx_email_confirms_user ON email_confirms(user_id);
  `);
  // Staff passwords are no longer kept in readable form. Staff get a link to set their own.
  db.exec("UPDATE users SET login_password = '' WHERE login_password <> ''");
  sealStoredSecrets(db);
}

const SEALED_FIELDS = ["bank_account", "bank_pan", "line_secret", "line_coa", "line_drop_secret"] as const;

/** Seals any bank, PAN, or network secret that is still plain, or sealed under an older key. */
function sealStoredSecrets(db: DatabaseSync) {
  const columns = columnNames(db, "providers");
  const fields = SEALED_FIELDS.filter((name) => columns.has(name));
  if (fields.length === 0) return;
  const rows = db.prepare(`SELECT id, ${fields.join(", ")} FROM providers`).all() as Array<Record<string, string | number>>;
  for (const row of rows) {
    for (const name of fields) {
      const stored = String(row[name] ?? "");
      if (needsSealing(stored)) {
        db.prepare(`UPDATE providers SET ${name} = ? WHERE id = ?`).run(seal(open(stored)), row.id);
      }
    }
  }
}

function columnNames(db: DatabaseSync, table: string) {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return new Set(rows.map((row) => row.name));
}

function seed(db: DatabaseSync) {
  // The sample desk and its eight sample subscribers are for local development only.
  // On a live site they would show up in the Zignal admin, and the morning reminders
  // would email the sample addresses. Set SEED_DEMO_DATA=1 to force them on.
  if (process.env.NODE_ENV === "production" && process.env.SEED_DEMO_DATA !== "1") return;
  const existing = db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number };
  if (existing.n > 0) return;

  const today = todayISO();
  const stamp = nowStamp();
  const plans = [
    ["Home 100", 100, 699, "Unlimited", "Light browsing, music, and HD video on a couple of screens."],
    ["Home 300", 300, 999, "Unlimited", "The usual family line: work calls, school, and 4K in the evening."],
    ["Home 500", 500, 1499, "Unlimited", "Heavy uploads, cameras, and several people online at once."],
    ["Gig", 1000, 2499, "Unlimited", "Full gigabit fiber for studios and large households."],
  ] as const;

  const people = [
    {
      name: "Arjun Mehta",
      email: "arjun.mehta@mail.com",
      mobile: "9820091104",
      address: "14, Pali Hill Road, Bandra West",
      city: "Mumbai",
      plan: "Home 300",
      renew: 4,
      installed: -240,
      status: "active",
      notes: "ONT is in the living room cabinet. Prefers SMS before a technician visit.",
      paid: -26,
      method: "UPI",
    },
    {
      name: "Sana Qureshi",
      email: "sana.qureshi@mail.com",
      mobile: "9849012276",
      address: "8-2-120/86, Road No. 2, Banjara Hills",
      city: "Hyderabad",
      plan: "Home 300",
      renew: -3,
      installed: -400,
      status: "active",
      notes: "Asked for a morning slot if the line needs a site visit.",
      paid: -33,
      method: "Card",
    },
    {
      name: "Rohan Iyer",
      email: "rohan.iyer@mail.com",
      mobile: "9886021145",
      address: "42, 12th Main, Indiranagar",
      city: "Bengaluru",
      plan: "Home 300",
      renew: 18,
      installed: -120,
      status: "active",
      notes: "",
      paid: -12,
      method: "Net banking",
    },
    {
      name: "Meera Nair",
      email: "meera.nair@mail.com",
      mobile: "9745123088",
      address: "Villa 6, Oceanus Layout, Panampilly Nagar",
      city: "Kochi",
      plan: "Home 500",
      renew: 27,
      installed: -80,
      status: "active",
      notes: "Paid the current cycle a few days ago.",
      paid: -3,
      method: "UPI",
    },
    {
      name: "Vikram Singh",
      email: "vikram.singh@mail.com",
      mobile: "9414056621",
      address: "C-19, Raja Park",
      city: "Jaipur",
      plan: "Home 100",
      renew: 2,
      installed: -510,
      status: "active",
      notes: "",
      paid: -28,
      method: "Cash",
    },
    {
      name: "Ananya Desai",
      email: "ananya.desai@mail.com",
      mobile: "9922001844",
      address: "701, Koregaon Park Plaza",
      city: "Pune",
      plan: "Gig",
      renew: 12,
      installed: -60,
      status: "active",
      notes: "Runs a home studio. Upload speed matters more than the headline download.",
      paid: -18,
      method: "Card",
    },
    {
      name: "Kabir Hussain",
      email: "kabir.hussain@mail.com",
      mobile: "9839014420",
      address: "22, Hazratganj",
      city: "Lucknow",
      plan: "Home 100",
      renew: -15,
      installed: -300,
      status: "suspended",
      notes: "Line paused after the last cycle went unpaid. Reactivates on the next full payment.",
      paid: -50,
      method: "UPI",
    },
    {
      name: "Fatima Khan",
      email: "fatima.khan@mail.com",
      mobile: "9425301187",
      address: "15, New Market, TT Nagar",
      city: "Bhopal",
      plan: "Home 500",
      renew: 6,
      installed: -190,
      status: "active",
      notes: "",
      paid: -24,
      method: "Net banking",
    },
  ];

  const insertPlan = db.prepare(
    "INSERT INTO plans (provider_id, name, speed_mbps, price, data_cap, description) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const insertUser = db.prepare(
    "INSERT INTO users (email, password_hash, role, name, created_at, provider_id, is_owner) VALUES (?, ?, 'customer', ?, ?, ?, 0)",
  );
  const insertCustomer = db.prepare(
    `INSERT INTO customers
      (user_id, mobile, address, city, status, plan_id, renew_date, installation_date, notes, area)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '')`,
  );
  const insertPayment = db.prepare(
    `INSERT INTO payments
      (customer_id, amount, method, reference, paid_at, period_start, period_end, note, kind)
     VALUES (?, ?, ?, ?, ?, ?, ?, '', 'full')`,
  );
  const insertReminder = db.prepare(
    "INSERT INTO reminders (customer_id, title, body, created_at, channel) VALUES (?, ?, ?, ?, 'portal')",
  );

  db.exec("BEGIN");
  try {
  const provider = db
    .prepare(
      "INSERT INTO providers (name, product_plan, support_phone, logo_letter, created_at) VALUES ('Lumen Fibre', 'ultra', '1800123456', 'L', ?)",
    )
    .run(stamp);
  const providerId = Number(provider.lastInsertRowid);
  db.prepare(
    "INSERT INTO users (email, password_hash, role, name, created_at, provider_id, is_owner) VALUES (?, ?, 'admin', ?, ?, ?, 1)",
  ).run(DEMO_ADMIN.email, hashPassword(crypto.randomBytes(24).toString("base64url")), DEMO_ADMIN.name, stamp, providerId);

  const planIds = new Map<string, { id: number; price: number }>();
  for (const plan of plans) {
    const result = insertPlan.run(providerId, ...plan);
    planIds.set(plan[0], { id: Number(result.lastInsertRowid), price: plan[2] });
  }

  const customerPassword = hashPassword(crypto.randomBytes(24).toString("base64url"));
  people.forEach((person, index) => {
    const plan = planIds.get(person.plan);
    if (!plan) throw new Error(`Missing plan ${person.plan}`);
    const user = insertUser.run(person.email, customerPassword, person.name, stamp, providerId);
    const renewDate = addDays(today, person.renew);
    const customer = insertCustomer.run(
      Number(user.lastInsertRowid),
      person.mobile,
      person.address,
      person.city,
      person.status,
      plan.id,
      renewDate,
      addDays(today, person.installed),
      person.notes,
    );
    const customerId = Number(customer.lastInsertRowid);
    insertPayment.run(
      customerId,
      plan.price,
      person.method,
      `LMNSEED${String(index + 1).padStart(3, "0")}`,
      `${addDays(today, person.paid)} 11:20`,
      addMonths(renewDate, -1),
      renewDate,
    );
  });

  const sana = db.prepare("SELECT c.id AS id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.email = ?").get(
    "sana.qureshi@mail.com",
  ) as { id: number };
  const vikram = db.prepare("SELECT c.id AS id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.email = ?").get(
    "vikram.singh@mail.com",
  ) as { id: number };

  insertReminder.run(
    sana.id,
    "Payment overdue",
    "Your Home 300 renewal is past the due date. Pay ₹999 from the portal to keep the line current.",
    `${addDays(today, -1)} 09:15`,
  );
  insertReminder.run(
    vikram.id,
    "Renewal coming up",
    "Home 100 renews in a couple of days. The amount due is ₹699. You can pay from the portal.",
    `${today} 08:40`,
  );

  db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
