# 0014. Rate limits in a shared Redis, and security headers on every response

- Status: accepted
- Date: 2026-11-29

## Context

Until now nothing slowed a caller down. The webhook receiver is reachable from the internet and writes to the database with only a signature in front of it; refunds, team changes and payment creation are the actions with the most at stake. The services also sent no security headers, and the dashboard had no Content-Security-Policy.

There will be more than one instance of each service in the cloud, so a counter kept inside one process would give each instance its own budget.

The first draft of this record also limited the API by address, before the token was checked. An independent review showed why that cannot work: the dashboard calls the API from its own server, so every dashboard user arrives from one address and would share one budget. A single person reloading pages would lock out everyone else. That draft is rejected below.

## Decision

**Counters live in Redis**, shared by every instance, through `@fastify/rate-limit` and `ioredis` (versions pinned and at least two weeks old; the plugin's own dependency `ip-address` is pinned by an npm override to 10.7.6, because its latest release was a day old). The counters are namespaced per service as a precaution.

**Two limits, each with its own failure mode:**

| Limit       | Where                            | Budget (a minute)                                                                                                                            | If Redis is down                              |
| ----------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Per user    | API, after the token is verified | 120 for most routes; 10 for refunds and role changes, 30 for payment creation and refresh, 10 for accepting terms, each with its own counter | serve, uncounted, and log                     |
| Per address | Webhook receiver                 | 300                                                                                                                                          | answer `503 rate_limiter_unavailable` and log |

The API serves when the counters are down because its limit only slows abuse down: the token check, the step-up rule and the database constraints all still hold. The receiver refuses, because it is the one service on the internet that writes with nothing in front of it but a signature; Stripe retries for days and reconciliation covers the gap. The health check is exempt from every limit, because the platform polls it. A bug in working out who is calling is a `500` on either service, never a reason to serve uncounted.

**The API has no per-address limit.** Floods of anonymous requests are the cloud edge's job (Cloud Armor or a gateway, phase 6). Unknown paths are answered `404` to anyone without a token check or a budget: that costs a response and touches nothing.

**Addresses, where they are counted, are the socket's unless told otherwise.** `TRUST_PROXY_HOPS` (default 0) says how many proxies stand in front; `X-Forwarded-For` is read for that many hops and no more, so a client cannot pick its own address. IPv6 is grouped by /64 and IPv4-mapped addresses are folded to IPv4. Fastify's numeric `trustProxy` is silently ignored in this version (it keeps the proxy's address, which would put every caller behind one counter), so the rule is a function; tests pin both behaviours, including a client that prepends invented entries.

**What is logged.** A failure of the counters logs only the error's code and message, never the error: ioredis attaches the failed command to its errors, which holds the Redis password on a rejected login and the caller's key (an address) on a counter. A `429` is logged with the limit's name and the route, never who. The user id and the address are used as Redis keys for one minute and are not logged.

**Security headers.** Every backend response (all services share one base) carries `nosniff`, `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `Cross-Origin-Resource-Policy: same-origin` and `Strict-Transport-Security: max-age=31536000`; a route that sets its own cache policy keeps it. The dashboard carries `nosniff`, `X-Frame-Options: DENY`, `no-referrer`, `Cross-Origin-Opener-Policy: same-origin`, `Strict-Transport-Security` and a Permissions-Policy that refuses device features, plus a **Content-Security-Policy with a fresh nonce per request**, set in `proxy.ts`. Scripts and style elements run only with the nonce (with `'strict-dynamic'`, modern browsers ignore `'self'` in `script-src`, so the policy is stricter than it reads); `eval` is allowed in development only. Style _attributes_ stay allowed (`style-src-attr`) because the evals bars and Radix use them and an attribute cannot execute code. The browser never calls the API or Supabase itself, so `connect-src` is this origin.

`Strict-Transport-Security` is sent from the application and reaches the client through the TLS edge; a browser that sees plain http ignores it, so it is harmless on a laptop. `upgrade-insecure-requests` is the one that would break plain http, so it is left out.

## Alternatives rejected

**A per-address limit on the API.** Rejected for the reason in the context. Counting only failed authentications per address does not help either: a forged session cookie makes the dashboard send a bad token to the API from the dashboard's own address, so anyone could spend the budget of every user. Having the dashboard forward the end user's address needs the API to trust a header from one caller, which needs a mechanism this project does not have yet; revisit if anonymous floods turn out to matter before the edge exists.

**A limiter in each process** (the plugin's default store) was the cheapest option and is what the unit tests use, but with more than one instance a caller's budget would be multiplied by the instance count. **A limit only at the cloud edge** would need an account that does not exist yet and cannot key on the signed-in user; it can be added in front later without changing this.

**Per-route limits through the plugin's route configuration**: every registration of the plugin reads every route's configuration, so a stricter per-user budget would also have tightened any per-address one. One registration with explicit checks keeps the layers apart.

## Consequences

**The numbers are not measured.** They are what a merchant's server or a person using the dashboard stays well under, not a capacity. Phase 6's load tests send from one user (and one address), so they will meet these limits; they need their own budgets, set the way the integration tests set theirs.

**`TRUST_PROXY_HOPS` fails in both directions and has no start-up check.** Behind a load balancer, too low puts every caller, Stripe included, in one counter; too high lets a client choose its own address, and so burn another caller's budget (for the receiver, Stripe's). The right value depends on the topology and was not verified against a real balancer. The Terraform sets `REDIS_URL` but not `TRUST_PROXY_HOPS`; this is on the phase 6 checklist.

**A hung Redis costs up to half a second per API request** (the command timeout), and the failure is logged on every request.

**A short gap at start-up.** The client has no offline queue, so until it has connected the API serves uncounted and the receiver refuses; Stripe retries the refusal.

**Detection is thin.** A `429` is logged but nothing alerts on it, and there is no endpoint for the browser to report policy violations to.

**Verified:** the limits and headers by unit tests; the shared budgets and the Redis outage by integration tests against a real Redis that is stopped mid-test; and the table of sensitive routes by a test against the API's real routes. The production login page loads in a browser with no policy violations and every script in it carries the nonce. **Not yet verified:** the signed-in screens under the production policy in a browser (the Radix menus and dialogs in particular); the preview build cannot run in production mode, by design. If one of them injects a style element without a nonce, `style-src` needs a hash or the component needs the nonce.
