import crypto from "node:crypto";
import dgram from "node:dgram";
import net from "node:net";
import tls from "node:tls";
import { BoxError, boxAddress, isPublicAddress } from "@/lib/box-address";
import type { ProviderRecord } from "@/lib/queries";

export type LineBox = {
  kind: "mikrotik" | "radius";
  host: string;
  port: number;
  user: string;
  secret: string;
  database: string;
  coaSecret: string;
  /** False only for a box saved before encryption was available. */
  encrypted: boolean;
  /** VERIFIED, or the exact certificate (base64) the box showed when the owner saved it. */
  cert: string;
  /** For RADIUS: the router the subscribers connect to, which can end a session that is already online. */
  router?: LineBox | null;
};

/** The certificate is a public one that matches the address, so it may be renewed without asking the owner. */
export const VERIFIED = "verified";

export function lineBox(provider: ProviderRecord | undefined): LineBox | null {
  if (!provider || (provider.line_kind !== "mikrotik" && provider.line_kind !== "radius")) return null;
  const box: LineBox = {
    kind: provider.line_kind,
    host: provider.line_host,
    port: provider.line_port,
    user: provider.line_user,
    secret: provider.line_secret,
    database: provider.line_db,
    coaSecret: provider.line_coa,
    encrypted: Boolean(provider.line_tls),
    cert: provider.line_cert,
  };
  if (box.kind === "radius" && provider.line_drop_host) {
    box.router = {
      kind: "mikrotik",
      host: provider.line_drop_host,
      port: provider.line_drop_port,
      user: provider.line_drop_user,
      secret: provider.line_drop_secret,
      database: "",
      coaSecret: "",
      encrypted: true,
      cert: provider.line_drop_cert,
    };
  }
  return box;
}

/** The certificate's SHA-256 fingerprint, as RouterOS prints it. */
export function certFingerprint(cert: string) {
  return cert && cert !== VERIFIED ? crypto.createHash("sha256").update(Buffer.from(cert, "base64")).digest("hex") : "";
}

/** A PPPoE username that is safe to send to a router or a RADIUS database. */
export const LINE_NAME = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$/;
export const LINE_NAME_RULE = "Use the PPPoE username from the router: letters, numbers, and . _ @ -.";

export type LinePush = { state: "ok" | "warn" | "error"; detail: string };

const WAIT_MS = 8000;
/** The longest one job on a router may take, however slowly it answers. */
const JOB_MS = 30_000;

export async function pushLine(box: LineBox, lineName: string, up: boolean): Promise<LinePush> {
  if (!LINE_NAME.test(lineName)) {
    return { state: "error", detail: "That PPPoE username cannot be sent to the network box." };
  }
  if (!box.host || !/^[A-Za-z0-9.-]{1,253}$/.test(box.host) || box.host.includes("..")) {
    return { state: "error", detail: "The network line did not change. The network box address is not valid." };
  }
  if (!box.secret) {
    return { state: "error", detail: "The network line did not change. The network box has no password saved." };
  }
  if (box.kind === "mikrotik") return mikrotikPush(box, lineName, up);
  if (!box.database) return { state: "error", detail: "The network line did not change. The RADIUS database name is missing." };
  return radiusPush(box, lineName, up);
}

/** Shown by the box during the handshake, before any login is sent. */
function shownCert(socket: tls.TLSSocket, host: string) {
  if (socket.authorized && !net.isIP(host)) return VERIFIED;
  return socket.getPeerCertificate().raw?.toString("base64") ?? "";
}

function checkCert(socket: tls.TLSSocket, box: LineBox) {
  const shown = shownCert(socket, box.host);
  if (shown && shown === box.cert) return null;
  return new BoxError(
    "Its certificate is not the one saved in Settings, so the password was not sent. If the certificate was replaced, the owner can save the network box again.",
  );
}

