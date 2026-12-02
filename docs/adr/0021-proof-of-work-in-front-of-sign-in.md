# 0021. A proof of work in front of sign-in

- Status: accepted
- Date: 2026-12-02

## Context

Password sign-in rests on Supabase's own limits, and Supabase counts them by address. Every person reaches it from the dashboard's one server address, so there are two consequences the threat model records (W7, W11): the limits cannot tell one guesser from the many people who share that address, and one anonymous client that drains the shared budget can lock everyone out. Nothing of ours made a wrong guess cost the guesser anything.

The plan for phase 5 named a proof-of-work step and suggested ALTCHA. It is MIT-licensed, self-hosted, sets no cookie and reports nothing to a third party, which fits the rule that this system sends no personal data to anyone it does not need to.

## Decision

**Sign-in needs a solved challenge, and each challenge is good for one attempt.** The sign-in page runs the ALTCHA widget, which fetches a challenge from `/altcha/challenge`, solves it in a Web Worker while the person types, and puts the answer in a hidden field. The `signIn` server action checks the answer before it asks Supabase anything, and answers with a fixed message when it fails. The button stays disabled until a challenge has been solved, and after every attempt the widget starts on a new one.

**The server issues and checks the challenges, signed with a secret only it holds.** `lib/altcha.ts` creates a PBKDF2/SHA-256 challenge with a random counter chosen by the server, signs it with HMAC (`ALTCHA_HMAC_SECRET`, at least 32 characters, read only by the web service), and verifies a submission by checking the signature, the expiry (five minutes) and the pre-signed derived key. Making the challenge cheaper, or changing the key, breaks the signature. The id of a verified challenge is remembered (the latest 10,000), so a recorded request cannot be sent again; a challenge that falls out of that memory has long expired.

**The numbers were measured, not assumed.** Cost 5000 iterations with the counter drawn from 2,500 to 5,000: on the machine this was built on (16 cores, the desktop app's browser) a challenge took a median of 3.1 seconds over 8 runs, between 2.2 and 3.4. A first setting with the counter drawn from 5,000 to 10,000 took 5.5 to 7.3 seconds over 5 runs, which was too long for someone who has just mistyped a password and must wait for a new challenge. No measurement exists for a slow phone.

**It runs under the strict policy.** The widget is loaded from `altcha/external`, which has no inline styles and makes no worker from a `blob:` address. Its PBKDF2 worker is bundled by Next from `login/pbkdf2-worker.ts` and served from this origin, and the Content-Security-Policy gains one directive, `worker-src 'self'`, because `'strict-dynamic'` makes browsers ignore `'self'` for scripts. The built image was run and the page opened in a browser: the widget verified with no console or policy errors.

**Versions.** `altcha` 3.6.0 and `altcha-lib` 2.9.0, exact pins, both more than two weeks old when chosen; the newer releases were 11 and 12 days old.

## Alternative rejected

A conventional image or checkbox CAPTCHA from a hosted provider. It would send the visitor's address and browser details to a third party on the sign-in page of a payments product, and it is the thing the plan wanted to avoid. A rate limit of our own per account or per address was also considered; the per-address one has the problem above, and a per-account one lets an attacker lock a victim out on purpose. It remains a possible addition beside this.

## Consequences

A guess through the dashboard costs the guesser about three seconds of one processor. That is a deterrent against credential stuffing at volume, not a barrier: an attacker with native code and many machines pays far less than a browser does. It does not stop someone who has the password, and it does not bind anything outside the dashboard: Supabase's endpoints and the publishable key are public, so a request sent to Supabase directly never meets the check. Supabase's own limits still apply behind it.

The memory of used challenges is in the web process, so with several instances a solved challenge could be used once on each. The cloud deployment moves it to the shared Redis, and puts the secret in Secret Manager; neither is in the Terraform yet.

Someone with JavaScript turned off, or a browser that blocks workers, cannot sign in; with JavaScript off the page says so in a `noscript` note, and when the widget fails to load it says that instead. The local Compose default for the secret is public: a deployment that does not set its own runs with it, and its challenges can be forged. The challenge endpoint is open to anyone and has no limit of its own: issuing one costs a single key derivation and stores nothing, so it is the cloud edge's to limit.
