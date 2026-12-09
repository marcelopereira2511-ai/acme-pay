import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { isPublicAddress } from "./address-guard.ts";

/** Why a delivery did not go through: a fixed vocabulary, never what the other side said. */
export type SendFailure =
  | "bad_url"
  | "not_https"
  | "blocked_address"
  | "timeout"
  | "connection"
  | "redirect"
  | "http_status";

export type SendOutcome =
  | { readonly ok: true; readonly status: number }
  | { readonly ok: false; readonly reason: SendFailure; readonly status?: number };

export interface DeliveryRequest {
  readonly url: string;
  readonly body: string;
  /** The signature headers; the content type and length are set here. */
  readonly headers: Readonly<Record<string, string>>;
}

export interface ResolvedAddress {
  readonly address: string;
  readonly family: number;
}

export type Resolver = (hostname: string) => Promise<readonly ResolvedAddress[]>;

export interface SenderOptions {
  readonly timeoutMs: number;
  /** A development machine: plain http, and loopback addresses, are let through. Never in the cloud. */
  readonly allowInsecureLocal: boolean;
  /** How a name becomes addresses; the system's by default. Tests give their own. */
  readonly resolve?: Resolver;
}

const USER_AGENT = "AcmePay-Webhooks/1";
const HTTP_OK_FIRST = 200;
const HTTP_OK_LAST = 299;
const HTTP_REDIRECT_FIRST = 300;
const HTTP_REDIRECT_LAST = 399;

const systemResolver: Resolver = async (hostname) =>
  dnsLookup(hostname, { all: true, verbatim: true });

function isAllowedAddress(address: string, options: SenderOptions): boolean {
  if (isPublicAddress(address)) {
    return true;
  }
  return options.allowInsecureLocal && (address === "::1" || address.startsWith("127."));
}

class Blocked extends Error {
  override readonly name = "Blocked";
}

type LookupCallback = (
  error: Error | null,
  addressOrAddresses: string | ResolvedAddress[],
  family?: number,
) => void;

/**
 * The lookup the connection itself uses. The address a request goes to is the one checked here, in
 * the same step: a name that answers with a public address now and a private one a moment later
 * (DNS rebinding) cannot be checked once and connected to twice. Every address of the name must be
 * allowed, so a name that has one private address among the public ones is refused whole.
 */
function guardedLookup(options: SenderOptions) {
  const resolve = options.resolve ?? systemResolver;
  return (hostname: string, lookupOptions: { all?: boolean }, callback: LookupCallback): void => {
    resolve(hostname).then(
      (addresses) => {
        if (
          addresses.length === 0 ||
          addresses.some((a) => !isAllowedAddress(a.address, options))
        ) {
          callback(new Blocked("address not allowed"), "", 4);
          return;
        }
        if (lookupOptions.all === true) {
          callback(
            null,
            addresses.map((a) => ({ address: a.address, family: a.family })),
          );
          return;
        }
        const [first] = addresses;
        callback(null, first?.address ?? "", first?.family ?? 4);
      },
      (error: unknown) =>
        callback(error instanceof Error ? error : new Error("lookup failed"), "", 4),
    );
  };
}

function parse(raw: string): URL | undefined {
  try {
    return new URL(raw);
  } catch {
    return undefined;
  }
}

function literalHost(url: URL): string | undefined {
  const bare = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
  return isIP(bare) === 0 ? undefined : bare;
}

function failureOf(error: unknown): SendFailure {
  return error instanceof Blocked ? "blocked_address" : "connection";
}

/** The problem with where a request would go, before any is made. */
function refusal(url: URL | undefined, options: SenderOptions): SendFailure | undefined {
  if (url === undefined) {
    return "bad_url";
  }
  const secure = url.protocol === "https:";
  if (!secure && !(url.protocol === "http:" && options.allowInsecureLocal)) {
    return "not_https";
  }
  const literal = literalHost(url);
  if (literal !== undefined && !isAllowedAddress(literal, options)) {
    return "blocked_address";
  }
  return undefined;
}

/**
 * The one place the application makes a request to an address a merchant chose. It posts a body
 * and reads the status, and does nothing else: no redirect is followed, nothing the other side says
 * is kept, no connection is reused, and no address that is not on the public internet is reached,
 * whether written in the address or reached through a name.
 */
export function sendWebhook(
  request: DeliveryRequest,
  options: SenderOptions,
): Promise<SendOutcome> {
  const url = parse(request.url);
  const refused = refusal(url, options);
  if (refused !== undefined || url === undefined) {
    return Promise.resolve({ ok: false, reason: refused ?? "bad_url" });
  }
  const transport = url.protocol === "https:" ? https : http;

  return new Promise<SendOutcome>((resolve) => {
    let settled = false;
    const settle = (outcome: SendOutcome) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        req.destroy();
        resolve(outcome);
      }
    };
    const req = transport.request(
      url,
      {
        method: "POST",
        agent: false,
        lookup: guardedLookup(options) as never,
        headers: {
          ...request.headers,
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(request.body)),
          "user-agent": USER_AGENT,
          connection: "close",
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        // Only the status is wanted: settling closes the connection, so the body is never read.
        if (status >= HTTP_OK_FIRST && status <= HTTP_OK_LAST) {
          settle({ ok: true, status });
        } else if (status >= HTTP_REDIRECT_FIRST && status <= HTTP_REDIRECT_LAST) {
          settle({ ok: false, reason: "redirect", status });
        } else {
          settle({ ok: false, reason: "http_status", status });
        }
      },
    );
    const timer = setTimeout(() => settle({ ok: false, reason: "timeout" }), options.timeoutMs);
    req.on("error", (error) => settle({ ok: false, reason: failureOf(error) }));
    req.end(request.body);
  });
}
