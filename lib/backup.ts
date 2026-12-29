import fs from "fs";
import path from "path";
import { backupDir, listBackups, makeBackup, readBackup } from "@/lib/backup-file";
import { bucketReady, putInBucket } from "@/lib/bucket";
import { getDb } from "@/lib/db";
import { nowStamp, todayISO } from "@/lib/format";

/** Which backups are in the bucket. Kept beside the files, because a restored database would not know. */
type Sent = Record<string, string>;
const sentFile = () => path.join(backupDir(), "sent.json");

function readSent(): Sent {
  try {
    return JSON.parse(fs.readFileSync(sentFile(), "utf8")) as Sent;
  } catch {
    return {};
  }
}

/** Sends every backup the bucket does not have yet, newest first. Throws on the first failure; the next hour tries again. */
async function sendBackups() {
  if (!bucketReady()) return;
  const sent = readSent();
  const files = listBackups();
  for (const { name } of files) {
    if (sent[name]) continue;
    const body = readBackup(name);
    if (!body) continue;
    await putInBucket(name, new Uint8Array(body));
    sent[name] = nowStamp();
    const kept = Object.fromEntries(Object.entries(sent).filter(([key]) => files.some((file) => file.name === key)));
    fs.writeFileSync(sentFile(), JSON.stringify(kept));
  }
}

/** Runs every hour. The first run of the day, by India's date, makes the backup. */
export async function runDailyBackup() {
  if (!listBackups().some((item) => item.kind === "daily" && item.date === todayISO())) makeBackup(getDb(), "daily");
  await sendBackups();
}

export async function backUpNow() {
  makeBackup(getDb(), "manual");
  await sendBackups();
}

export function backupStatus() {
  const sent = readSent();
  return {
    bucket: bucketReady(),
    ownKey: (process.env.DATA_KEY ?? "").trim().length >= 16,
    files: listBackups().map((file) => ({ ...file, sentAt: sent[file.name] ?? "" })),
  };
}
