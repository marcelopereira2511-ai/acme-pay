import { BlockList, isIP } from "node:net";

// What a merchant's webhook address may resolve to: the public internet and nothing else. A server
// that makes requests to an address a stranger typed is a way into everything it can reach and the
// stranger cannot: its own loopback, the cloud's metadata server (169.254.169.254), its private
// network. The lists follow the IANA special-purpose registries. IPv4 is refused by listing what
// is not public; IPv6 by allowing only global unicast (2000::/3) minus what that range reserves,
// so an address of a kind nobody has thought of yet is refused too.

const NOT_PUBLIC_V4: readonly (readonly [string, number])[] = [
  ["0.0.0.0", 8], // this network
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // shared address space (carrier-grade NAT)
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, and the cloud metadata server
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relay anycast (deprecated)
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, and the broadcast address
];

const RESERVED_INSIDE_GLOBAL_V6: readonly (readonly [string, number])[] = [
  ["2001::", 23], // IETF protocol assignments, Teredo, benchmarking, ORCHID
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4, which can hold any IPv4 address inside
  ["3fff::", 20], // documentation
];

function listOf(
  subnets: readonly (readonly [string, number])[],
  family: "ipv4" | "ipv6",
): BlockList {
  const list = new BlockList();
  for (const [network, prefix] of subnets) {
    list.addSubnet(network, prefix, family);
  }
  return list;
}

const NOT_PUBLIC_V4_LIST = listOf(NOT_PUBLIC_V4, "ipv4");
const GLOBAL_V6_LIST = listOf([["2000::", 3]], "ipv6");
const RESERVED_V6_LIST = listOf(RESERVED_INSIDE_GLOBAL_V6, "ipv6");

/**
 * Whether the text is an IP address, written plainly, on the public internet. Anything else is
 * refused: a name (it has to be resolved first), the decimal, hexadecimal and octal spellings of
 * an IPv4 address that some resolvers accept, a scope id, a port, brackets, a stray space, and an
 * IPv4-mapped IPv6 address even when the address inside is public (it is refused whole and not
 * unwrapped, so there is no second spelling of 127.0.0.1 to forget).
 */
export function isPublicAddress(address: string): boolean {
  if (address.includes("%")) {
    return false;
  }
  const family = isIP(address);
  if (family === 4) {
    return !NOT_PUBLIC_V4_LIST.check(address, "ipv4");
  }
  if (family === 6) {
    return GLOBAL_V6_LIST.check(address, "ipv6") && !RESERVED_V6_LIST.check(address, "ipv6");
  }
  return false;
}
