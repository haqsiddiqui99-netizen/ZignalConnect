// A scripted MikroTik router, a small RADIUS database, and a router that answers disconnect requests, for line-rights-run.mjs.
import crypto from "node:crypto";
import dgram from "node:dgram";
import net from "node:net";

const listen = (server) => new Promise((done) => server.listen(0, "127.0.0.1", () => done(server.address().port)));

/** `reply(words, say, socket)` answers each sentence. */
export async function scriptedRouter(reply) {
  const heard = [];
  const server = net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    let words = [];
    const say = (...sentence) => socket.write(Buffer.concat([...sentence.map((word) => Buffer.concat([Buffer.from([word.length]), Buffer.from(word)])), Buffer.from([0])]));
    socket.on("error", () => {});
    socket.on("data", (data) => {
      buf = Buffer.concat([buf, data]);
      while (buf.length > 0 && buf.length > buf[0]) {
        const word = buf.subarray(1, 1 + buf[0]).toString();
        buf = buf.subarray(1 + buf[0]);
        if (word) {
          words.push(word);
          continue;
        }
        heard.push(words.join(" "));
        reply(words, say, socket);
        words = [];
      }
    });
  });
  return { heard, port: await listen(server), close: () => server.close() };
}

const text = (value) => Buffer.concat([Buffer.from([Buffer.byteLength(value)]), Buffer.from(value)]);
const column = (name) => Buffer.concat([text("def"), text(""), text("t"), text("t"), text(name), text(name), Buffer.from([0x0c, 45, 0, 255, 0, 0, 0, 253, 0, 0, 0, 0, 0])]);
const EOF = Buffer.from([0xfe, 0, 0, 2, 0]);
const OK = Buffer.from([0, 1, 0, 2, 0, 0, 0]);

/** Speaks MySQL without TLS. `radcheck`, `groups` and `sessions` are its tables; `mayWrite` and `silent` are its moods. */
export async function smallRadius() {
  const box = { radcheck: [], groups: [], sessions: [], mayWrite: true, silent: false };
  const packet = (seq, body) => Buffer.concat([Buffer.from([body.length & 255, body.length >> 8, 0, seq]), body]);
  const run = (sql, name) => {
    if (sql.startsWith("DELETE")) box.radcheck = box.radcheck.filter((row) => !(row[0] === name && row[1] === "Auth-Type" && row[3] === "Reject"));
    else if (sql.startsWith("INSERT")) box.radcheck.push([name, "Auth-Type", ":=", "Reject"]);
    else if (sql.includes("FROM radcheck")) return box.radcheck.filter((row) => row[0] === name).map((row) => row.slice(1));
    else if (sql.includes("FROM radusergroup")) return box.groups.filter((item) => item === name).map((item) => [item]);
    else return box.sessions.filter((row) => row[0] === name).map((row) => row.slice(1));
  };
  const server = net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    let greeted = false;
    const statements = [];
    const caps = 0x0008a209;
    socket.on("error", () => {});
    socket.write(
      packet(0, Buffer.concat([Buffer.from("\x0a8.0.36\0"), Buffer.from([1, 0, 0, 0]), Buffer.from("abcdefgh\0"), Buffer.from([caps & 255, (caps >> 8) & 255, 45, 2, 0, (caps >> 16) & 255, (caps >> 24) & 255, 21]), Buffer.alloc(10), Buffer.from("ijklmnopqrst\0"), Buffer.from("mysql_native_password\0")])),
    );
    socket.on("data", (data) => {
      buf = Buffer.concat([buf, data]);
      while (buf.length >= 4 && buf.length >= 4 + buf.readUIntLE(0, 3)) {
        const size = buf.readUIntLE(0, 3);
        const body = buf.subarray(4, 4 + size);
        buf = buf.subarray(4 + size);
        const send = (...parts) => socket.write(Buffer.concat(parts.map((part, index) => packet(index + 1, part))));
        if (!greeted) {
          greeted = true;
          socket.write(packet(2, OK));
        } else if (body[0] === 1) socket.end();
        else if (box.silent) continue;
        else if (body[0] === 3) {
          const denied = !box.mayWrite && /^(INSERT|DELETE)/.test(body.subarray(1).toString());
          send(denied ? Buffer.concat([Buffer.from([0xff, 0x76, 0x04]), Buffer.from("#42000denied")]) : OK); // ER_TABLEACCESS_DENIED_ERROR
        } else if (body[0] === 0x16) {
          const sql = body.subarray(1).toString();
          statements.push(sql);
          const names = sql.startsWith("SELECT") ? sql.slice(7, sql.indexOf(" FROM")).split(", ") : [];
          const params = sql.split("?").length - 1;
          const head = Buffer.alloc(12);
          head.writeUInt32LE(statements.length, 1);
          head.writeUInt16LE(names.length, 5);
          head.writeUInt16LE(params, 7);
          send(head, ...Array(params).fill(column("?")), EOF, ...(names.length ? [...names.map(column), EOF] : []));
        } else if (body[0] === 0x17) {
          const sql = statements[body.readUInt32LE(1) - 1];
          // One text value: a length, then the username, at the very end.
          const name = /[A-Za-z0-9._@-]+$/.exec(body.toString("latin1"))[0];
          const rows = run(sql, name);
          if (!rows) send(OK);
          else {
            const names = sql.slice(7, sql.indexOf(" FROM")).split(", ");
            send(Buffer.from([names.length]), ...names.map(column), EOF, ...rows.map((row) => Buffer.concat([Buffer.from([0, 0]), ...row.map(text)])), EOF);
          }
        }
      }
    });
  });
  box.port = await listen(server);
  box.close = () => server.close();
  return box;
}

/** Answers disconnect requests on port 3799 of `address`: 41 for done, or 42 with this error cause. */
export async function disconnectPort(address, secret) {
  const socket = dgram.createSocket("udp4");
  const box = { cause: 0, close: () => socket.close() };
  socket.on("message", (request, from) => {
    const extra = box.cause ? Buffer.from([101, 6, 0, 0, box.cause >> 8, box.cause & 255]) : Buffer.alloc(0);
    const head = Buffer.from([box.cause ? 42 : 41, request[1], 0, 20 + extra.length]);
    const sign = crypto.createHash("md5").update(Buffer.concat([head, request.subarray(4, 20), extra, Buffer.from(secret)])).digest();
    socket.send(Buffer.concat([head, sign, extra]), from.port, from.address);
  });
  await new Promise((done, fail) => socket.once("error", fail).bind(3799, address, done));
  return box;
}
