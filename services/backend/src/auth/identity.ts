import { createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from "jose";
import { z } from "zod";
import { unauthenticated } from "../shared/errors.ts";

// Asymmetric algorithms only. Accepting HS256 would let anyone who knows the
// public key forge a token (algorithm confusion).
const ALLOWED_ALGORITHMS = ["ES256", "RS256"];
const CLOCK_TOLERANCE_SECONDS = 5;
const MILLISECONDS_PER_SECOND = 1000;
const SECOND_FACTOR_METHOD = "totp";
const PASSWORD_METHOD = "password";

export type AssuranceLevel = "aal1" | "aal2";

/** What the API trusts about the caller. Roles are not here: they come from the database. */
export interface Identity {
  readonly userId: string;
  readonly assuranceLevel: AssuranceLevel;
  /** When the second factor was last verified in this session, if it ever was. */
  readonly secondFactorVerifiedAt: Date | undefined;
  /**
   * When the password was last verified in this session, if it ever was. A session that began
   * with an e-mailed link has none: the link proves the mailbox, not the password.
   */
  readonly passwordVerifiedAt: Date | undefined;
}

export type TokenVerifier = (token: string) => Promise<Identity>;

export interface TokenVerifierOptions {
  readonly issuer: string;
  readonly audience: string;
  readonly keys: JWTVerifyGetKey;
}

// Claims as issued by Supabase Auth for a signed-in user.
// https://supabase.com/docs/guides/auth/jwt-fields
const claimsSchema = z.object({
  sub: z.uuid(),
  role: z.literal("authenticated"),
  aal: z.enum(["aal1", "aal2"]),
  is_anonymous: z.literal(false).optional(),
  amr: z.array(z.object({ method: z.string(), timestamp: z.number() })).default([]),
});

function latestVerification(
  amr: z.infer<typeof claimsSchema>["amr"],
  method: string,
): Date | undefined {
  const timestamps = amr.filter((entry) => entry.method === method).map((entry) => entry.timestamp);
  if (timestamps.length === 0) {
    return undefined;
  }
  return new Date(Math.max(...timestamps) * MILLISECONDS_PER_SECOND);
}

export function createTokenVerifier(options: TokenVerifierOptions): TokenVerifier {
  return async (token) => {
    try {
      const { payload } = await jwtVerify(token, options.keys, {
        issuer: options.issuer,
        audience: options.audience,
        algorithms: ALLOWED_ALGORITHMS,
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
        requiredClaims: ["exp", "sub"],
      });
      const claims = claimsSchema.parse(payload);
      return {
        userId: claims.sub,
        assuranceLevel: claims.aal,
        secondFactorVerifiedAt: latestVerification(claims.amr, SECOND_FACTOR_METHOD),
        passwordVerifiedAt: latestVerification(claims.amr, PASSWORD_METHOD),
      };
    } catch {
      // The cause is deliberately dropped: the token may hold an email
      // address, and the caller learns nothing from the reason.
      throw unauthenticated();
    }
  };
}

export function remoteKeys(jwksUrl: string): JWTVerifyGetKey {
  return createRemoteJWKSet(new URL(jwksUrl));
}
