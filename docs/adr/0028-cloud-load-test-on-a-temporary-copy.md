# 0028. The cloud load test runs on a temporary copy

- Status: accepted
- Date: 2026-12-06

## Context

The local load test (phase 6b) found that one API instance serves about 470 to 500 reads a second, limited by its one Node process. What it could not say is how reads scale with the number of instances on Cloud Run, against a real Cloud SQL and over a real network. The cloud credit window is short, and the running stack is the real one: the receiver depends on its Redis, the database holds the real merchants, and payments are accounting records that the database refuses to delete (ADR 0008, 0016). A load test needs a thousand synthetic users with tokens the API will accept, and the API accepts only Supabase's.

## Decision

The test runs on a temporary copy, and the real stack is not touched:

- a temporary database `acme_pay_load` on the same Cloud SQL instance, migrated and seeded with synthetic merchants, users and payments, and dropped at the end;
- a temporary issuer (one small Cloud Run service that serves one public key) and a temporary copy of the API that trusts it, with the same image, service account and network;
- a second Upstash database for that API, so the test cannot spend the real receiver's command quota;
- k6 as a Cloud Run job in `europe-west4`, so the measurement is not a home connection;
- Cloud SQL's tier raised for the run and put back after (it restarts the instance), and a full teardown, checked by asking the real services again.

Each step that spends money or changes the cloud needs the owner's approval. The plan, with the steps in order, is `load-tests/cloud/README.md`.

## Alternative rejected

**Seeding the real database and pointing k6 at the real API.** It needs no second database, issuer or Redis, and it is a fraction of the work. It lost on three counts: the seeded payments could never be deleted, so a thousand synthetic payments would sit in the accounting tables for ten years; the real API would have to trust a test issuer for as long as the run lasts; and a test that spends the free Redis quota makes the real receiver answer 503. A laptop as the load source was rejected as well, because it measures the connection, not the service.

## Consequences

- Only reads are measured (list twenty payments, open the first), at 1, 2 and 4 instances. Webhooks (the receiver's per-address limit would be what is measured) and payment creation (the API in the cloud calls Stripe's sandbox, so it would measure Stripe) are left out, and the README says so.
- It is one run, so its numbers are stated as one run, with the date and the settings.
- The seed's SQL was run on 2026-12-06 against a scratch Postgres migrated through 0010 as an owner that is neither a superuser nor `BYPASSRLS`, the way the Cloud SQL `migrator` is: it seeded 20 merchants, 1 000 memberships and 1 000 payments, and the API's role read 50 payments for one merchant and none without one. `load-tests/cloud/check-seed-local.sh` repeats that check, and also that the seed script refuses any database but `acme_pay_load` and leaves the one table the migrations do not force (`unlinked_proofs`, read by `SECURITY DEFINER` triggers) unforced. It has still not run in the cloud.
- The temporary pieces carry tokens and a key: the k6 image holds the users' tokens (valid four hours, and only for the temporary issuer) and must be deleted at the end.
- Revisit if the instance has to be sized for real traffic: a test on a copy says how the code scales, not what the production database would do under a real load.