/** Our own check in checkCert replaces the built-in one, because most routers make their own certificate. */
function tlsOptions(host: string): tls.ConnectionOptions {
  return { rejectUnauthorized: false, servername: net.isIP(host) ? undefined : host, minVersion: "TLSv1.2" };
}

/** Reads the certificate of the box without logging in. */
export async function readCert(box: LineBox): Promise<{ cert: string } | { error: string }> {
  try {
    if (box.kind === "mikrotik") {
      const socket = await openTls(box);
      const cert = shownCert(socket, box.host);
      socket.destroy();
      return cert ? { cert } : { error: "The router did not show a certificate." };
    }
    let cert = "";
    const conn = await openRadius(box, (socket) => {
      cert = shownCert(socket, box.host);
      return new BoxError("Only the certificate was needed.");
    }).catch((error) => {
      if (!cert) throw error;
    });
    conn?.destroy();
    return cert ? { cert } : { error: "The RADIUS database did not show a certificate." };
  } catch (error) {
    return { error: box.kind === "mikrotik" ? routerMessage(error) : radiusMessage(error) };
  }
}

const NO_RIGHTS = /not enough permission|permission denied/i;
/** No item on a router has this id, so using it tests the login's rights and changes nothing. */
const NO_ITEM = "*FFFFFFF";

/**
 * Logs in and tries everything the app will need, in a way that changes nothing. Returns what went wrong, or "".
 * `dropOnly` is for the router beside a RADIUS database, which only ends sessions.
 */
export async function testLogin(box: LineBox, dropOnly = false) {
  try {
    if (box.kind === "mikrotik") {
      const socket = await openRouter(box);
      try {
        const holder = { buf: Buffer.alloc(0) };
        await login(socket, holder, box.user, box.secret);
        const tries = [
          ["/ppp/active/print", "=.proplist=.id", `?.id=${NO_ITEM}`],
          ["/ppp/active/remove", `=.id=${NO_ITEM}`],
        ];
        if (!dropOnly) tries.push(["/ppp/secret/print", "=.proplist=.id", `?.id=${NO_ITEM}`], ["/ppp/secret/set", `=.id=${NO_ITEM}`, "=disabled=no"]);
        for (const words of tries) {
          const { trap } = await call(socket, holder, words);
          // "No such item" is the right answer to a change. Reading has no reason to be refused.
          if (NO_RIGHTS.test(trap) || (trap && words[0].endsWith("/print"))) {
            return "The router accepted the login, but does not let it change lines. Give its group the policies api, read, and write.";
          }
        }
      } finally {
        socket.destroy();
      }
    } else {
      const conn = await openRadius(box);
      try {
        // None of these touches a row, but the database still refuses them to a login without the rights.
        await conn.query("SELECT username, attribute, op, value FROM radcheck LIMIT 1");
        await conn.query("INSERT INTO radcheck (username, attribute, op, value) SELECT username, attribute, op, value FROM radcheck WHERE 1 = 0");
        await conn.query("DELETE FROM radcheck WHERE 1 = 0");
        await conn.query("SELECT nasipaddress, acctsessionid, acctstoptime FROM radacct LIMIT 1");
      } finally {
        await conn.end();
      }
    }
    return "";
  } catch (error) {
    return box.kind === "mikrotik" ? routerMessage(error) : radiusMessage(error);
  }
}

function encodeLength(length: number) {
  if (length < 0x80) return Buffer.from([length]);
  if (length < 0x4000) return Buffer.from([(length >> 8) | 0x80, length & 0xff]);
  if (length < 0x200000) return Buffer.from([(length >> 16) | 0xc0, (length >> 8) & 0xff, length & 0xff]);
  if (length < 0x10000000) {
    return Buffer.from([(length >> 24) | 0xe0, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff]);
  }
  return Buffer.from([0xf0, (length >>> 24) & 0xff, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff]);
}

