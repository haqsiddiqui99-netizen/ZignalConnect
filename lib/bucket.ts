import crypto from "crypto";

/**
 * Stores backups in a private S3-compatible bucket (Cloudflare R2, Backblaze B2, AWS S3).
 * scripts/restore-backup.mjs loads this file directly, so it must not import anything from "@/".
 */

const FOLDER = "zignal-backups/";
const WAIT_MS = 60_000;

type Bucket = { endpoint: string; name: string; region: string; keyId: string; secret: string };

function settings(): Bucket | null {
  const read = (name: string) => (process.env[name] ?? "").trim();
  const bucket = {
    endpoint: read("BACKUP_S3_ENDPOINT").replace(/\/+$/, ""),
    name: read("BACKUP_S3_BUCKET"),
    region: read("BACKUP_S3_REGION") || "auto",
    keyId: read("BACKUP_S3_KEY_ID"),
    secret: read("BACKUP_S3_SECRET"),
  };
  // The file holds personal data, so it only ever travels encrypted. A local address is for tests.
  const safe = /^https:\/\//.test(bucket.endpoint) || /^http:\/\/127\.0\.0\.1(:\d+)?$/.test(bucket.endpoint);
  return safe && bucket.name && bucket.keyId && bucket.secret ? bucket : null;
}

export function bucketReady() {
  return settings() !== null;
}

/** AWS Signature Version 4, which every S3-compatible service accepts. */
export function signedHeaders(method: string, url: URL, body: Uint8Array, bucket: Pick<Bucket, "region" | "keyId" | "secret">, at = new Date()) {
  const sha = (data: string | Uint8Array) => crypto.createHash("sha256").update(data).digest("hex");
  const mac = (key: string | Buffer, data: string) => crypto.createHmac("sha256", key).update(data).digest();
  const time = at.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const scope = `${time.slice(0, 8)}/${bucket.region}/s3/aws4_request`;
  const hash = sha(body);
  const names = "host;x-amz-content-sha256;x-amz-date";
  const query = new URLSearchParams([...url.searchParams].sort(([a], [b]) => (a < b ? -1 : 1))).toString();
  const request = [method, url.pathname, query, `host:${url.host}`, `x-amz-content-sha256:${hash}`, `x-amz-date:${time}`, "", names, hash].join("\n");
  const key = [time.slice(0, 8), bucket.region, "s3", "aws4_request"].reduce<string | Buffer>((last, part) => mac(last, part), `AWS4${bucket.secret}`);
  const signature = mac(key as Buffer, ["AWS4-HMAC-SHA256", time, scope, sha(request)].join("\n")).toString("hex");
  return {
    "x-amz-content-sha256": hash,
    "x-amz-date": time,
    Authorization: `AWS4-HMAC-SHA256 Credential=${bucket.keyId}/${scope}, SignedHeaders=${names}, Signature=${signature}`,
  };
}

async function call(method: string, path: string, body: Uint8Array<ArrayBuffer> = new Uint8Array()) {
  const bucket = settings();
  if (!bucket) throw new Error("The backup bucket is not set up. Check the BACKUP_S3_ variables.");
  const url = new URL(`${bucket.endpoint}/${bucket.name}${path}`);
  const response = await fetch(url, {
    method,
    headers: signedHeaders(method, url, body, bucket),
    body: method === "PUT" ? body : undefined,
    signal: AbortSignal.timeout(WAIT_MS),
  });
  if (!response.ok) {
    const code = (await response.text()).match(/<Code>(\w+)<\/Code>/)?.[1];
    throw new Error(`The backup bucket answered ${response.status}${code ? ` (${code})` : ""}.`);
  }
  return response;
}

export async function putInBucket(name: string, body: Uint8Array<ArrayBuffer>) {
  await call("PUT", `/${FOLDER}${name}`, body);
}

export async function getFromBucket(name: string) {
  return Buffer.from(await (await call("GET", `/${FOLDER}${name}`)).arrayBuffer());
}

/** Names of the backups in the bucket, up to the 1,000 a bucket lists at once. */
export async function listBucket() {
  const text = await (await call("GET", `?list-type=2&prefix=${encodeURIComponent(FOLDER)}`)).text();
  return [...text.matchAll(/<Key>([^<]+)<\/Key>/g)].map((match) => match[1].slice(FOLDER.length)).filter(Boolean);
}
