import { createHash, timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from "jose";

const BEARER_PREFIX = "Bearer ";
const GOOGLE_KEYS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
// Google signs identity tokens with RS256; nothing else is accepted, whatever
// keys the set may hold one day.
const GOOGLE_ALGORITHMS = ["RS256"];

/** Says whether a task request's Authorization header may run a task. */
export type TaskAuthenticator = (authorization: string | undefined) => Promise<boolean>;

function bearer(authorization: string | undefined): string | undefined {
  if (authorization === undefined || !authorization.startsWith(BEARER_PREFIX)) {
    return undefined;
  }
  const value = authorization.slice(BEARER_PREFIX.length);
  return value === "" ? undefined : value;
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/**
 * A shared secret, compared in constant time so the answer's timing says
 * nothing about it. Used on the laptop, where the local scheduler sends it.
 */
export function sharedTokenAuth(expected: string): TaskAuthenticator {
  const expectedDigest = digest(expected);
  return async (authorization) => {
    const token = bearer(authorization);
    return token !== undefined && timingSafeEqual(digest(token), expectedDigest);
  };
}

export interface GoogleIdentityOptions {
  /** The audience Cloud Scheduler asks for: the worker's own address. */
  readonly audience: string;
  /** The only service account whose tokens may run a task (the scheduler's). */
  readonly email: string;
  /** Google's signing keys. Tests pass a local set. */
  readonly keys?: JWTVerifyGetKey;
}

/**
 * The identity token Cloud Scheduler signs for its own service account. Cloud
 * Run has already checked that this account may invoke the worker; the worker
 * checks again, and also that the token was made for it and by that account,
 * so a second account granted invoker by mistake still cannot run a task.
 */
export function googleIdentityAuth(options: GoogleIdentityOptions): TaskAuthenticator {
  const keys = options.keys ?? createRemoteJWKSet(new URL(GOOGLE_KEYS_URL));
  return async (authorization) => {
    const token = bearer(authorization);
    if (token === undefined) {
      return false;
    }
    try {
      const { payload } = await jwtVerify(token, keys, {
        issuer: GOOGLE_ISSUERS,
        audience: options.audience,
        algorithms: GOOGLE_ALGORITHMS,
      });
      return payload.email === options.email && payload.email_verified === true;
    } catch {
      // Expired, wrong audience, wrong signer or not a token at all: all a refusal.
      return false;
    }
  };
}