function encodeSentence(words: string[]) {
  const parts = words.map((word) => {
    const body = Buffer.from(word, "utf8");
    return Buffer.concat([encodeLength(body.length), body]);
  });
  return Buffer.concat([...parts, Buffer.from([0])]);
}

function readLength(buf: Buffer, offset: number): { length: number; next: number } | null {
  if (offset >= buf.length) return null;
  const first = buf[offset];
  if ((first & 0x80) === 0) return { length: first, next: offset + 1 };
  if ((first & 0xc0) === 0x80) {
    if (buf.length < offset + 2) return null;
    return { length: ((first & 0x3f) << 8) + buf[offset + 1], next: offset + 2 };
  }
  if ((first & 0xe0) === 0xc0) {
    if (buf.length < offset + 3) return null;
    return { length: ((first & 0x1f) << 16) + (buf[offset + 1] << 8) + buf[offset + 2], next: offset + 3 };
  }
  if ((first & 0xf0) === 0xe0) {
    if (buf.length < offset + 4) return null;
    return {
      length: ((first & 0x0f) << 24) + (buf[offset + 1] << 16) + (buf[offset + 2] << 8) + buf[offset + 3],
      next: offset + 4,
    };
  }
  if (first === 0xf0) {
    if (buf.length < offset + 5) return null;
    return { length: buf.readUInt32BE(offset + 1), next: offset + 5 };
  }
  throw new Error("The router sent a reply that could not be read.");
}

function takeSentence(holder: { buf: Buffer }): { tag: string; words: string[] } | null {
  const words: string[] = [];
  let offset = 0;
  while (offset < holder.buf.length) {
    const parsed = readLength(holder.buf, offset);
    if (!parsed) return null;
    if (parsed.length === 0) {
      holder.buf = holder.buf.subarray(parsed.next);
      return { tag: words[0] ?? "", words: words.slice(1) };
    }
    const end = parsed.next + parsed.length;
    if (holder.buf.length < end) return null;
    words.push(holder.buf.subarray(parsed.next, end).toString("utf8"));
    offset = end;
  }
  return null;
}

function readSentence(socket: net.Socket, holder: { buf: Buffer }) {
  return new Promise<{ tag: string; words: string[] }>((resolve, reject) => {
    const finish = (error?: Error, sentence?: { tag: string; words: string[] }) => {
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("end", onClosed);
      socket.off("close", onClosed);
      if (error) reject(error);
      else if (sentence) resolve(sentence);
    };
    const pull = () => {
      try {
        const sentence = takeSentence(holder);
        if (sentence) finish(undefined, sentence);
      } catch (error) {
        finish(error instanceof Error ? error : new Error("The router sent a reply that could not be read."));
      }
    };
    const onData = (chunk: Buffer) => {
      holder.buf = Buffer.concat([holder.buf, chunk]);
      pull();
    };
    const onError = (error: Error) => finish(error);
    // A router can hang up without an error. Without this the app would wait for its answer forever.
    const onClosed = () => finish(new Error("The router closed the connection. Check that it allows this website's address."));
    socket.on("data", onData);
    socket.on("error", onError);
    socket.on("end", onClosed);
    socket.on("close", onClosed);
    pull();
    if (socket.destroyed || socket.readableEnded) onClosed();
  });
}

function valueOf(words: string[], key: string) {
  const prefix = `=${key}=`;
  const found = words.find((word) => word.startsWith(prefix));
  return found ? found.slice(prefix.length) : "";
}

function wordsToRow(words: string[]) {
  const row: Record<string, string> = {};
  for (const word of words) {
    if (!word.startsWith("=")) continue;
    const body = word.slice(1);
    const split = body.indexOf("=");
    if (split < 0) continue;
    row[body.slice(0, split)] = body.slice(split + 1);
  }
  return row;
}

