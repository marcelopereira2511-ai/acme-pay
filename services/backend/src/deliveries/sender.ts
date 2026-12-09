import type { LookupOptions } from "node:dns";
import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { isPublicAddress } from "./address-guard.ts";
import { checkEndpointUrl, type UrlProblem } from "./endpoint-url.ts";

/** Why a delivery did not go through: a fixed vocabulary, never what the other side said. */
export type SendFailure =
  | "bad_url"
  | "bad_request"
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
  /** How long the whole delivery may take, from the first lookup to the status line. */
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

function isLoopbackAddress(address: string): boolean {
  const family = isIP(address);
  return (family === 6 && address === "::1") || (family === 4 && address.startsWith("127."));
}

/**
 * Whether a connection may go to an address. Plain http is only for the machine itself, even on a
 * development machine: it is never sent to a public name over the clear.
 */
function isAllowedAddress(address: string, options: SenderOptions, secure: boolean): boolean {
  if (secure && isPublicAddress(address)) {
    return true;
  }
  return options.allowInsecureLocal && isLoopbackAddress(address);
}

class Blocked extends Error {
  override readonly name = "Blocked";
}

/**
 * The lookup the connection itself uses. The address a request goes to is the one checked here, in
 * the same step: a name that answers with a public address now and a private one a moment later
 * (DNS rebinding) cannot be checked once and connected to twice. Every address of the name must be
 * allowed, so a name that has one private address among the public ones is refused whole, and a
 * name that answers with nothing is refused.
 */
export function guardedLookup(options: SenderOptions, secure = true): LookupFunction {
  const resolve = options.resolve ?? systemResolver;
  return (hostname: string, lookupOptions: LookupOptions, callback) => {
    resolve(hostname).then(
      (addresses) => {
        if (
          addresses.length === 0 ||
          addresses.some((a) => !isAllowedAddress(a.address, options, secure))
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

const FAILURE_OF_PROBLEM: Readonly<Record<UrlProblem, SendFailure>> = {
  not_a_url: "bad_url",
  too_long: "bad_url",
  credentials: "bad_url",
  bad_port: "bad_url",
  not_https: "not_https",
  blocked_host: "blocked_address",
};

function failureOf(error: unknown): SendFailure {
  return error instanceof Blocked ? "blocked_address" : "connection";
}

/**
 * The one place the application makes a request to an address a merchant chose. It posts a body
 * and reads the status, and does nothing else: no redirect is followed, nothing the other side says
 * is kept, no connection is reused, and no address that is not on the public internet is reached,
 * whether written in the address or reached through a name. The address is checked as it is
 * registered (`checkEndpointUrl`), again here, and the name's addresses at the connection.
 */
export function sendWebhook(
  request: DeliveryRequest,
  options: SenderOptions,
): Promise<SendOutcome> {
  if (!(options.timeoutMs > 0) || !Number.isFinite(options.timeoutMs)) {
    throw new RangeError("the delivery's timeout must be a positive number of milliseconds");
  }
  const checked = checkEndpointUrl(request.url, { allowInsecureLocal: options.allowInsecureLocal });
  if (!checked.ok) {
    return Promise.resolve({ ok: false, reason: FAILURE_OF_PROBLEM[checked.reason] });
  }
  const { url } = checked;
  const transport = url.protocol === "https:" ? https : http;

  return new Promise<SendOutcome>((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    let req: http.ClientRequest | undefined;
    let settled = false;
    const settle = (outcome: SendOutcome) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      // Closing the connection is what drops the answer's body: it is never read.
      req?.destroy();
      resolve(outcome);
    };

    timer = setTimeout(() => settle({ ok: false, reason: "timeout" }), options.timeoutMs);
    try {
      // Node throws at once for a header value it cannot send (a line break, a character outside
      // Latin-1): that is a request that cannot be made, not a promise that rejects.
      req = transport.request(
        url,
        {
          method: "POST",
          agent: false,
          lookup: guardedLookup(options, url.protocol === "https:"),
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
          if (status >= HTTP_OK_FIRST && status <= HTTP_OK_LAST) {
            settle({ ok: true, status });
          } else if (status >= HTTP_REDIRECT_FIRST && status <= HTTP_REDIRECT_LAST) {
            settle({ ok: false, reason: "redirect", status });
          } else {
            settle({ ok: false, reason: "http_status", status });
          }
        },
      );
      req.on("error", (error) => settle({ ok: false, reason: failureOf(error) }));
      req.end(request.body);
    } catch {
      settle({ ok: false, reason: "bad_request" });
    }
  });
}
