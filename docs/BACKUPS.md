# Database backups

The app copies the whole database once a day (just after midnight, India time) and before a new version changes it. Each copy is checked before it is kept. The last 14 daily copies are in `data/backups`, and Zignal settings lists them with a download link and a "Back up now" button.

If a backup fails, the app tries again every hour and emails `ALERT_EMAIL`.

## Keep a copy outside the server

`data/backups` is on the same Railway volume as the database, so losing the volume loses both. To send each copy to another company's storage:

1. Make a **private** bucket at Cloudflare R2, Backblaze B2 or AWS S3.
2. Make an access key that can read and write **only that bucket**.
3. Add these variables in Railway:

| Variable | Value |
| --- | --- |
| `BACKUP_S3_ENDPOINT` | The service's S3 address, starting with `https://`, without the bucket name |
| `BACKUP_S3_BUCKET` | The bucket's name |
| `BACKUP_S3_REGION` | The bucket's region. Leave it out for Cloudflare R2 |
| `BACKUP_S3_KEY_ID` | The access key ID |
| `BACKUP_S3_SECRET` | The secret access key |

4. After the redeploy, open Zignal settings and press "Back up now". The new backup should say "Also outside the server".

The app never deletes anything from the bucket. Add a rule in the bucket's own settings to delete files after, for example, 90 days.

A backup holds names, phone numbers and payments. Bank details and router passwords inside it are encrypted with `DATA_KEY`, so keep a copy of `DATA_KEY` outside Railway too. Name the storage company on the Privacy page if the lawyer asks for it.

## Bring a backup back

In the Railway shell, in the app folder:

1. See the backups: `node --experimental-strip-types scripts/restore-backup.mjs`
2. Choose one: `node --experimental-strip-types scripts/restore-backup.mjs daily-2026-12-30-000512.db.gz`. Add `--bucket` before the name to use the copy in the bucket.
3. Restart the app in Railway. The backup goes live on that start.

Anything entered after the backup was made is gone from the live site. The database it replaced stays in `data/backups` as `replaced-….db`, and the app does not delete it.

Practise this once on a test copy before you need it.
