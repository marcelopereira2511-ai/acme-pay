# 0019. The dashboard opens only after the authenticator app is set up

- Status: accepted
- Date: 2026-12-02

## Context

Sign-in is password-only on purpose: a second factor on every login would make the dashboard tiresome, and [ADR 0006](0006-step-up-from-second-factor-time.md) asks for one only before an action that moves money or changes who may do what ([ADR 0015](0015-step-up-and-refunds-in-the-dashboard.md) builds the screen).

That leaves a gap the threat model records as F5. Every new account has no second factor until its first step-up. In that state a session with only a password can add an authenticator app to the account, so someone who steals a password before its owner has enrolled can enrol their own app and then pass every step-up, including erasing the account. Roles that rarely do a sensitive action (analyst, support) may stay in that state for a long time.

## Decision

**An account whose authenticator app is not set up cannot open the dashboard.** The gate is `requireActive`, which every dashboard page and the shell already pass through, after the checks for a merchant and for accepted terms. It asks Supabase for the account's factors (`lib/second-factor.ts`, once per request) and sends the account to `/set-up-authenticator` unless a confirmed authenticator app exists. That screen is the existing enrolment form, with no way past it except signing out, and it returns to the payments list once the first code is confirmed.

When Supabase cannot say, the account is treated as not ready, not as ready: the screen then shows that two-factor authentication is unavailable.

The account page (`/account`, for export and erasure) and the code screen (`/step-up`) are not behind the gate, because the first must open for an account in any state, as ADR 0017 requires, and the second is where an account without an app adds one. The API still asks for a recent second factor before it exports or erases anything. A thief with only the password who reaches either page before the owner has ever opened the dashboard can therefore still add their own app: the gate protects accounts whose owner comes first.

## Alternative rejected

Requiring the second factor at every sign-in (`aal2` for the whole session), which would remove the gap entirely, because no password-only session would exist. It lost for the reason ADR 0006 gave: it makes every visit pay for a protection that only a few actions need, and it does not fit a merchant's own server calling the API with a token.

Enforcing the factor in the API (refusing every route for a token whose account has no confirmed factor) was also considered and not done here. It would be the stronger control, but the API reads the token and has no list of the account's factors, and Supabase is the source for that. It remains possible if the gap needs closing for direct API clients.

## Consequences

An account enrols its own app on its first visit, before anyone who only has its password could do it through the dashboard. That closes the gap for the accounts that sign in through the dashboard, and the roles that never did a sensitive action are no longer left without a second factor.

It does not close the gap for someone who has the password before the owner's first visit and enrols through Supabase directly, nor for a password-only token used on the API without ever opening the dashboard (it reaches the non-sensitive routes). Whether Supabase refuses to enrol a second factor from a password-only session on an account that already has one is not known: it has to be tried against the live project, and the answer recorded in the threat model (S4). Supabase's enrolment emails are the other half of the mitigation and are a project setting, not code.

The gate costs one request to Supabase per dashboard page view, remembered for the request.
