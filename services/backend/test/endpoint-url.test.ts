import { describe, expect, it } from "vitest";
import { checkEndpointUrl, MAX_URL_LENGTH } from "../src/deliveries/endpoint-url.ts";

function reason(raw: string, options?: { allowInsecureLocal: boolean }) {
  const result = checkEndpointUrl(raw, options);
  return result.ok ? "ok" : result.reason;
}

describe("checkEndpointUrl", () => {
  it.each([
    "https://example.com/webhooks",
    "https://hooks.example.com:8443/in?x=1",
    "https://93.184.216.34/hook",
    "https://[2606:4700:4700::1111]/hook",
    "https://example.com",
  ])("accepts %s", (raw) => {
    expect(reason(raw)).toBe("ok");
  });

  it("gives back the address as it will be requested, normalised", () => {
    const result = checkEndpointUrl("HTTPS://Example.COM:443/a b");

    expect(result.ok && result.url.href).toBe("https://example.com/a%20b");
  });

  it.each([
    ["nothing", ""],
    ["a word", "not a url"],
    ["a path", "/webhooks"],
    ["a protocol with no host", "https://"],
  ])("refuses %s as not an address", (_label, raw) => {
    expect(reason(raw)).toBe("not_a_url");
  });

  it.each([
    ["plain http", "http://example.com/hook"],
    ["ftp", "ftp://example.com/hook"],
    ["file", "file:///etc/passwd"],
    ["javascript", "javascript:alert(1)"],
    ["data", "data:text/plain,hi"],
    ["gopher", "gopher://example.com/"],
  ])("refuses %s: only https", (_label, raw) => {
    expect(reason(raw)).toBe("not_https");
  });

  it.each([
    ["a user name", "https://user@example.com/hook"],
    ["a user name and password", "https://user:pass@example.com/hook"],
    ["an empty user name with a password", "https://:pass@example.com/hook"],
  ])("refuses %s: credentials do not belong in an address", (_label, raw) => {
    expect(reason(raw)).toBe("credentials");
  });

  it.each([
    ["localhost", "https://localhost/hook"],
    ["a name under localhost", "https://api.localhost/hook"],
    ["a .local name", "https://printer.local/hook"],
    ["an .internal name", "https://db.internal/hook"],
    ["loopback", "https://127.0.0.1/hook"],
    ["loopback in decimal", "https://2130706433/hook"],
    ["loopback in hexadecimal", "https://0x7f000001/hook"],
    ["loopback in octal", "https://0177.0.0.1/hook"],
    ["loopback short form", "https://127.1/hook"],
    ["the metadata server", "https://169.254.169.254/latest/meta-data"],
    ["a private address", "https://10.1.2.3/hook"],
    ["a private address", "https://192.168.0.10/hook"],
    ["IPv6 loopback", "https://[::1]/hook"],
    ["IPv4-mapped loopback", "https://[::ffff:127.0.0.1]/hook"],
    ["IPv6 unique local", "https://[fd00::1]/hook"],
    ["a trailing dot on localhost", "https://localhost./hook"],
  ])("refuses %s: a place only the server itself can reach", (_label, raw) => {
    expect(reason(raw)).toBe("blocked_host");
  });

  it.each([
    ["port 22", "https://example.com:22/hook"],
    ["port 25", "https://example.com:25/hook"],
    ["port 80", "https://example.com:80/hook"],
    ["port 1023", "https://example.com:1023/hook"],
  ])("refuses %s: not a port that a web server listens on", (_label, raw) => {
    expect(reason(raw)).toBe("bad_port");
  });

  it("accepts 443 and any port from 1024", () => {
    expect(reason("https://example.com:443/")).toBe("ok");
    expect(reason("https://example.com:1024/")).toBe("ok");
    expect(reason("https://example.com:65535/")).toBe("ok");
  });

  it("refuses an address that is short as typed and long as it will be requested", () => {
    // Each of these becomes six percent-encoded characters: 1,018 typed, over 6,000 requested.
    const typed = `https://example.com/${"\u00e9".repeat(1000)}`;

    expect(typed.length).toBeLessThan(MAX_URL_LENGTH);
    expect(reason(typed)).toBe("too_long");
    expect(reason(`https://example.com/${"\u00e9".repeat(100)}`)).toBe("ok");
  });

  it("refuses an address longer than the limit", () => {
    const long = `https://example.com/${"a".repeat(MAX_URL_LENGTH)}`;

    expect(reason(long)).toBe("too_long");
    expect(reason(long.slice(0, MAX_URL_LENGTH))).toBe("ok");
  });

  it.each([
    ["a line break", "https://example.com/a\nb"],
    ["a tab", "https://example.com/a\tb"],
    ["a NUL", "https://example.com/a\u0000b"],
    ["a zero-width space", "https://example.com/a\u200Bb"],
  ])("refuses %s in the address as written", (_label, raw) => {
    expect(reason(raw)).toBe("not_a_url");
  });

  describe("on a machine that is only for development", () => {
    const local = { allowInsecureLocal: true };

    it("lets plain http to the machine itself through, for the local simulator", () => {
      expect(reason("http://localhost:9000/hook", local)).toBe("ok");
      expect(reason("http://127.0.0.1:9000/hook", local)).toBe("ok");
      expect(reason("https://localhost:9000/hook", local)).toBe("ok");
    });

    it("still refuses every other private address, and plain http anywhere else", () => {
      expect(reason("http://10.0.0.1/hook", local)).toBe("blocked_host");
      expect(reason("http://169.254.169.254/", local)).toBe("blocked_host");
      expect(reason("http://example.com/hook", local)).toBe("not_https");
    });

    it("still refuses credentials", () => {
      expect(reason("http://user:pass@localhost:9000/", local)).toBe("credentials");
    });
  });
});
