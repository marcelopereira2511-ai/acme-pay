import { describe, expect, it } from "vitest";
import { isPublicAddress } from "../src/deliveries/address-guard.ts";

// What a merchant's webhook address may resolve to: only the public internet. Everything the
// server itself can reach and the internet cannot (its own loopback, the cloud's metadata server,
// its private network) is refused, which is what stops a webhook address from being a way in.
describe("isPublicAddress", () => {
  it.each([
    "8.8.8.8",
    "1.1.1.1",
    "93.184.216.34",
    "172.15.255.255",
    "172.32.0.1",
    "100.63.255.255",
    "100.128.0.1",
    "2606:4700:4700::1111",
    "2001:4860:4860::8888",
  ])("accepts the public address %s", (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });

  it.each([
    ["this network", "0.0.0.0"],
    ["this network (any)", "0.255.255.255"],
    ["private 10/8", "10.0.0.1"],
    ["private 10/8 (top)", "10.255.255.255"],
    ["shared address space", "100.64.0.1"],
    ["shared address space (top)", "100.127.255.255"],
    ["loopback", "127.0.0.1"],
    ["loopback (other)", "127.255.255.254"],
    ["link-local and the cloud metadata server", "169.254.169.254"],
    ["private 172.16/12", "172.16.0.1"],
    ["private 172.16/12 (top)", "172.31.255.255"],
    ["IETF protocol assignments", "192.0.0.1"],
    ["documentation 192.0.2/24", "192.0.2.1"],
    ["private 192.168/16", "192.168.1.1"],
    ["benchmarking", "198.18.0.1"],
    ["benchmarking (top)", "198.19.255.255"],
    ["documentation 198.51.100/24", "198.51.100.1"],
    ["documentation 203.0.113/24", "203.0.113.1"],
    ["multicast", "224.0.0.1"],
    ["reserved", "240.0.0.1"],
    ["broadcast", "255.255.255.255"],
    ["IPv6 unspecified", "::"],
    ["IPv6 loopback", "::1"],
    ["IPv4-mapped loopback", "::ffff:127.0.0.1"],
    ["IPv4-mapped loopback in hex", "::ffff:7f00:1"],
    ["IPv4-mapped private", "::ffff:10.0.0.1"],
    ["IPv4-mapped public (refused whole, not unwrapped)", "::ffff:8.8.8.8"],
    ["IPv6 link-local", "fe80::1"],
    ["IPv6 unique local", "fc00::1"],
    ["IPv6 unique local (fd)", "fd12:3456::1"],
    ["IPv6 multicast", "ff02::1"],
    ["IPv6 documentation", "2001:db8::1"],
    ["Teredo", "2001::1"],
    ["6to4 holding a loopback address", "2002:7f00:1::"],
    ["NAT64 holding a loopback address", "64:ff9b::7f00:1"],
    ["discard prefix", "100::1"],
    ["IPv6 site-local", "fec0::1"],
  ])("refuses %s (%s)", (_label, address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each([
    ["nothing", ""],
    ["a name", "localhost"],
    ["a name that looks like one", "example.com"],
    ["an octet out of range", "999.1.1.1"],
    ["too few octets", "1.2.3"],
    ["a decimal form of 127.0.0.1", "2130706433"],
    ["a hexadecimal form of 127.0.0.1", "0x7f000001"],
    ["an octal form of 127.0.0.1", "0177.0.0.1"],
    ["an address with a scope id", "2606:4700:4700::1111%eth0"],
    ["an address with a port", "8.8.8.8:80"],
    ["an address in brackets", "[2606:4700:4700::1111]"],
    ["a trailing space", "8.8.8.8 "],
  ])("refuses %s, which is not an address as written (%s)", (_label, text) => {
    expect(isPublicAddress(text)).toBe(false);
  });
});