function openSocket(host: string, port: number) {
  return new Promise<net.Socket>((resolve, reject) => {
    const socket = net.connect({ host, port });
    const fail = (error: Error) => {
      socket.destroy();
      reject(error);
    };
    const timer = setTimeout(() => fail(new Error("The router did not answer.")), WAIT_MS);
    const onError = (error: Error) => {
      clearTimeout(timer);
      fail(error);
    };
    socket.once("error", onError);
    socket.once("connect", () => {
      clearTimeout(timer);
      socket.off("error", onError);
      socket.setTimeout(WAIT_MS);
      socket.on("timeout", () => socket.destroy(new Error("The router did not answer.")));
      socket.on("error", () => {});
      resolve(socket);
    });
  });
}

async function openTls(box: LineBox) {
  const address = await boxAddress(box.host);
  return new Promise<tls.TLSSocket>((resolve, reject) => {
    const socket = tls.connect({ ...tlsOptions(box.host), host: address, port: box.port || 8729 });
    let reached = false;
    const fail = () => {
      clearTimeout(timer);
      socket.destroy();
      reject(
        new BoxError(
          reached
            ? "The router did not accept an encrypted connection. Check that its api-ssl service has a certificate."
            : "The router did not answer. Check that its api-ssl service is on and its firewall allows this website.",
        ),
      );
    };
    const timer = setTimeout(fail, WAIT_MS);
    socket.once("connect", () => {
      reached = true;
    });
    socket.once("error", fail);
    socket.once("close", fail);
    socket.once("secureConnect", () => {
      clearTimeout(timer);
      socket.off("error", fail);
      socket.off("close", fail);
      socket.setTimeout(WAIT_MS);
      socket.on("timeout", () => socket.destroy(new Error("The router did not answer.")));
      socket.on("error", () => {});
      resolve(socket);
    });
  });
}

/** Ready for the login. An encrypted box has already proved it is the saved one. */
async function openRouter(box: LineBox) {
  const socket = box.encrypted ? await openTls(box) : await openSocket(await boxAddress(box.host), box.port || 8728);
  const problem = box.encrypted ? checkCert(socket as tls.TLSSocket, box) : null;
  if (problem) {
    socket.destroy();
    throw problem;
  }
  const timer = setTimeout(() => socket.destroy(new Error("The router did not answer.")), JOB_MS);
  socket.once("close", () => clearTimeout(timer));
  return socket;
}

/** A router has an address for every subscriber who is online, so a list can be long. */
const MOST_ROWS = 20_000;

async function call(socket: net.Socket, holder: { buf: Buffer }, words: string[]) {
  socket.write(encodeSentence(words));
  const rows: Record<string, string>[] = [];
  let trap = "";
  for (let i = 0; i < MOST_ROWS; i += 1) {
    const sentence = await readSentence(socket, holder);
    if (sentence.tag === "!re") {
      rows.push(wordsToRow(sentence.words));
      continue;
    }
    if (sentence.tag === "!trap" || sentence.tag === "!fatal") {
      trap = valueOf(sentence.words, "message") || "The router refused the change.";
      if (sentence.tag === "!fatal") return { rows, ret: "", trap };
      continue;
    }
    if (sentence.tag === "!done") return { rows, ret: valueOf(sentence.words, "ret"), trap };
  }
  throw new Error("The router sent a reply that could not be read.");
}

async function login(socket: net.Socket, holder: { buf: Buffer }, user: string, password: string) {
  const first = await call(socket, holder, ["/login", `=name=${user}`, `=password=${password}`]);
  if (!first.trap && !first.ret) return;
  let challenge = first.ret;
  if (!challenge) {
    const opened = await call(socket, holder, ["/login"]);
    challenge = opened.ret;
  }
  if (!challenge) throw new Error("The router refused the login.");
  const digest = crypto
    .createHash("md5")
    .update(Buffer.concat([Buffer.from([0]), Buffer.from(password, "utf8"), Buffer.from(challenge, "hex")]))
    .digest("hex");
  const second = await call(socket, holder, ["/login", `=name=${user}`, `=response=00${digest}`]);
  if (second.trap) throw new Error("The router refused the login.");
}

