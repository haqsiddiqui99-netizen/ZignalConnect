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
};

/** The certificate is a public one that matches the address, so it may be renewed without asking the owner. */
export const VERIFIED = "verified";

export function lineBox(provider: ProviderRecord | undefined): LineBox | null {
  if (!provider || (provider.line_kind !== "mikrotik" && provider.line_kind !== "radius")) return null;
  return {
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

/** Logs in and changes nothing. Returns what went wrong, or "". */
export async function testLogin(box: LineBox) {
  try {
    if (box.kind === "mikrotik") {
      const socket = await openRouter(box);
      try {
        await login(socket, { buf: Buffer.alloc(0) }, box.user, box.secret);
      } finally {
        socket.destroy();
      }
    } else {
      const conn = await openRadius(box);
      try {
        await conn.query("SELECT 1 FROM radcheck LIMIT 1");
      } finally {
        await conn.end().catch(() => {});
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
    socket.on("data", onData);
    socket.on("error", onError);
    pull();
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
  if (!box.encrypted) return openSocket(await boxAddress(box.host), box.port || 8728);
  const socket = await openTls(box);
  const problem = checkCert(socket, box);
  if (problem) {
    socket.destroy();
    throw problem;
  }
  return socket;
}

async function call(socket: net.Socket, holder: { buf: Buffer }, words: string[]) {
  socket.write(encodeSentence(words));
  const rows: Record<string, string>[] = [];
  let trap = "";
  for (let i = 0; i < 40; i += 1) {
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
      const active = await call(socket, holder, ["/ppp/active/print", "=.proplist=.id", `?name=${lineName}`]);
      if (active.trap) {
        return { state: "warn", detail: "The login is disabled on the router. The current session could not be dropped." };
      }
      for (const row of active.rows) {
        if (!row[".id"]) continue;
        const removed = await call(socket, holder, ["/ppp/active/remove", `=.id=${row[".id"]}`]);
        if (removed.trap) return { state: "warn", detail: "The login is disabled on the router. The current session could not be dropped." };
      }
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
      resolve((code === 41 || code === 42) && signedReply(message, requestAuth, secret) && code === 41);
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
  return conn.promise();
}

async function radiusUpdate(box: LineBox, lineName: string, up: boolean): Promise<LinePush> {
  const conn = await openRadius(box);
  try {
    await conn.execute("DELETE FROM radcheck WHERE username = ? AND attribute = 'Auth-Type' AND op = ':=' AND value = 'Reject'", [lineName]);
    if (up) return { state: "ok", detail: "The line can connect again." };
    await conn.execute("INSERT INTO radcheck (username, attribute, op, value) VALUES (?, 'Auth-Type', ':=', 'Reject')", [lineName]);
    if (!box.coaSecret) {
      return {
        state: "warn",
        detail: "The line is blocked for the next login. Add the disconnect secret in Settings to drop a session that is already online.",
      };
    }
    const [rows] = await conn.execute("SELECT nasipaddress, acctsessionid FROM radacct WHERE username = ? AND acctstoptime IS NULL", [lineName]);
    const sessions = Array.isArray(rows) ? (rows as { nasipaddress?: unknown; acctsessionid?: unknown }[]) : [];
    if (sessions.length === 0) return { state: "ok", detail: "The line is blocked on RADIUS." };
    let failed = 0;
    for (const session of sessions) {
      const nas = String(session.nasipaddress ?? "");
      const sessionId = String(session.acctsessionid ?? "");
      // The address comes from the ISP's own database, so it gets the same check as the box.
      const allowed = process.env.NODE_ENV !== "production" || isPublicAddress(nas);
      if (!nas || !allowed || !(await disconnectSession(nas, box.coaSecret, lineName, sessionId))) failed += 1;
    }
    if (failed === 0) return { state: "ok", detail: "The line is blocked on RADIUS and the current session was dropped." };
    return { state: "warn", detail: "The line is blocked for the next login. The current session could not be dropped." };
  } finally {
    await conn.end().catch(() => {});
  }
}
