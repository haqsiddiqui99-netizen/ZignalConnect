import fs from "fs";
import path from "path";
import zlib from "zlib";
import { DatabaseSync } from "node:sqlite";
import { nowStamp } from "@/lib/format";

/**
 * Backup files in data/backups. lib/db.ts uses this while it opens the database, so nothing here may import it.
 * daily: once a day. manual: the button in Zignal settings. update: just before a new version changes the database.
 */

export type BackupKind = "daily" | "manual" | "update";
const KEEP: Record<BackupKind, number> = { daily: 14, manual: 5, update: 5 };
const NAME = /^(daily|manual|update)-(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})\d{2}\.db\.gz$/;

const dataDir = () => path.join(process.cwd(), "data");
export const backupDir = () => path.join(dataDir(), "backups");

export type Backup = { name: string; kind: BackupKind; date: string; stamp: string; size: number };

/** Newest first. */
export function listBackups(): Backup[] {
  if (!fs.existsSync(backupDir())) return [];
  return fs
    .readdirSync(backupDir())
    .flatMap((name) => {
      const match = NAME.exec(name);
      if (!match) return [];
      const [, kind, date, hour, minute] = match;
      return [{ name, kind: kind as BackupKind, date, stamp: `${date} ${hour}:${minute}`, size: fs.statSync(path.join(backupDir(), name)).size }];
    })
    .sort((a, b) => (a.name.slice(a.kind.length) < b.name.slice(b.kind.length) ? 1 : -1));
}

/** The file for a name from the list, or null. A name that is not a backup never reaches the disk. */
export function readBackup(name: string) {
  const file = path.join(backupDir(), name);
  return NAME.test(name) && fs.existsSync(file) ? fs.readFileSync(file) : null;
}

/** Copies the open database, checks that the copy is sound, and only then clears old ones. */
export function makeBackup(db: DatabaseSync, kind: BackupKind, at = Date.now()) {
  const dir = backupDir();
  fs.mkdirSync(dir, { recursive: true });
  const seconds = String(new Date(at).getUTCSeconds()).padStart(2, "0");
  const name = `${kind}-${nowStamp(at).replace(" ", "-").replace(":", "")}${seconds}.db.gz`;
  const copy = path.join(dir, "working.db");
  const packed = path.join(dir, "working.gz");
  try {
    fs.rmSync(copy, { force: true });
    db.prepare("VACUUM INTO ?").run(copy);
    const check = new DatabaseSync(copy, { readOnly: true });
    try {
      const result = check.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
      if (result.integrity_check !== "ok") throw new Error(`The backup copy is damaged: ${result.integrity_check}`);
    } finally {
      check.close();
    }
    fs.writeFileSync(packed, zlib.gzipSync(fs.readFileSync(copy)), { mode: 0o600 });
    fs.renameSync(packed, path.join(dir, name));
  } finally {
    fs.rmSync(copy, { force: true });
    fs.rmSync(packed, { force: true });
  }
  for (const old of listBackups().filter((item) => item.kind === kind).slice(KEEP[kind])) {
    fs.rmSync(path.join(dir, old.name), { force: true });
  }
  return name;
}

/**
 * scripts/restore-backup.mjs leaves a checked database in data/restore.db. It is swapped in here, before the
 * database opens, because replacing the file under a running app could damage it. The replaced one is kept.
 */
export function swapInRestore() {
  const ready = path.join(dataDir(), "restore.db");
  if (!fs.existsSync(ready)) return;
  const live = path.join(dataDir(), "lumen.db");
  fs.mkdirSync(backupDir(), { recursive: true });
  const kept = path.join(backupDir(), `replaced-${Date.now()}.db`);
  // A leftover journal belongs to the old file and would damage the restored one.
  for (const end of ["-journal", "-wal", "-shm", ""]) {
    if (fs.existsSync(live + end)) fs.renameSync(live + end, kept + end);
  }
  fs.renameSync(ready, live);
  console.log(`backup: restored the database. The one it replaced is ${kept}`);
}