function routerMessage(error: unknown) {
  if (error instanceof BoxError) return error.message;
  if (error instanceof Error && error.message.startsWith("The router")) return error.message;
  const code = typeof error === "object" && error && "code" in error ? String((error as { code?: string }).code) : "";
  if (code === "ENOTFOUND" || code === "ECONNREFUSED" || code === "ETIMEDOUT" || code === "EHOSTUNREACH" || code === "ECONNRESET" || code === "EAI_AGAIN") {
    return "The router did not answer.";
  }
  return "The router did not answer.";
}

/** Ends the sessions of one username that are online now. `left` is why one could not be ended, or "". */
async function dropSessions(socket: net.Socket, holder: { buf: Buffer }, lineName: string) {
  const active = await call(socket, holder, ["/ppp/active/print", "=.proplist=.id", `?name=${lineName}`]);
  if (active.trap) return { dropped: 0, left: active.trap };
  let dropped = 0;
  for (const row of active.rows) {
    if (!row[".id"]) continue;
    const removed = await call(socket, holder, ["/ppp/active/remove", `=.id=${row[".id"]}`]);
    // A session that ended by itself in between is gone as well.
    if (removed.trap && !/no such item/i.test(removed.trap)) return { dropped, left: removed.trap };
    dropped += 1;
  }
  return { dropped, left: "" };
}

async function mikrotikPush(box: LineBox, lineName: string, up: boolean): Promise<LinePush> {
  let socket: net.Socket | null = null;
  try {
    socket = await openRouter(box);
    const holder = { buf: Buffer.alloc(0) };
    await login(socket, holder, box.user, box.secret);
    const listed = await call(socket, holder, ["/ppp/secret/print", "=.proplist=.id", `?name=${lineName}`]);
    if (listed.trap) return { state: "error", detail: "The router refused the change, so the network line did not change." };
    const ids = listed.rows.map((row) => row[".id"]).filter(Boolean);
    if (ids.length === 0) return { state: "error", detail: "That PPPoE username is not on the router, so the network line did not change." };
    for (const id of ids) {
      const set = await call(socket, holder, ["/ppp/secret/set", `=.id=${id}`, `=disabled=${up ? "no" : "yes"}`]);
      if (set.trap) return { state: "error", detail: "The router refused the change, so the network line did not change." };
    }
    if (!up) {
      const { left } = await dropSessions(socket, holder, lineName);
      if (left) return { state: "warn", detail: "The login is disabled on the router. The current session could not be dropped." };
    }
    return {
      state: "ok",
      detail: up ? "The line is active on the router." : "The line is disconnected on the router.",
    };
  } catch (error) {
    return { state: "error", detail: `The network line did not change. ${routerMessage(error)}` };
  } finally {
    socket?.destroy();
  }
}

function radiusAttribute(type: number, value: Buffer) {
  return Buffer.concat([Buffer.from([type, value.length + 2]), value]);
}

function disconnectPacket(secret: string, username: string, sessionId: string, nasIp: string) {
  const attributes: Buffer[] = [radiusAttribute(1, Buffer.from(username, "utf8"))];
  if (sessionId && sessionId.length <= 253) attributes.push(radiusAttribute(44, Buffer.from(sessionId, "utf8")));
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(nasIp)) {
    const parts = nasIp.split(".").map((part) => Number(part));
    if (parts.every((part) => part >= 0 && part <= 255)) attributes.push(radiusAttribute(4, Buffer.from(parts)));
  }
  const body = Buffer.concat(attributes);
  const header = Buffer.alloc(4);
  header[0] = 40;
  header[1] = crypto.randomBytes(1)[0];
  header.writeUInt16BE(20 + body.length, 2);
  const authenticator = crypto.createHash("md5").update(Buffer.concat([header, Buffer.alloc(16), body, Buffer.from(secret, "utf8")])).digest();
  return Buffer.concat([header, authenticator, body]);
}

