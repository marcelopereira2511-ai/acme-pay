import { createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from "jose";
import { z } from "zod";
import { HttpError, unauthenticated } from "../shared/errors.ts";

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
  /**
   * When the session began: the earliest time of any method in the token. A refresh keeps it, and
   * a session begun by an e-mailed link has it too. Unknown when the token lists no method.
   */
  readonly sessionStartedAt: Date | undefined;
}

export type TokenVerifier = (token: string) => Promise<Identity>;

export interface TokenVerifierOptions {
  readonly issuer: string;
  readonly audience: string;
  readonly keys: JWTVerifyGetKey;
  /**
   * The longest a session may last, counted from when it began (ADR 0047). Unset: no limit, which
   * is how the load tests and the integration fixtures run.
   */
  readonly maxSessionAgeSeconds?: number;
  readonly now?: () => Date;
}

/** Answered for a validly signed token whose session has outlived its limit; the dashboard shows the form. */
export function sessionExpired(): HttpError {
  return new HttpError(401, "session_expired", "The session has ended; sign in again");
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

function earliestVerification(amr: z.infer<typeof claimsSchema>["amr"]): Date | undefined {
  if (amr.length === 0) {
    return undefined;
  }
  return new Date(Math.min(...amr.map((entry) => entry.timestamp)) * MILLISECONDS_PER_SECOND);
}

export function createTokenVerifier(options: TokenVerifierOptions): TokenVerifier {
  const now = options.now ?? (() => new Date());
  return async (token) => {
    // One reading of the clock per token, so the expiry check and the age check agree.
    const verifiedAt = now();
    let identity: Identity;
    try {
      const { payload } = await jwtVerify(token, options.keys, {
        issuer: options.issuer,
        audience: options.audience,
        algorithms: ALLOWED_ALGORITHMS,
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
        currentDate: verifiedAt,
        requiredClaims: ["exp", "sub"],
      });
      const claims = claimsSchema.parse(payload);
      identity = {
        userId: claims.sub,
        assuranceLevel: claims.aal,
        secondFactorVerifiedAt: latestVerification(claims.amr, SECOND_FACTOR_METHOD),
        passwordVerifiedAt: latestVerification(claims.amr, PASSWORD_METHOD),
        sessionStartedAt: earliestVerification(claims.amr),
      };
    } catch {
      // The cause is deliberately dropped: the token may hold an email
      // address, and the caller learns nothing from the reason.
      throw unauthenticated();
    }
    // Decided after the signature is proven, and outside the catch above, so that a forged token
    // learns nothing and this answer is not turned into the generic one.
    if (
      options.maxSessionAgeSeconds !== undefined &&
      sessionIsTooOld(identity, options.maxSessionAgeSeconds, verifiedAt)
    ) {
      throw sessionExpired();
    }
    return identity;
  };
}

/**
 * Fails closed: a start the clock cannot place (an invalid date) or one in the future beyond the
 * clock's tolerance is refused, not read as a young session.
 */
function sessionIsTooOld(identity: Identity, maxSeconds: number, at: Date): boolean {
  if (identity.sessionStartedAt === undefined) {
    return true;
  }
  const ageSeconds = (at.getTime() - identity.sessionStartedAt.getTime()) / MILLISECONDS_PER_SECOND;
  return !(ageSeconds >= -CLOCK_TOLERANCE_SECONDS && ageSeconds <= maxSeconds);
}

export function remoteKeys(jwksUrl: string): JWTVerifyGetKey {
  return createRemoteJWKSet(new URL(jwksUrl));
}
