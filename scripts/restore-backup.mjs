// Brings the database back from a backup. Run it in the app folder on the server, then restart the app.
//   node --experimental-strip-types scripts/restore-backup.mjs                          lists the backups
//   node --experimental-strip-types scripts/restore-backup.mjs daily-….db.gz            uses one from data/backups
//   node --experimental-strip-types scripts/restore-backup.mjs --bucket daily-….db.gz   uses one from the bucket
// Nothing changes until the restart. The database it replaces is kept in data/backups.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { bucketReady, getFromBucket, listBucket } from "../lib/bucket.ts";

const args = process.argv.slice(2);
const fromBucket = args.includes("--bucket");
const name = args.find((item) => !item.startsWith("--"));
const dir = path.join("data", "backups");
const local = fs.existsSync(dir) ? fs.readdirSync(dir).filter((item) => item.endsWith(".db.gz")) : [];

if (!name) {
  console.log(`On this server:\n${local.map((item) => `  ${item}`).join("\n") || "  none"}`);
  if (bucketReady()) console.log(`In the bucket:\n${(await listBucket()).map((item) => `  ${item}`).join("\n") || "  none"}`);
  else console.log("The bucket is not set up.");
  process.exit(0);
}

const file = fs.existsSync(name) ? name : path.join(dir, name);
if (!fromBucket && !fs.existsSync(file)) {
  console.error(`No backup called ${name}. Run this without a name to see the list.`);
  process.exit(1);
}
const packed = fromBucket ? await getFromBucket(name) : fs.readFileSync(file);
const working = path.join("data", "restore.part");
fs.mkdirSync("data", { recursive: true });
fs.writeFileSync(working, name.endsWith(".gz") ? zlib.gunzipSync(packed) : packed, { mode: 0o600 });

let counts;
try {
  const db = new DatabaseSync(working, { readOnly: true });
  const count = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  if (db.prepare("PRAGMA integrity_check").get().integrity_check !== "ok") throw new Error("the file is damaged");
  counts = `${count("providers")} ISPs, ${count("customers")} subscribers, ${count("payments")} payments`;
  db.close();
} catch (error) {
  console.error(`This backup cannot be used: ${error.message}. Nothing was changed.`);
  process.exit(1);
}
fs.renameSync(working, path.join("data", "restore.db"));
console.log(`Ready: ${counts}.\nRestart the app now to use it. Anything entered after this backup was made will be gone.\nTo change your mind, delete data/restore.db before restarting.`);
