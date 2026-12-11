# 0047. The longest a session may last

- Status: accepted and built (A1 of the final audit, `docs/security-audit-2026-12-10.md`); the one assumption it rests on was seen against a real token on 2026-12-11 (below)
- Date: 2026-12-10

## Context

The audit found that the application sets no maximum age for a session and none for inactivity. The dashboard keeps the Supabase session in
httpOnly cookies and the browser's server refreshes it (`proxy.ts`), so a session that is used now and then can last as long as the
refresh token is valid. Whether the Supabase project limits that (a time box, an inactivity timeout) was never read, and on the free plan
it may not be possible to set one at all. A stolen session, or one left open on a shared machine, is therefore good for as long as
somebody keeps it alive, and the second-factor window (ADR 0015) only protects the sensitive actions, not the reads.

## Decision

**The API refuses a session older than a limit, counted from when it began.** The token carries `amr`, a list of methods with the time
each was verified. The session began at the **earliest** time in that list, whatever the method: a session begun by an e-mailed link has
no `password` entry (ADR 0029, 0035), so the password's time is the wrong anchor. A refresh issues a new token but, as far as Supabase's
documentation says, the `amr` entries keep their original times (seen with a real token on 2026-12-11: see "What was verified").

`createTokenVerifier` takes `maxSessionAgeSeconds` and a clock. After the signature, issuer, audience and expiry have all been checked,
a token whose session is older than the limit, or whose `amr` is empty, is refused with **401 `session_expired`**. The check is decided
after the token is proven genuine and outside the `catch` that turns every failure into the generic `unauthenticated`: a forged token
learns nothing about sessions, and the specific answer is not flattened. The same clock is handed to the signature check, so the two
cannot disagree about "now".

**The limit is configuration:** `SESSION_MAX_AGE_SECONDS`, 900 to 2,592,000 (15 minutes to 30 days), **required when `RUNTIME=cloud`**
(the same pattern as the webhook signing key) and optional on a laptop. Compose sets 43,200 (12 hours) and Terraform's
`session_max_age_seconds` defaults to the same. Unset means no limit, which is how the load tests (their tokens are minted, with no
history) and the integration fixtures run.

**The dashboard sends the person to the form, and says why.** `session_expired` is a `SessionExpiredError`, a kind of
`UnauthorizedError`: every page that already redirects to `/login` keeps working. The login page asks the API who the visitor is, as it
did, and on this error shows the form with a status line ("Your session ended after a long time. Sign in again."). It does **not**
redirect, so there is no loop: the old cookie is still there, the form replaces it on sign-in.

## Rejected alternatives

- **Relying on Supabase's own time box and inactivity timeout.** They are the right place and the owner should set them (the audit's A2
  lists the settings to read), but they were never read, may be a paid feature, and a control the project cannot see or test is not one
  the README can claim. The two are complementary: this one holds even if the project's are off.
- **Counting from the password's time.** Wrong for a session begun by a link, which has none; the e-mailed-link sessions of ADR 0029 and
  0035 would have been refused or never expire depending on the default chosen.
- **An idle timeout in the dashboard (a cookie touched on each request).** It needs state that survives across the dashboard's
  instances, and it moves the control to the part of the system an attacker with a stolen token does not pass through: the thief calls the
  API directly. The API sees every request, with or without the dashboard.
- **A revocation list for tokens in Redis.** It would also end a stolen session before its time, but it needs a place to write on every
  sign-out and a read on every request, and the tokens stay valid at the identity provider. A maximum age needs neither.
- **Failing a token with no `amr` open when a limit is set.** A token that cannot say when it began cannot be shown to be young. Supabase
  puts `amr` in every token it issues, so refusing costs nothing real and the alternative would let the control be bypassed by an issuer
  that omits it.

## Consequences

**Everyone signs in again at least once per limit,** whatever they do: the 12-hour default means a working day and a sleep. Someone in
the middle of a task is sent to the form at the next request. A page that was rendered keeps its data; the next navigation or action is
the one refused, and the server actions that call the API treat the error like any other `UnauthorizedError` (they send to sign-in).

**A dialog that was open loses what it held.** A refund or payout dialog open when the session ends gets the redirect to sign-in on
submit, as it does for any `UnauthorizedError`: what was typed and the dialog's idempotency key are gone, and the step-up screens return
to the form without a `next` path. A person erasing their account whose session ends goes to sign-in and comes back to `/account`. No
special handling was added.

**A start the clock cannot place is refused.** An `amr` time that is not a valid date, or that is more than the clock tolerance (5
seconds) in the future, counts as too old: the control fails closed. Only the issuer can mint such a token, since the signature is
checked first. An erased account whose old token has also outlived the limit gets `session_expired` and not `account_erased`, so the
login page shows the "session ended" notice and not the redirect to `/account`; it lands there after signing in again.

**A thief is bounded, not stopped.** A stolen session still works until the limit; the limit shortens it from "as long as it is
refreshed" to the limit. It does not revoke on sign-out (threat model A2) and it does not help against a thief who also has the password.

**One deployment order matters.** The API in the cloud refuses to start without the variable, as it does without the webhook signing key
(ADR 0041), so `docs/deploy-runbook.md` wires it in the same targeted apply, before the `deploy` workflow.

**The check is by the clock of the API instance.** An instance with a clock minutes off changes the age by that much; the second-factor
window has the same property (ADR 0015).

## What was verified, and what was not

- **Verified on 2026-12-11, on the local stack with a real Supabase sign-in:** the earliest `amr` time is the original sign-in and does not
  move when the token is refreshed. A temporary log (ages in seconds, no token; removed afterwards, never committed) showed, for a session
  signed in at 11:34:55 UTC and a limit of 900 seconds: at 11:13 an earlier session aged 959 seconds was refused and the browser showed the
  sign-in form with the notice, without a loop; at 12:37, after the token expired and the dashboard renewed it (the new token was 1 second
  old), the `password` time in `amr` was still the sign-in's, 3761 seconds old. One account, one browser, one refresh: it is what the
  provider did that day, not a guarantee of how it behaves for every flow.
- That `amr` is present in the tokens Supabase issues on every path (password, link, recovery, after the second factor). The code
  refuses a token without it when a limit is set, so a path without it would be refused rather than let through.
- The notice and the redirect in a real browser (component tests only; the accessibility job covers the login page's markup).