function signedReply(packet: Buffer, requestAuth: Buffer, secret: string) {
  if (packet.length < 20) return false;
  const expected = crypto
    .createHash("md5")
    .update(Buffer.concat([packet.subarray(0, 4), requestAuth, packet.subarray(20), Buffer.from(secret, "utf8")]))
    .digest();
  const received = packet.subarray(4, 20);
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}

/** The session is not on the router any more, so its record in radacct is an old one. */
function sessionGone(reply: Buffer) {
  for (let at = 20; at + 2 <= reply.length && reply[at + 1] >= 2; at += reply[at + 1]) {
    if (reply[at] === 101 && reply[at + 1] === 6 && at + 6 <= reply.length) return reply.readUInt32BE(at + 2) === 503;
  }
  return false;
}

function disconnectSession(host: string, secret: string, username: string, sessionId: string) {
  const packet = disconnectPacket(secret, username, sessionId, host);
  const requestAuth = packet.subarray(4, 20);
  return new Promise<boolean>((resolve) => {
    const socket = dgram.createSocket("udp4");
    const timer = setTimeout(() => {
      socket.close();
      resolve(false);
    }, 4000);
    socket.once("error", () => {
      clearTimeout(timer);
      socket.close();
      resolve(false);
    });
    socket.once("message", (message) => {
      clearTimeout(timer);
      socket.close();
      const code = message[0];
      resolve(signedReply(message, requestAuth, secret) && (code === 41 || (code === 42 && sessionGone(message))));
    });
    socket.send(packet, 3799, host, (error) => {
      if (!error) return;
      clearTimeout(timer);
      socket.close();
      resolve(false);
    });
  });
}

function radiusMessage(error: unknown) {
  if (error instanceof BoxError) return error.message;
  const code = typeof error === "object" && error && "code" in error ? String((error as { code?: string }).code) : "";
  if (code === "ER_ACCESS_DENIED_ERROR" || code === "ER_ACCESS_DENIED_NO_PASSWORD_ERROR") return "The RADIUS database refused the login.";
  if (code === "HANDSHAKE_NO_SSL_SUPPORT" || code === "HANDSHAKE_SSL_ERROR") {
    return "The RADIUS database did not accept an encrypted connection. Turn on TLS in MySQL or MariaDB.";
  }
  if (code === "ER_BAD_DB_ERROR") return "That RADIUS database name was not found.";
  if (["ER_TABLEACCESS_DENIED_ERROR", "ER_COLUMNACCESS_DENIED_ERROR", "ER_DBACCESS_DENIED_ERROR", "ER_OPTION_PREVENTS_STATEMENT"].includes(code)) {
    return "The RADIUS database accepted the login, but does not let it change radcheck and read radacct. Give it the rights shown in the steps in Settings.";
  }
  if (code === "ER_BAD_FIELD_ERROR") return "The radcheck or radacct table does not have the columns FreeRADIUS uses.";
  if (code === "ER_NO_SUCH_TABLE") return "The RADIUS database is missing radcheck or radacct.";
  if (
    code === "ENOTFOUND" ||
    code === "ECONNREFUSED" ||
    code === "ETIMEDOUT" ||
    code === "EHOSTUNREACH" ||
    code === "ECONNRESET" ||
    code === "EAI_AGAIN" ||
    code === "PROTOCOL_CONNECTION_LOST"
  ) {
    return "The RADIUS database did not answer.";
  }
  return "The RADIUS database could not be updated.";
}

async function radiusPush(box: LineBox, lineName: string, up: boolean): Promise<LinePush> {
  try {
    return await radiusUpdate(box, lineName, up);
  } catch (error) {
    return { state: "error", detail: `The network line did not change. ${radiusMessage(error)}` };
  }
}

