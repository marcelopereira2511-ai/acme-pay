# 0029. Setting a new password: the link, the second factor, and what is not asked

- Status: accepted
- Date: 2026-12-07

## Context

The dashboard had no way to set a password. A recovery e-mail sent from the identity provider's panel signed the person in and stopped: nothing here read the link's token or showed a form for a new password, because the dashboard has no identity-provider client in the browser (ADR 0013) and the link's token, in its default shape, sits in the part of the address a server never sees. A person who forgot their password, or wanted to change it, had no way to do either.

Two facts about the provider shaped the design. It will not change the password of an account that has a verified authenticator app from a session that has not shown a code (it answers `insufficient_aal`, in some releases as a 401 with only that sentence), and a session made by a recovery link has not. And a link can arrive in two shapes: a code that only works in the browser that asked for it, or a token hash that works from any browser but needs the project's e-mail template to be edited to build it.

## Decision

**Asking for the link** is the page `/forgot-password` and the server action `requestPasswordReset`. It checks that the address is one, then a solved proof-of-work challenge (ADR 0021: the same gate as signing in, so the form is not a way to fill someone's inbox), then asks the provider to send the e-mail. The answer is the same for an address with an account, one without, and one the provider is limiting, so the form cannot tell anyone who has an account; only a failure at the provider's end (a 5xx or no answer), which is the same for every address, is reported. The link's address is built from `SITE_URL`, which is configured and must be an origin (https in the cloud); it is never built from the request's own Host header, and the action refuses to send anything when it is not set. The address must also be among the project's redirect URLs in Supabase.

**The link** lands on `GET /auth/callback`, a route handler. It accepts a token hash with `type=recovery` or a code, nothing else: a link of any other kind (sign-up, magic link, e-mail change, invitation) signs nobody in here. It exchanges the token for a session, whose cookies are written as for any other sign-in (httpOnly), and redirects, with a relative address, to `/reset-password`. The destination is fixed in the code and nothing in the link can change it. A link that is expired, used, malformed, or whose code was asked for in another browser goes to `/forgot-password?link=invalid`, which says so and offers a new one.

**Setting the password** is `/reset-password` (the page the link leads to) and `/account/password` (from the account page), both through one rule set in `password-actions.ts`. The new password is typed twice and must be 12 to 72 bytes: 12 characters is the dashboard's floor, and 72 bytes is all the provider's hash reads, so a longer one is refused instead of being silently cut. Before the form is shown, and again before the provider is asked, the dashboard reads the session's verified claims. An account with an authenticator app, or one the dashboard cannot tell about, must have entered a code in the last five minutes (the API's default window): without one the person is sent to the code screen and brought back, and a refusal from the provider for the same reason does the same. An account with no authenticator has nothing to be asked, and the dashboard makes it set one up before anything else (ADR 0019). A session that is gone goes back to the start: the sign-in page from the account, a new link from the reset. When it works, every other session of the person is ended, so a password changed because of a theft also locks the thief out, and the person goes on to the dashboard or back to their account with a notice.

**The current password is not asked for.** The protection for a change from the account page is the recent code, the same as for a refund or an erasure, and for the reset it is the mailbox plus the code.

## Alternative rejected

A client of the identity provider in the browser, to read the token from the link's `#` fragment and set the session there. It would put the provider's client and its tokens in script-readable storage on the page that handles passwords, which ADR 0013 and the threat model (W2) were built to avoid, and the only thing it buys is the default link shape. The two shapes handled on the server cover the same ground without it.

Asking for the current password as well was also rejected. Checking it needs a sign-in of its own, which would either replace the person's session (and drop its second level, so the code would be asked again) or run on a second client outside the proof of work as a way to guess passwords. For a session that has just shown an authenticator code it adds little.

## Consequences

An account with an authenticator app cannot reset its password from the mailbox alone, which is the point, and a person who has lost the phone cannot reset it at all until they have a way to recover the authenticator (the next piece of the identity block). The link's second shape, the token hash, is not bound to a browser, so a link someone else sends can sign a person in as the sender; the first shape (a code) is bound by the cookie the request left, which is why it is what works without changing the project's template. Using the token-hash shape means editing the recovery template in Supabase (Authentication, Emails) to link to `{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&type=recovery`; that is the owner's setting, and it is not required.

What was not exercised: the provider's behaviour is taken from its documentation and a tracked issue (`insufficient_aal` for a recovery session of an account with a verified factor), not from a real reset, which needs the owner's sign-in and mailbox. The provider's e-mail limits apply to every reset (its documentation says the built-in sender is limited to a few messages an hour; the project's own setting was not read), and a custom sender is a setting this project does not make (zero cost). Resetting from the panel's own "send password recovery" still produces a link in the fragment shape, which this callback does not read; the way to use the panel is to ask from the sign-in page.
