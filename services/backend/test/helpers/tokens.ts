import { randomUUID } from "node:crypto";
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import {
  type AssuranceLevel,
  createTokenVerifier,
  type TokenVerifier,
  type TokenVerifierOptions,
} from "../../src/auth/identity.ts";

export const TEST_ISSUER = "https://test-project.supabase.co/auth/v1";
export const TEST_AUDIENCE = "authenticated";
const KEY_ID = "test-key";

const { publicKey, privateKey } = await generateKeyPair("ES256");
const publicJwk = { ...(await exportJWK(publicKey)), kid: KEY_ID, alg: "ES256" };

const testKeys = createLocalJWKSet({ keys: [publicJwk] });

/** A verifier that trusts only the key pair generated for this test run, with the options given. */
export function verifierWith(
  extra: Pick<TokenVerifierOptions, "maxSessionAgeSeconds" | "now"> = {},
): TokenVerifier {
  return createTokenVerifier({
    issuer: TEST_ISSUER,
    audience: TEST_AUDIENCE,
    keys: testKeys,
    ...extra,
  });
}

/** The verifier most tests use: no limit on how long a session may last. */
export const testVerifier: TokenVerifier = verifierWith();

export interface TokenOptions {
  userId?: string;
  aal?: AssuranceLevel;
  /** When the second factor was verified. Omit for a session without one. */
  totpAt?: Date;
  /** When the password was verified: omit for now, `null` for a session that never used one (a link). */
  passwordAt?: Date | null;
  issuer?: string;
  audience?: string;
  expiresAt?: Date;
  claims?: JWTPayload;
}

const MS_PER_SECOND = 1000;
const FIVE_MINUTES_MS = 300_000;

function toSeconds(date: Date): number {
  return Math.floor(date.getTime() / MS_PER_SECOND);
}

/** Issues a token shaped like the ones Supabase Auth issues for a signed-in user. */
export async function issueToken(options: TokenOptions = {}): Promise<string> {
  const now = new Date();
  const amr: { method: string; timestamp: number }[] = [];
  if (options.passwordAt !== null) {
    amr.push({ method: "password", timestamp: toSeconds(options.passwordAt ?? now) });
  }
  if (options.totpAt !== undefined) {
    amr.push({ method: "totp", timestamp: toSeconds(options.totpAt) });
  }
  return new SignJWT({
    role: "authenticated",
    aal: options.aal ?? "aal1",
    amr,
    is_anonymous: false,
    email: "person@example.com",
    session_id: randomUUID(),
    ...options.claims,
  })
    .setProtectedHeader({ alg: "ES256", kid: KEY_ID })
    .setSubject(options.userId ?? randomUUID())
    .setIssuer(options.issuer ?? TEST_ISSUER)
    .setAudience(options.audience ?? TEST_AUDIENCE)
    .setIssuedAt(now)
    .setExpirationTime(options.expiresAt ?? new Date(now.getTime() + FIVE_MINUTES_MS))
    .sign(privateKey);
}

export function bearer(token: string): { authorization: string } {
  return { authorization: `Bearer ${token}` };
}
