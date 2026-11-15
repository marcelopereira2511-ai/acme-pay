# 0006. Step-up checks when the second factor was verified, not only the assurance level

- Status: accepted
- Date: 2026-11-15

## Context

Refunds, API keys and role changes must require a second factor that was verified a few minutes ago. Supabase Auth puts an `aal` claim in the token (`aal1` or `aal2`), but a session that reached `aal2` stays there for as long as it is refreshed. A laptop left unlocked for a day would still pass a check on `aal` alone.

## Decision

The API reads the `amr` claim, which lists each authentication method with the time it was used, and takes the most recent `totp` entry. A sensitive action is allowed only when the session is at `aal2` and that time is at most `STEP_UP_MAX_AGE_SECONDS` old (300 by default). Otherwise the API answers `403 step_up_required` and the client asks for the code again.

The token is verified with the issuer's public keys and only asymmetric algorithms are accepted, so a token signed with a shared secret is rejected whatever it claims.

## Alternative rejected

A server-side record of the last second-factor verification per session. It would not depend on the shape of a third party's claim, but it needs a session store the API otherwise does not have, and it duplicates information the issuer already signs.

## Consequences

The check is a pure function of the token and the clock, which makes it cheap to test at the boundaries. It depends on Supabase keeping the documented `amr` shape; the claims are validated against a schema, and a token that does not match is refused, so a change would fail closed.

Verified against Supabase's published claims reference on 2026-11-15. Not yet verified against a token from a real project: no Supabase project exists yet.