/** The parts of a mysql2 connection that its own startTLS uses. */
type TlsHook = {
  stream: net.Socket;
  packetParser: { execute: (data: Buffer) => void };
  _handleNetworkError: (error: Error) => void;
  startTLS: (onSecure: (error?: Error) => void) => void;
};

/**
 * mysql2 cannot be told to trust one exact certificate, so its startTLS is replaced with one that asks `check` before
 * the login is sent. If a later mysql2 stops calling startTLS, its own strict check applies and the connection is
 * refused, never left open.
 */
async function openRadius(box: LineBox, check: (socket: tls.TLSSocket) => Error | null = (socket) => checkCert(socket, box)) {
  const mysql = await import("mysql2");
  const address = await boxAddress(box.host);
  const conn = mysql.createConnection({
    host: box.host,
    port: box.port || 3306,
    user: box.user,
    password: box.secret,
    database: box.database,
    connectTimeout: WAIT_MS,
    multipleStatements: false,
    stream: () => net.connect({ host: address, port: box.port || 3306, noDelay: true }),
    ...(box.encrypted ? { ssl: { rejectUnauthorized: true, verifyIdentity: true } } : {}),
  });
  conn.on("error", () => {});
  let refused: Error | null = null;
  const hook = conn as unknown as TlsHook;
  hook.startTLS = function startTLS(onSecure) {
    let answered = false;
    const answer = (error?: Error) => {
      if (answered) return;
      answered = true;
      onSecure(error);
    };
    this.stream.removeAllListeners("data");
    const secure = tls.connect({ ...tlsOptions(box.host), socket: this.stream });
    secure.once("secureConnect", () => {
      refused = check(secure);
      if (refused) secure.destroy();
      answer(refused ?? undefined);
    });
    secure.on("error", (error) => (answered ? this._handleNetworkError(error) : answer(error)));
    secure.on("data", (data) => this.packetParser.execute(data));
    this.stream = secure;
  };
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      conn.promise().connect(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new BoxError("The RADIUS database did not answer.")), WAIT_MS);
      }),
    ]);
  } catch (error) {
    conn.destroy();
    throw refused ?? error;
  } finally {
    clearTimeout(timer);
  }
  const ready = conn.promise();
  /** A database that stops answering must not hold up the lines of every other ISP. */
  const within = async <T>(work: Promise<T>) => {
    let late: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          late = setTimeout(() => {
            conn.destroy();
            reject(new BoxError("The RADIUS database did not answer."));
          }, WAIT_MS);
        }),
      ]);
    } finally {
      clearTimeout(late);
    }
  };
  return {
    query: async (sql: string) => (await within(ready.query(sql)))[0],
    execute: async (sql: string, values: string[]) => (await within(ready.execute(sql, values)))[0],
    destroy: () => conn.destroy(),
    end: async () => {
      await within(ready.end()).catch(() => {});
    },
  };
}

type Radius = Awaited<ReturnType<typeof openRadius>>;

const rowsOf = <T>(result: unknown) => (Array.isArray(result) ? (result as T[]) : []);
const IS_BLOCK = (row: { attribute?: unknown; value?: unknown }) => String(row.attribute).toLowerCase() === "auth-type" && String(row.value).toLowerCase() === "reject";

/** Whether RADIUS has this username at all. Some set-ups keep only a group for it. */
async function inGroup(conn: Radius, lineName: string) {
  try {
    return rowsOf(await conn.execute("SELECT username FROM radusergroup WHERE username = ? LIMIT 1", [lineName])).length > 0;
  } catch (error) {
    if (error instanceof BoxError) throw error;
    return false; // No such table, or no right to read it.
  }
}

