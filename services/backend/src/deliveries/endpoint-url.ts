import { isIP } from "node:net";
import { hasControlCharacter } from "../shared/text.ts";
import { isPublicAddress } from "./address-guard.ts";

/** The longest address taken, as written. */
export const MAX_URL_LENGTH = 2048;

const FIRST_UNPRIVILEGED_PORT = 1024;
const HTTPS_PORT = 443;

/** Why an address was refused: a fixed vocabulary the dashboard has words for. */
export type UrlProblem =
  | "not_a_url"
  | "not_https"
  | "credentials"
  | "too_long"
  | "blocked_host"
  | "bad_port";

export type UrlCheck =
  | { readonly ok: true; readonly url: URL }
  | { readonly ok: false; readonly reason: UrlProblem };

export interface UrlOptions {
  /**
   * A machine that is only for development: plain http, and https, to the machine itself, so the
   * local stack can deliver to a receiver beside it. Every other private address stays refused.
   */
  readonly allowInsecureLocal: boolean;
}

// Names that mean "this machine or its own network". The names that matter are resolved when a
// delivery is made and every address is checked then (sender.ts); these are refused early because
// they can never be right.
const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".localdomain", ".home.arpa"];

function hostnameOf(url: URL): string {
  const bare = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
  return bare.toLowerCase().replace(/\.$/, "");
}

function isLoopbackHost(host: string): boolean {
  return host === "localhost" || (isIP(host) === 4 && host.startsWith("127.")) || host === "::1";
}

function isBlockedHost(host: string): boolean {
  if (host === "" || host === "localhost") {
    return true;
  }
  if (LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return true;
  }
  return isIP(host) !== 0 && !isPublicAddress(host);
}

function portIsAllowed(url: URL): boolean {
  if (url.port === "") {
    return true;
  }
  const port = Number(url.port);
  return port === HTTPS_PORT || port >= FIRST_UNPRIVILEGED_PORT;
}

function parse(raw: string): URL | undefined {
  try {
    return new URL(raw);
  } catch {
    return undefined;
  }
}

/**
 * Whether an address can be a merchant's webhook address, and what it will be requested as. The
 * check is on what the address says; where a name leads is checked again, address by address,
 * when a delivery is made.
 */
export function checkEndpointUrl(
  raw: string,
  options: UrlOptions = { allowInsecureLocal: false },
): UrlCheck {
  if (raw.length > MAX_URL_LENGTH) {
    return { ok: false, reason: "too_long" };
  }
  // The parser drops line breaks and tabs from an address, so they are looked for as written.
  if (hasControlCharacter(raw)) {
    return { ok: false, reason: "not_a_url" };
  }
  const url = parse(raw);
  if (url === undefined) {
    return { ok: false, reason: "not_a_url" };
  }
  // What is stored and requested is the parsed form, which can be several times longer than what
  // was typed (every non-ASCII character becomes up to nine characters): the limit is on that.
  if (url.href.length > MAX_URL_LENGTH) {
    return { ok: false, reason: "too_long" };
  }
  if (url.username !== "" || url.password !== "") {
    return { ok: false, reason: "credentials" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { ok: false, reason: "not_https" };
  }
  const host = hostnameOf(url);
  const local = options.allowInsecureLocal && isLoopbackHost(host);
  if (url.protocol === "http:" && !local) {
    return {
      ok: false,
      reason: options.allowInsecureLocal && isBlockedHost(host) ? "blocked_host" : "not_https",
    };
  }
  if (!local && isBlockedHost(host)) {
    return { ok: false, reason: "blocked_host" };
  }
  if (!portIsAllowed(url)) {
    return { ok: false, reason: "bad_port" };
  }
  return { ok: true, url };
}
