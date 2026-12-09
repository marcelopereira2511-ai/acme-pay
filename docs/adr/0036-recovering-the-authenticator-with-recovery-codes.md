# 0036. Recovering the authenticator app with recovery codes

- Status: accepted
- Date: 2026-12-09

## Context

[ADR 0019](0019-the-dashboard-opens-only-after-the-authenticator-is-set-up.md) makes every account set an authenticator app up before the dashboard opens, and [ADR 0006](0006-step-up-from-second-factor-time.md) asks for a code before anything that moves money or changes who may do what. That leaves a person who loses the phone locked out of every sensitive action, and, because the identity provider refuses to enrol a second factor from a password-only session on an account that already has one (threat model S4), unable to set a new app up. Today the only way out is the owner of the deployment removing the factor by hand in the provider's panel.

The way back has to prove more than the password, or the second factor protects nothing: whoever has the password could remove it. And it has to be something the person can hold when the phone is gone.

## Decision

**Recovery codes, made while the person still has the app, spent together with a password verified in the last five minutes.**

- **Making them.** `POST /v1/me/recovery-codes` needs a recent second factor, makes ten codes of 80 bits each (four groups of four letters and digits, with none that can be mistaken for another), keeps only a SHA-256 hash of each tied to the person's id, and gives the codes back once. A new set replaces the old one. The dashboard sends a person to the codes screen straight after they confirm their first authenticator code, and the account page says how many are left.
- **Spending one.** `POST /v1/me/authenticator-recovery` takes a code and nothing else (the person is the token's). It needs a password verified in the last five minutes, read from the `amr` claim the provider stamps into the token (`passwordVerifiedAt`, `assertRecentPassword`); a session that began with an e-mailed link has none, so a mailbox alone cannot do it. The API cannot tell a password typed a moment ago from the sign-in that began the session, so it enforces "a password stamped within five minutes" and no more; the dashboard makes it a password typed now by confirming it with the provider (`signInWithPassword`) in the same server action, before the code is sent, so a wrong password spends nothing, and sends the access token that sign-in returned (not one read back from cookies). The API then claims the code with one `UPDATE … WHERE used_at IS NULL`, asks the provider (admin API, the key the API already holds for erasure and invitations) to remove every factor of that account and then lists them again to see that none is left, deletes the person's whole set of codes, and writes an audit entry in each merchant the person belongs to. All of it is one transaction, and it takes the same per-person lock as making a set, first, so two spends or a spend and a new set queue instead of deadlocking: if the provider fails, the claim is rolled back and the code is still good. The provider is therefore called with a pool connection, the row and the shared account lock held, for at most its timeout.
- **Afterwards** the account has no factor, so the dashboard's gate (ADR 0019) sends the person to set a new app up, and then to a new set of codes.
- **Off where the admin key is off.** Without `AUTH_ADMIN_KEY` the route answers 503 `recovery_unavailable` and the screen says so, which is the cloud's state by the owner's decision of 2026-12-07.
- **The database holds its own copy of the rules** (migration 0014, forced row-level security, every policy about the person alone): a person reads, makes, spends and removes only their own codes; a spent code can never be changed by an UPDATE again (the API's role can still delete a spent row and write the same hash again: "one use" is the route's rule and the policy's, not an append-only record); only the hash and the owner are writable. The erasure deletes them, and the export lists them by date, never the codes or hashes.

## Alternatives rejected

- **An e-mailed link as the proof.** The recovery e-mail already signs a person in at the password's level (ADR 0029). If it also removed the second factor, the mailbox would be worth password and authenticator together and the second factor would protect nothing against a stolen mailbox. A link's session has no `password` stamp, so the API refuses it here.
- **An owner or admin resetting a member's authenticator.** A real feature for teams, and possible later, but it needs another person, leaves a sole owner with no way back, and is one more powerful action to guard. Not built.
- **Salted, slow hashes (scrypt, argon2) for the codes.** With 80 bits of randomness a hash with no secret and no work factor cannot be searched, so the cost would buy nothing, and a salted hash would stop the single-row lookup the claim relies on.
- **A code that signs the person in at the second level.** Only the identity provider can say a session is at `aal2`; this service never mints that. Removing the factor and enrolling again keeps the provider the only source of the claim.

## Consequences

Losing the phone is a recoverable event for a person who kept their codes, and the second factor still stands against a stolen password (the codes are needed too) and against a stolen mailbox (the password is needed too). A person who loses the phone and the codes is where they were before: the deployment's owner, in the provider's panel.

A person who is sent to the codes screen can skip it and have none, and "Replace my recovery codes" invalidates the old set at once with no confirmation, so an answer lost after the commit leaves the person holding neither set (the page says so). If the commit fails after the provider has answered, the factor is gone and the code is not, and the old set stays valid until the person makes a new one. Rows of a person removed at the provider without the erasure are never deleted (bounded at ten each).

It does not end the sessions the person already has at the second level on other devices: the provider's admin API ends sessions by token, not by account, and the tokens in question last until they expire. The provider's own e-mail for a removed factor (a project setting, F15) is the notice. The password check rests on the provider stamping `password` into the `amr` of a session made by a password sign-in and keeping it through a refresh; it was taken from its documentation and not tried against the live project, and if it does not hold the route fails closed (403 `password_required`), it does not open. The admin calls to list and delete a factor are taken from the client library's source and were never made for real, so a 404 on a deletion counts as "already gone" only when the body says the factor is missing, and success is read back as an empty list.

The dashboard's confirmation of the password is a sign-in that bypasses the proof of work in front of the login page, because it needs an existing session first; its own limit is five tries in ten minutes per person, in memory, per instance (as for the code check, ADR 0015).
