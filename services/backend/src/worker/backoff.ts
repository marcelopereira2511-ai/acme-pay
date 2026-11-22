const MAX_BACKOFF_SECONDS = 3600;
const MAX_DOUBLINGS = 20;

/**
 * Seconds to wait before the next attempt: the base, doubled for every
 * attempt already made, capped at an hour. Attempt 1 waits the base.
 */
export function backoffSeconds(baseSeconds: number, attempts: number): number {
  const doublings = Math.min(Math.max(attempts - 1, 0), MAX_DOUBLINGS);
  return Math.min(baseSeconds * 2 ** doublings, MAX_BACKOFF_SECONDS);
}
