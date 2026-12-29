// Backups, the bucket and a restore, in the current folder. Run by backup.test.mjs.
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { DatabaseSync } from "node:sqlite";

const { getDb, one, run } = await import("../lib/db.ts");
const { listBackups, makeBackup, readBackup } = await import("../lib/backup-file.ts");
const { backUpNow, backupStatus, runDailyBackup } = await import("../lib/backup.ts");
const { signedHeaders } = await import("../lib/bucket.ts");
const out = {};
const script = fileURLToPath(new URL("../scripts/restore-backup.mjs", import.meta.url));
const restore = (...args) =>
  promisify(execFile)(process.execPath, ["--experimental-strip-types", "--no-warnings", script, ...args]).then(
    (done) => ({ ok: true, text: done.stdout }),
    (error) => ({ ok: false, text: error.stderr }),
  );
const reopen = () => {
  getDb().close();
  delete globalThis.lumenDb;
  delete globalThis.schema;
  getDb();
};
const kinds = () => listBackups().map((item) => item.kind);

// An existing database from an older version is copied before it changes. A new or current one is not.
getDb();
out.fresh = kinds();
getDb().exec("PRAGMA user_version = 14");
run("UPDATE providers SET name = 'Before' WHERE id = 1");
reopen();
out.updated = kinds();
reopen();
out.sameVersion = kinds();

await runDailyBackup();
await runDailyBackup();
out.daily = kinds().filter((kind) => kind === "daily").length;
const good = listBackups().find((item) => item.kind === "daily").name;
const saved = "copy.db";
fs.writeFileSync(saved, zlib.gunzipSync(readBackup(good)));
const copy = new DatabaseSync(saved, { readOnly: true });
out.same = ["users", "customers", "payments"].every((table) => copy.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n === one(`SELECT COUNT(*) AS n FROM ${table}`).n);
copy.close();
out.badNames = [readBackup("../lumen.db"), readBackup("..\\lumen.db"), readBackup("sent.json")];

// The bucket
const files = new Map();
let down = true;
const server = http.createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const url = new URL(request.url, "http://x");
    if (down) return response.writeHead(403).end("<Error><Code>AccessDenied</Code></Error>");
    if (request.method === "PUT") files.set(url.pathname, Buffer.concat(chunks));
    if (url.searchParams.has("list-type")) return response.end([...files.keys()].map((key) => `<Key>${key.replace("/box/", "")}</Key>`).join(""));
    if (request.method === "GET" && !files.has(url.pathname)) return response.writeHead(404).end("<Code>NoSuchKey</Code>");
    response.end(request.method === "GET" ? files.get(url.pathname) : "");
  });
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
Object.assign(process.env, { BACKUP_S3_ENDPOINT: "http://example.com", BACKUP_S3_BUCKET: "box", BACKUP_S3_KEY_ID: "id", BACKUP_S3_SECRET: "secret" });
out.plainHttp = backupStatus().bucket;
process.env.BACKUP_S3_ENDPOINT = `http://127.0.0.1:${server.address().port}`;
out.refused = await runDailyBackup().then(() => "", (error) => error.message);
out.notSent = backupStatus().files.some((file) => file.sentAt);
down = false;
await runDailyBackup();
out.sent = backupStatus().files.every((file) => file.sentAt) && files.size === backupStatus().files.length;
out.sameBytes = files.get(`/box/zignal-backups/${good}`).equals(readBackup(good));
await backUpNow();
out.manual = kinds().includes("manual") && files.size === backupStatus().files.length;

// The published AWS example: GET ?lifecycle on examplebucket.
out.signature = signedHeaders(
  "GET",
  new URL("https://examplebucket.s3.amazonaws.com/?lifecycle"),
  new Uint8Array(),
  { region: "us-east-1", keyId: "AKIAIOSFODNN7EXAMPLE", secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" },
  new Date("2013-05-24T00:00:00Z"),
).Authorization.split("Signature=")[1];

// Restore from this server
run("UPDATE providers SET name = 'After' WHERE id = 1");
fs.writeFileSync("data/backups/daily-2020-01-01-000000.db.gz", zlib.gzipSync("not a database".repeat(100)));
out.damaged = await restore("daily-2020-01-01-000000.db.gz");
out.missing = (await restore("daily-2020-01-02-000000.db.gz")).ok;
fs.rmSync("data/backups/daily-2020-01-01-000000.db.gz");
out.nothingWaiting = !fs.existsSync("data/restore.db");
out.ready = await restore(good);
out.beforeRestart = one("SELECT name FROM providers WHERE id = 1").name;
reopen();
out.restored = one("SELECT name FROM providers WHERE id = 1").name;
const replaced = new DatabaseSync(`data/backups/${fs.readdirSync("data/backups").find((name) => /^replaced-\d+\.db$/.test(name))}`, { readOnly: true });
out.replaced = replaced.prepare("SELECT name FROM providers WHERE id = 1").get().name;
replaced.close();
out.usedUp = !fs.existsSync("data/restore.db");

// The whole volume is lost
getDb().close();
fs.rmSync("data", { recursive: true });
out.listed = (await restore()).text.includes(good);
await restore("--bucket", good);
delete globalThis.lumenDb;
delete globalThis.schema;
out.fromBucket = one("SELECT name FROM providers WHERE id = 1").name;

// Old copies are cleared, one kind at a time
const start = Date.parse("2027-02-01T00:00:00Z");
for (let day = 0; day < 20; day += 1) makeBackup(getDb(), "daily", start + day * 86_400_000);
makeBackup(getDb(), "manual", start);
const left = listBackups();
out.kept = [left.filter((item) => item.kind === "daily").length, left.filter((item) => item.kind === "manual").length, left[0].date];
out.leftovers = fs.readdirSync("data/backups").filter((name) => name.startsWith("working"));
getDb().close();
server.close();
console.log(JSON.stringify(out));
