import { forbidden } from "../shared/errors.ts";
import type { Identity } from "./identity.ts";

const MILLISECONDS_PER_SECOND = 1000;
// A verification stamped slightly ahead of this server's clock is still valid.
const FUTURE_TOLERANCE_MS = 5000;

/**
 * Sensitive actions need more than a signed-in session: the second factor
 * must have been verified a few minutes ago at most. Being at AAL2 is not
 * enough, because a session stays at AAL2 for as long as it is refreshed.
 */
export function hasRecentSecondFactor(
  identity: Identity,
  now: Date,
  maxAgeSeconds: number,
): boolean {
  if (identity.assuranceLevel !== "aal2" || identity.secondFactorVerifiedAt === undefined) {
    return false;
  }
  const ageMs = now.getTime() - identity.secondFactorVerifiedAt.getTime();
  return ageMs >= -FUTURE_TOLERANCE_MS && ageMs <= maxAgeSeconds * MILLISECONDS_PER_SECOND;
}

export function assertRecentSecondFactor(
  identity: Identity,
  now: Date,
  maxAgeSeconds: number,
): void {
  if (!hasRecentSecondFactor(identity, now, maxAgeSeconds)) {
    throw forbidden("step_up_required", "Recent two-factor verification required");
  }
}

/**
 * Whether the password was verified a few minutes ago at most, at any assurance level. Losing the
 * authenticator is the one case where a person cannot show the second factor, so what stands in
 * for it (a recovery code, ADR 0036) is asked together with a password verified a few minutes ago, and not
 * with a session that has been open for hours. The identity provider stamps every password
 * sign-in into the token, and a refresh keeps the stamp, so an old session does not pass.
 */
export function hasRecentPassword(identity: Identity, now: Date, maxAgeSeconds: number): boolean {
  if (identity.passwordVerifiedAt === undefined) {
    return false;
  }
  const ageMs = now.getTime() - identity.passwordVerifiedAt.getTime();
  return ageMs >= -FUTURE_TOLERANCE_MS && ageMs <= maxAgeSeconds * MILLISECONDS_PER_SECOND;
}

export function assertRecentPassword(identity: Identity, now: Date, maxAgeSeconds: number): void {
  if (!hasRecentPassword(identity, now, maxAgeSeconds)) {
    throw forbidden("password_required", "Recent password verification required");
  }
}
