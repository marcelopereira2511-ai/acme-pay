# 0013. Dashboard architecture: Server Components over the API, tokens over a UI kit

- Status: accepted
- Date: 2026-11-27

## Context

Phase 4 builds the merchant dashboards. The backend already enforces every
rule — authentication, row-level security, the ledger, the state machines —
so the dashboard's job is to read and present, not to re-implement any of it.
Three choices shaped how it is built: how the browser reaches the data, how
sign-in works, and how it is styled and made reviewable before a real sign-in
exists.

## Decision

**Server Components read the API; the browser never calls it.** `services/web`
is Next.js 16 (App Router). Pages are Server Components that `fetch` the
backend API (`API_URL`, server-only) with the signed-in user's Supabase access
token as a bearer, plus `x-merchant-id` for the active merchant. The browser
holds a session cookie, never the API. This keeps one enforcement path (the
API + RLS), so the dashboard cannot grant itself anything the API would refuse.

**Auth is Supabase SSR with httpOnly cookies.** `@supabase/ssr` stores the
session in httpOnly cookies, refreshed on every request by the Next proxy
(`proxy.ts`, formerly middleware). The sign-in form uses the browser client;
everything else reads the session server-side. The route gate (redirect to
`/login`, `/terms`, `/no-merchant`) is a convenience: access is enforced by the
API, which verifies the Supabase JWT and applies RLS. Sensitive data is never
in `localStorage`.

**Styling is design tokens + CSS Modules + Radix, not a UI kit.** The plan's
tokens (Geist, 13px body, an exact palette) become CSS custom properties in
`globals.css`, with light and dark both defined and measured for AA contrast
(a script checks every text/background pair). Interactive primitives (menu,
dialog) come from Radix for keyboard and ARIA correctness; everything visual is
hand-written CSS Modules. Icons are inline SVG. No gradients, glass or emoji.

**A preview-fixtures layer lets the UI be built without a live backend.** With
`WEB_PREVIEW_FIXTURES=true` (ignored in production), the data layer returns
in-memory sample data covering every status a screen must handle, and sign-in
is bypassed. This is how the screens and all their states were built and
reviewed before a real Supabase user and a running API exist (owner tasks).
The production path calls the real API unchanged.

## Alternatives rejected

**Tailwind or a component kit (shadcn/MUI).** Faster to start, but the plan
asks for a specific dense, Swiss look with the project's own tokens, and a kit
pulls its own visual defaults that read as a template (the web design rules
name this explicitly). Radix gives the accessibility of a kit without its
appearance. CSS Modules keep the bundle small and the tokens authoritative.

**The browser calling Supabase (or the API) directly with the anon key.** It
would remove the server hop, but then data access would live in the client,
duplicating the API's RLS-scoped endpoints and inviting a second, weaker
enforcement path. Keeping all reads behind the API means one contract and one
place that is allowed to see the data.

**Mock Service Worker or a separate mock server for development.** The
preview-fixtures flag is a few lines inside the existing data functions, typed
by the same schemas, and cannot leak into production. A separate mock stack
would be more to run and keep in step.

## Consequences

The dashboard has no privileges of its own: a bug in it cannot read another
merchant's data, because the API and RLS decide that, not the UI.

Full end-to-end sign-in needs a real Supabase user and the running API, which
are owner-dependent; the preview build is honest about standing in for them.
The real sign-in flow was therefore unverified when this was written. Update,
2026-11-29: it has since been checked by hand against the running stack, and
doing so found two defects the preview build could not (the Compose file did
not pass the Supabase variables to the web service; the client dropped the
`next_cursor` of paginated lists). What stays open is an automated
accessibility and visual pass.

Three screens get the polish the plan reserves for them — Payment detail (the
state-machine timeline and the double-entry ledger made visible), the Webhook
inbox, and Agent evals (pass rate per category with the model, prompt and
test-set versions). Everything else is a plain table.

Moving money from the dashboard (refunds) needs the step-up second factor the
API requires; that action's UI waits for the second-factor flow in phase 5.
The dashboard shows refunds, but does not yet create them.
