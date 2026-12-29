// A pretend MikroTik router and RADIUS database that speak TLS, for line-security-run.mjs.
import crypto from "node:crypto";
import net from "node:net";
import tls from "node:tls";

const der = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  const size = body.length < 128 ? [body.length] : body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 255];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
};

/** A new key and a certificate signed by `issuer`, or by itself. */
export function makeCert(name, issuer) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const algorithm = der(0x30, Buffer.from("06082a8648ce3d040302", "hex"));
  const named = (text) => der(0x30, der(0x31, der(0x30, Buffer.from("0603550403", "hex"), der(0x0c, Buffer.from(text)))));
  const body = der(
    0x30,
    der(0x02, Buffer.from([1, ...crypto.randomBytes(8)])),
    algorithm,
    named(issuer?.name ?? name),
    der(0x30, der(0x17, Buffer.from("200101000000Z")), der(0x17, Buffer.from("210101000000Z"))), // Expired, as a forgotten router's would be.
    named(name),
    publicKey.export({ type: "spki", format: "der" }),
  );
  const raw = der(0x30, body, algorithm, der(0x03, Buffer.from([0]), crypto.sign("sha256", body, issuer?.privateKey ?? privateKey)));
  return {
    name,
    raw,
    privateKey,
    key: privateKey.export({ type: "pkcs8", format: "pem" }),
    cert: `-----BEGIN CERTIFICATE-----\n${raw.toString("base64").match(/.{1,64}/g).join("\n")}\n-----END CERTIFICATE-----\n`,
  };
}

const listen = (server) => new Promise((done) => server.listen(0, "127.0.0.1", () => done(server.address().port)));

/** Understands the few API sentences the app sends. Every word it receives is kept in `heard`. */
export async function fakeRouter(cert) {
  const box = { cert, heard: [], password: "right" };
  const serve = (socket) => {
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
        box.heard.push(...words);
        if (words[0] === "/login" && !words.includes(`=password=${box.password}`)) say("!trap", "=message=invalid user name or password");
        if (words[0].endsWith("/print")) say("!re", "=.id=*1");
        say("!done");
        words = [];
      }
    });
  };
  const server = cert
    ? tls.createServer({ key: cert.key, cert: cert.cert }, serve)
    : net.createServer(serve);
  server.on("tlsClientError", () => {});
  box.port = await listen(server);
  box.swap = (next) => server.setSecureContext({ key: next.key, cert: next.cert });
  box.close = () => server.close();
  return box;
}

/** Greets like MySQL 8, moves to TLS when asked, and records each packet and whether it came encrypted. */
export async function fakeRadius(cert, offersTls = true) {
  const box = { cert, heard: [], count: 0 };
  const packet = (seq, body) => Buffer.concat([Buffer.from([body.length & 255, body.length >> 8, 0, seq]), body]);
  const caps = 0x0008a209 | (offersTls ? 0x800 : 0);
  const server = net.createServer((plain) => {
    let socket = plain;
    let buf = Buffer.alloc(0);
    let loggedIn = false;
    const id = (box.count += 1);
    const onData = (data) => {
      buf = Buffer.concat([buf, data]);
      while (buf.length >= 4 && buf.length >= 4 + buf.readUIntLE(0, 3)) {
        const size = buf.readUIntLE(0, 3);
        const seq = buf[3];
        const body = buf.subarray(4, 4 + size);
        buf = buf.subarray(4 + size);
        if (!loggedIn && size === 32) {
          plain.off("data", onData);
          // The first TLS bytes can arrive in the same chunk as the request for TLS.
          plain.pause();
          if (buf.length > 0) plain.unshift(buf);
          buf = Buffer.alloc(0);
          socket = new tls.TLSSocket(plain, { isServer: true, key: box.cert.key, cert: box.cert.cert });
          socket.on("error", () => {});
          socket.on("data", onData);
          return;
        }
        box.heard.push({ id, encrypted: socket !== plain, text: body.toString("latin1") });
        if (loggedIn && body[0] === 1) return socket.end();
        if (loggedIn && body[0] === 0x16) {
          socket.write(packet(seq + 1, Buffer.concat([Buffer.from([0xff, 0x7a, 0x04]), Buffer.from("#42S02no table")]))); // ER_NO_SUCH_TABLE
        } else {
          loggedIn = true;
          socket.write(packet(seq + 1, Buffer.from([0, 0, 0, 2, 0, 0, 0])));
        }
      }
    };
    plain.on("error", () => {});
    plain.on("data", onData);
    const low = Buffer.from([caps & 255, (caps >> 8) & 255]);
    const high = Buffer.from([(caps >> 16) & 255, (caps >> 24) & 255]);
    plain.write(
      packet(
        0,
        Buffer.concat([Buffer.from("\x0a8.0.36\0"), Buffer.from([1, 0, 0, 0]), Buffer.from("abcdefgh\0"), low, Buffer.from([45, 2, 0]), high, Buffer.from([21]), Buffer.alloc(10), Buffer.from("ijklmnopqrst\0"), Buffer.from("mysql_native_password\0")]),
      ),
    );
  });
  box.port = await listen(server);
  box.close = () => server.close();
  return box;
}
