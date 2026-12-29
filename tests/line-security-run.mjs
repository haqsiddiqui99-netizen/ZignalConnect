// Encrypted connections to a router and a RADIUS database. Run by line-security.test.mjs.
import { fakeRadius, fakeRouter, makeCert } from "./fake-boxes.mjs";
const { certFingerprint, pushLine, readCert, testLogin } = await import("../lib/line-link.ts");
const { boxAddress, isPublicAddress } = await import("../lib/box-address.ts");
const out = {};
const box = (kind, port, more = {}) => ({ kind, host: "127.0.0.1", port, user: "zignal", secret: "right", database: "radius", coaSecret: "", encrypted: true, cert: "", ...more });

// Router
const own = makeCert("router");
const router = await fakeRouter(own);
const probe = await readCert(box("mikrotik", router.port));
out.probe = probe.cert === own.raw.toString("base64");
out.probeHeard = router.heard.length;
out.fingerprint = certFingerprint(probe.cert);
const saved = box("mikrotik", router.port, { cert: probe.cert });
out.login = await testLogin(saved);
out.wrongPassword = await testLogin({ ...saved, secret: "wrong" });
out.cut = await pushLine(saved, "arjun", false);
out.disabled = router.heard.includes("=disabled=yes") && router.heard.includes("/ppp/active/remove");
router.heard.length = 0;
out.noPin = await pushLine({ ...saved, cert: "" }, "arjun", false);
router.swap(makeCert("router"));
out.impostor = await pushLine(saved, "arjun", false);
out.impostorHeard = router.heard.length;
router.close();
out.closed = await readCert(box("mikrotik", 9));
const old = await fakeRouter(null);
out.old = await pushLine(box("mikrotik", old.port, { encrypted: false }), "arjun", true);
old.close();

// RADIUS. MySQL signs its certificate with a private authority of its own.
const radius = await fakeRadius(makeCert("server", makeCert("authority")));
const shown = await readCert(box("radius", radius.port));
out.radiusProbe = shown.cert === radius.cert.raw.toString("base64");
out.radiusProbeHeard = radius.heard.length;
const kept = box("radius", radius.port, { cert: shown.cert });
out.radiusLogin = await testLogin(kept);
out.radiusHeard = radius.heard.some((item) => item.text.includes("zignal")) && radius.heard.every((item) => item.encrypted);
out.radiusPush = await pushLine(kept, "arjun", false);
const before = radius.count; // The last good connection may still be saying goodbye.
radius.cert = makeCert("server");
out.radiusImpostor = await pushLine(kept, "arjun", false);
out.radiusImpostorHeard = radius.count === before + 1 ? radius.heard.filter((item) => item.id > before).length : "not reached";
radius.close();
const bare = await fakeRadius(null, false);
out.radiusBare = await readCert(box("radius", bare.port));
out.radiusBarePush = await pushLine({ ...kept, port: bare.port }, "arjun", false);
out.radiusBareHeard = bare.heard.length;
out.radiusOld = await testLogin(box("radius", bare.port, { encrypted: false }));
bare.close();

// Addresses
out.addresses = Object.fromEntries(
  ["8.8.8.8", "103.21.244.5", "2606:4700::1", "10.1.2.3", "172.20.0.1", "192.168.88.1", "100.64.0.1", "127.0.0.1", "169.254.169.254", "0.0.0.0", "::1", "fd12::1", "fe80::1", "::ffff:10.0.0.1", "2002:0a00:0001::", "224.0.0.1"].map((ip) => [ip, isPublicAddress(ip)]),
);
process.env.NODE_ENV = "production";
out.names = await Promise.all(["localhost", "127.0.0.1", "2130706433", "0x7f.1"].map((host) => boxAddress(host).then(() => "allowed", (error) => error.message)));
out.live = await pushLine(saved, "arjun", false);
out.liveRadius = await readCert(kept);
console.log(JSON.stringify(out));
process.exit(0);
