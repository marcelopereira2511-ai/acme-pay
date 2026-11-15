# 0002. One backend image with three entrypoints

- Status: accepted
- Date: 2026-11-15

## Context

The engineering plan lists three TypeScript services: `api`, `webhooks` and `worker`. They share the domain model, the database schema and most of their code. `webhooks` is separate from `api` so that a storm of provider notifications cannot starve the API of resources.

## Decision

The three services live in one package (`services/backend`) and ship as one container image. Each has its own entrypoint (`dist/api/main.js`, `dist/webhooks/main.js`, `dist/worker/main.js`) and runs as its own Cloud Run service with its own service account, instance limit and scaling.

The worker is an HTTP service triggered by Pub/Sub push and Cloud Scheduler. Cloud Run scales to zero, so a process that polls the outbox in a loop would simply not run.

## Alternative rejected

Three packages with three images. It gives the same runtime isolation but triples the builds and the image scans, and it invites the shared code to drift into a fourth package before there is a reason for one.

## Consequences

One build and one scan cover the backend. Resource isolation is kept because it comes from Cloud Run, not from the image. The cost is that a change to one service redeploys the image of all three; if their dependencies diverge enough to matter, the package can be split then.
