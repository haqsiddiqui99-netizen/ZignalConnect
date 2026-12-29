import dns from "node:dns/promises";
import net from "node:net";

/** A problem reaching an ISP's network box, worded for the desk. */
export class BoxError extends Error {}

const PRIVATE = new net.BlockList();
for (const [range, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const) {
  PRIVATE.addSubnet(range, bits, "ipv4");
}
// Only 2000::/3 is public. Inside it, these two can carry a private IPv4 address.
PRIVATE.addSubnet("2002::", 16, "ipv6");
PRIVATE.addSubnet("2001::", 32, "ipv6");
const PUBLIC6 = new net.BlockList();
PUBLIC6.addSubnet("2000::", 3, "ipv6");

export function isPublicAddress(ip: string) {
  if (net.isIPv4(ip)) return !PRIVATE.check(ip, "ipv4");
  return net.isIPv6(ip) && PUBLIC6.check(ip, "ipv6") && !PRIVATE.check(ip, "ipv6");
}

/**
 * The IP address to connect to. On the live site it must be on the public internet, so a desk cannot aim this
 * server at its own private network. Callers connect to the address returned, never to the name again, because a
 * name can answer differently the second time. A development machine may use a router on its own network.
 */
export async function boxAddress(host: string) {
  let found: string[];
  try {
    found = (await dns.lookup(host, { all: true })).map((item) => item.address);
  } catch {
    throw new BoxError("That address was not found.");
  }
  if (process.env.NODE_ENV === "production" && !found.every(isPublicAddress)) {
    throw new BoxError("That address is inside a private network. Use the public address of the router or database.");
  }
  return found[0];
}
