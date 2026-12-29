// For a lost phone with no recovery codes left: turns off the Zignal admin's sign-in code, so the next sign-in sets it up again.
// Run it where the live database is: node scripts/reset-admin-code.mjs data/lumen.db
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error("Give the database file: node scripts/reset-admin-code.mjs data/lumen.db");
  process.exit(1);
}
const db = new DatabaseSync(file);
const { changes } = db.prepare("UPDATE platform_admins SET totp_secret = '', totp_pending = '', totp_step = 0, totp_used = ''").run();
db.close();
console.log(`Sign-in code turned off for ${changes} Zignal admin login${Number(changes) === 1 ? "" : "s"}. Sign in with the password to set it up again.`);