async function radiusUpdate(box: LineBox, lineName: string, up: boolean): Promise<LinePush> {
  const conn = await openRadius(box);
  let sessions: { nas: string; id: string }[] = [];
  try {
    const saved = rowsOf<{ attribute?: unknown; op?: unknown; value?: unknown }>(await conn.execute("SELECT attribute, op, value FROM radcheck WHERE username = ?", [lineName]));
    if (saved.every(IS_BLOCK) && !(await inGroup(conn, lineName))) {
      return { state: "error", detail: "That PPPoE username is not on RADIUS, so the network line did not change." };
    }
    if (up) {
      await conn.execute("DELETE FROM radcheck WHERE username = ? AND attribute = 'Auth-Type' AND op = ':=' AND value = 'Reject'", [lineName]);
      return { state: "ok", detail: "The line can connect again." };
    }
    if (!saved.some((row) => IS_BLOCK(row) && row.op === ":=")) {
      await conn.execute("INSERT INTO radcheck (username, attribute, op, value) VALUES (?, 'Auth-Type', ':=', 'Reject')", [lineName]);
    }
    const open = await conn.execute("SELECT nasipaddress, acctsessionid FROM radacct WHERE username = ? AND acctstoptime IS NULL", [lineName]);
    sessions = rowsOf<{ nasipaddress?: unknown; acctsessionid?: unknown }>(open).map((row) => ({ nas: String(row.nasipaddress ?? ""), id: String(row.acctsessionid ?? "") }));
  } finally {
    await conn.end();
  }
  return endSessions(box, lineName, sessions);
}

/** The next login is blocked by now. What is left is somebody who is online already: they stay online until the session ends. */
async function endSessions(box: LineBox, lineName: string, sessions: { nas: string; id: string }[]): Promise<LinePush> {
  if (sessions.length === 0) return { state: "ok", detail: "The line is blocked on RADIUS." };
  const done: LinePush = { state: "ok", detail: "The line is blocked on RADIUS and the current session was dropped." };
  let why = "";
  let waiting = sessions;
  if (box.router) {
    const answer = await dropOnRouter(box.router, lineName);
    if ("error" in answer) why = ` ${answer.error}`;
    else if (answer.dropped > 0) return done;
    else {
      // Not online there. For a session of this very router that settles it: radacct has an old record.
      waiting = sessions.filter((session) => !answer.addresses.includes(session.nas));
      if (waiting.length === 0) return { state: "ok", detail: "The line is blocked on RADIUS, and it is not online on the router." };
      why = " It is not online on the router in Settings, but RADIUS shows it online on another one.";
    }
  }
  if (box.coaSecret) {
    const ended = await Promise.all(
      waiting.map(({ nas, id }) => {
        // The address comes from the ISP's own database, so it gets the same check as the box.
        const allowed = net.isIP(nas) !== 0 && (process.env.NODE_ENV !== "production" || isPublicAddress(nas));
        return allowed ? disconnectSession(nas, box.coaSecret, lineName, id) : false;
      }),
    );
    if (ended.every(Boolean)) return done;
  } else if (!box.router) why = " Add the router login in Settings, so the app can drop it.";
  return { state: "warn", detail: `The line is blocked for the next login, but it may still be online. The current session could not be dropped.${why}` };
}

async function dropOnRouter(router: LineBox, lineName: string): Promise<{ dropped: number; addresses: string[] } | { error: string }> {
  let socket: net.Socket | null = null;
  try {
    socket = await openRouter(router);
    const holder = { buf: Buffer.alloc(0) };
    await login(socket, holder, router.user, router.secret);
    const { dropped, left } = await dropSessions(socket, holder, lineName);
    if (left) return { error: "The router refused to drop it." };
    if (dropped > 0) return { dropped, addresses: [] };
    const { rows } = await call(socket, holder, ["/ip/address/print", "=.proplist=address"]);
    return { dropped, addresses: rows.map((row) => (row.address ?? "").split("/")[0]) };
  } catch (error) {
    return { error: routerMessage(error) };
  } finally {
    socket?.destroy();
  }
}
