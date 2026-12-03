# 0026. The runtime stays on Node's LTS line

- Status: accepted
- Date: 2026-12-03

## Context

Dependabot proposed `node:25-alpine` for the backend and web images (pull requests 27 and 28) and `@types/node` 26 (pull request 26), and all three were merged with a green CI. Node's odd-numbered releases are short-lived and never become LTS: by Node's published schedule, 25 stopped receiving fixes in mid-2026. The images built and the unit tests passed on 25 (backend 308, web 396, scripts 27), and the stack started healthy, but the integration tests and the CI run on 24, so nothing else was ever checked on 25.

## Decision

The images use `node:24-alpine`, pinned by digest as before, and `@types/node` is pinned to 24.19.2 in both services, so the types describe the runtime that runs. Dependabot ignores semver-major updates of the `node` image and of `@types/node`: a change of Node's major version is a decision with its own ADR and a full integration run, not a routine pull request.

## Alternative rejected

**Moving to Node 26 now.** It is an even release and should be on the LTS line by this date, but moving needs the 302 integration tests run on it and a check of the type-stripping and Next.js behaviour, while the cloud credit window is running. It stays the planned next step, as its own change.

## Consequences

The runtime has fixes for years, and what the tests prove is what runs. The same digest was used before 25 and is still pinned. Dependabot will no longer open the major bump, so someone has to remember to move to 26 on purpose; this ADR is that reminder. Node 24's own end of life is April 2028 by the schedule.
