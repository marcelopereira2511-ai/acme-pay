import { z } from "zod";

/**
 * How long an authenticator code counts as recent. The same as the API's
 * default for the actions it protects (`STEP_UP_MAX_AGE_SECONDS`, 300), so a
 * person who just entered a code is not asked twice by two layers.
 */
export const SECOND_FACTOR_MAX_AGE_SECONDS = 300;

// A clock a little ahead of ours is not a code from the future. The same five seconds the
// API allows (backend auth/step-up.ts).
const CLOCK_SKEW_SECONDS = 5;
const MS_PER_SECOND = 1000;
// What the identity provider records for a code from an authenticator app.
const SECOND_FACTOR_METHOD = "totp";

const amrSchema = z.array(z.object({ method: z.string(), timestamp: z.number() }));

/**
 * Whether the session's `amr` claim (how the person proved who they are, and when)
 * holds an authenticator code entered within the window. Read from claims the
 * caller has already had verified: this decides what to ask the person, and the
 * identity provider's own checks still apply to what they then do.
 */
export function hasRecentSecondFactor(
  amr: unknown,
  nowMs: number,
  maxAgeSeconds: number = SECOND_FACTOR_MAX_AGE_SECONDS,
): boolean {
  const parsed = amrSchema.safeParse(amr);
  if (!parsed.success) {
    return false;
  }
  const nowSeconds = nowMs / MS_PER_SECOND;
  return parsed.data.some((entry) => {
    const age = nowSeconds - entry.timestamp;
    return (
      entry.method === SECOND_FACTOR_METHOD && age <= maxAgeSeconds && age >= -CLOCK_SKEW_SECONDS
    );
  });
}
