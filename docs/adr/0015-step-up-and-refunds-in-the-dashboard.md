# 0015. Step-up with an authenticator app, and refunds from the dashboard

- Status: accepted
- Date: 2026-11-29

## Context

The API has refused a refund without a recent second factor since phase 1 (ADR 0006), and the dashboard had no way to give it one or to ask for a refund at all. A refund moves money back to a customer, so what the person types and what is sent have to be the same thing, and sending it twice, or sending it after an error, must never refund twice or a different amount.

Three things the first build got wrong were found by review and by component tests, and shaped this record: a failed attempt turned the typed amount back into the whole remainder (React 19 resets a form given an `action` after every run, including a failed one); a repeated Idempotency-Key is answered `200` with the refund it already made, even a refused one, which looked like success; and the dialog stayed open after a second refund in a row.

## Decision

**The second factor is a TOTP code from an authenticator app, through Supabase MFA, and every call to Supabase is made by the dashboard's server.** The browser never talks to Supabase, so `connect-src` stays `'self'` and the session stays in httpOnly cookies. After a correct code the session is issued again at the higher assurance level with a fresh `amr` timestamp, which is what the API's check reads (300 seconds by default). A person with no confirmed app is shown a QR code (an SVG `data:` address in an `<img>`, checked on the server to start with `data:image/svg+xml`) and the key as text, and confirms with the first code. The code screen takes a `next` address, validated as a path on this site (no host, no `//`, no backslash or control character) at render and again before redirecting.

**The refund is asked for, not decided, by the dashboard.** The server action takes the merchant from the session and the currency from the payment, never from the form; reads the amount as text into whole minor units without floating point (refusing zero, extra decimals, an exponent, anything over the limit, and a comma before three digits, which could be a decimal or a thousands mark); and shows only messages written here, chosen by the API's status and error code. The API's own text never reaches the page.

**A retry cannot refund twice or refund something else.** Each failure is classified by what it means for the Idempotency-Key. Nothing created (a refusal for role, amount, rate): same key, form editable. A refund recorded under the key and over (refused by the provider, key reused): a new key, form editable. A refund that may exist (provider not answering, no answer, an unfinished replay): the same key, and the form is locked to the identical request until the window is closed. A `200` for a repeated key is read for what became of the refund: refused is shown as refused, unfinished as unconfirmed.

**The dialog keeps its fields in state and submits by hand, in a transition.** That is what avoids React 19's form reset, and it keeps the pending state. Its content exists only while open, so every opening starts clean. Escape and a click outside do nothing while the request is out.

**Attempts at the code are counted per person, in the dashboard's own process:** five wrong codes in five minutes, and three starts of enrolment in ten. Supabase limits by address, and every person reaches it through the dashboard's one address, so without this one person hammering the check would use up the budget everybody shares.

**Two fixes to the content-security policy of ADR 0014.** The nonce Radix's dialog needs for its scroll-lock `<style>` is read once from the document (from a script the server rendered with it), never from a prop: a refresh of the page's data is a new request with a new nonce, while the document keeps the policy it was loaded with. And the proxy matcher excludes `_next/static/`, `_next/image`, the favicon and `healthz` by exact match; as bare prefixes they also skipped `/healthzx` and `/_next/staticfoo`, which then got no policy and no session refresh.

## Alternatives rejected

**Calling Supabase's MFA from the browser.** It is the library's default, but it needs `connect-src` to include Supabase and the session in script-readable storage, which is the opposite of what the dashboard does everywhere else.

**A form with the native `action`.** It is less code and works without JavaScript, but it resets the fields after a failed attempt; patching one field at a time did not hold (a controlled text input survived and a `<select>` did not). The dialog needs JavaScript anyway.

**A shared Redis for the attempt counters now.** It is the right place once there is more than one dashboard instance, and the rate limits of ADR 0014 already use one, but it would add a client, a setting and a failure mode to the dashboard for a local-only project. It is on the phase 6 list.

**Email or SMS codes.** They would need a provider and a cost, and are weaker than an app.

## Consequences

**The step-up does not protect an account against someone who has only the password and no app has been set up yet.** Such a session can add its own authenticator and then refund. The answer is outside the code: turn on Supabase's enrolment emails, and require the app at onboarding. Whether Supabase refuses a second factor added from a password-only session when one is already confirmed was not checked; the dashboard refuses it itself, but only in its own screen.

**TOTP has to be enabled in the Supabase project** (Authentication, Sign In / Providers, Multi-Factor), a switch that is the owner's. If it is off the code screen says it is not available.

**The attempt counters are per instance and reset on restart.** With two dashboard instances an account gets twice the attempts.

**Focus is lost when a refund of the whole remainder removes the Refund button.** The dialog returns focus to its trigger, which is gone; nothing announces the success either. Not done.

**Verified:** the money parsing, the redirect check (a fuzz of every string up to five characters over a 30-character alphabet found none that leaves the site), the error classification, the key handling and the throttle by unit tests; the dialog and the code screen by component tests in a DOM, which fail against the first build's two defects; and, in a browser against the preview build, that the dialog opens, keeps what was typed after a failure, blocks the page's scroll, and that a hostile `next` is replaced by `/payments`. **Not yet verified:** the whole path with a real Supabase user and a real second factor, which is also the first time the API sees a real token with the claim ADR 0006 expects; and the signed-in screens under the production policy.
