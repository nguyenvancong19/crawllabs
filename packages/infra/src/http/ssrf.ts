/**
 * SSRF guard (SAD 05 §5.2). Every address a hostname resolves to (A and AAAA) must be public;
 * the check runs inside the connection's DNS lookup, so the socket connects to exactly the address
 * that was checked (no DNS-rebinding window) and every redirect hop is checked again.
 *
 * IPv4 uses a deny list of special-purpose ranges. IPv6 uses an allow list: only global unicast
 * (`2000::/3`) minus the special ranges inside it, which also rules out every form that embeds an
 * IPv4 address (mapped, compatible, SIIT, NAT64, 6to4, Teredo).
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { networkInterfaces } from "node:os";

const IPV4_DENY: readonly [string, number][] = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, incl. cloud metadata 169.254.169.254
  ["172.16.0.0", 12], // private, incl. Docker bridge networks
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.31.196.0", 24], // AS112
  ["192.52.193.0", 24], // AMT
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // private
  ["192.175.48.0", 24], // AS112 direct delegation
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved + broadcast
];

const IPV6_GLOBAL_UNICAST: readonly [string, number] = ["2000::", 3];
const IPV6_DENY_IN_GLOBAL: readonly [string, number][] = [
  ["2001::", 23], // IETF protocol assignments, incl. Teredo 2001::/32, ORCHID, benchmarking
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4
  ["3fff::", 20], // documentation
];

// One list per family: a BlockList also matches IPv4 addresses against IPv4-mapped IPv6 rules.
const DENY_V4 = new BlockList();
const ALLOW_V6 = new BlockList();
const DENY_V6 = new BlockList();
for (const [net, prefix] of IPV4_DENY) DENY_V4.addSubnet(net, prefix, "ipv4");
ALLOW_V6.addSubnet(IPV6_GLOBAL_UNICAST[0], IPV6_GLOBAL_UNICAST[1], "ipv6");
for (const [net, prefix] of IPV6_DENY_IN_GLOBAL) DENY_V6.addSubnet(net, prefix, "ipv6");

export type AddressPolicy = (address: string) => boolean;

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !DENY_V4.check(address, "ipv4");
  if (family === 6) return ALLOW_V6.check(address, "ipv6") && !DENY_V6.check(address, "ipv6");
  return false;
}

/**
 * The default crawler policy: public, and not one of this machine's own addresses (on Linux,
 * traffic to the host's public IP reaches services bound to 0.0.0.0). Behind NAT, pass the
 * egress IPs in `extraDenied` (env `EGRESS_PUBLIC_IPS`).
 */
export function crawlerAddressPolicy(extraDenied: readonly string[] = []): AddressPolicy {
  const own = new Set<string>(extraDenied);
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) own.add(entry.address);
  }
  return (address) => isPublicAddress(address) && !own.has(address);
}

export class BlockedDestinationError extends Error {
  readonly code = "BLOCKED_DESTINATION";

  constructor(
    readonly host: string,
    readonly address: string,
  ) {
    super(`Refusing to connect to ${host} (${address}): not a public address`);
    this.name = "BlockedDestinationError";
  }
}

export interface ResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

const DNS_TIMEOUT_MS = 5_000;

function withTimeout<T>(promise: Promise<T>, ms: number, host: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(`DNS lookup for ${host} timed out`), { code: "EAI_AGAIN" })), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Resolves every address of `host` and fails if any of them is not allowed. */
export async function resolveAllowed(host: string, allow: AddressPolicy = isPublicAddress): Promise<ResolvedAddress[]> {
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  const literal = isIP(bare);
  const addresses: ResolvedAddress[] =
    literal === 0
      ? (await withTimeout(dnsLookup(bare, { all: true, verbatim: true }), DNS_TIMEOUT_MS, bare)).map((a) => ({
          address: a.address,
          family: a.family as 4 | 6,
        }))
      : [{ address: bare, family: literal as 4 | 6 }];
  const denied = addresses.find((a) => !allow(a.address));
  if (denied) throw new BlockedDestinationError(host, denied.address);
  return addresses;
}

/** `net.connect`-compatible lookup that only ever yields allowed addresses. */
export function guardedLookup(allow: AddressPolicy = isPublicAddress): LookupFunction {
  return (hostname, options, callback) => {
    resolveAllowed(hostname, allow).then(
      (addresses) => {
        if (options.all) callback(null, addresses);
        else callback(null, addresses[0]!.address, addresses[0]!.family);
      },
      (error: NodeJS.ErrnoException) => callback(error, "", 0),
    );
  };
}
