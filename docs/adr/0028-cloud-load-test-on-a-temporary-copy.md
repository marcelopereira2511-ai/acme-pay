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
- The seed's SQL was run on 2026-12-06 against a scratch Postgres migrated through 0010 as an owner that is neither a superuser nor `BYPASSRLS`, the way the Cloud SQL `migrator` is: it seeded 20 merchants, 1 000 memberships and 1 000 payments, and the API's role read 50 payments for one merchant and none without one. `load-tests/cloud/check-seed-local.sh` repeats that check, and also that the seed script refuses any database but `acme_pay_load` and leaves the one table the migrations do not force (`unlinked_proofs`, read by `SECURITY DEFINER` triggers) unforced. It ran in the cloud on 2026-12-07, as written (see the addendum).
- The temporary pieces carry tokens and a key: the k6 image holds the users' tokens (valid four hours, and only for the temporary issuer) and must be deleted at the end.
- Revisit if the instance has to be sized for real traffic: a test on a copy says how the code scales, not what the production database would do under a real load.

## Addendum (2026-12-07): the run, and what it left open

The plan was run once, with the owner's approval of its steps and cost. The numbers and their limits are in [load-tests/README.md](../../load-tests/README.md#results-in-the-cloud-2026-12-07); what was done is in [load-tests/cloud/README.md](../../load-tests/cloud/README.md). The seed ran in the cloud as written.

- **The second Redis is a second Upstash account.** The free plan allows one database, so the owner used the free database of another account of theirs (Upstash's terms say one free account a person; the owner knows and chose it). Its region is not known and its latency is in the numbers.
- **A shorter profile than the local one**, cut to the free plan's 500,000 commands a month: steps of 20 seconds, 1 instance at 100, 200 and 300 iterations a second, 2 at 200, 400 and 600, 4 at 400 and 800. About 77,000 requests reached the API, at most about 230,000 commands if each cost three (the limiter's script is one to three). The counter was not read. The API's log has no Redis store error, which is the check that the quota was not exhausted: the API serves uncounted when Redis fails, and says so in its log.
- **One short run, not a stable number**, with Redis's and Cloud SQL's latency included, and the measure of "served" taken from Cloud Run's log because k6's own rate is diluted by the drain of a saturated step.
- **Three instances, not four.** A revision with a minimum and a maximum of four started three; its `MinInstancesProvisioned` condition stayed `Unknown`. Not checked: whether the Direct VPC egress subnet (a /24 shared by every service and job) had enough free addresses. The cause is not established.
- **Cost and side effect.** The larger tier ran from about 01:48 to 02:27 UTC (about 0.2 USD at the list price; the bill was not read). Each tier change restarts the instance: the Cloud SQL operations took 4 min 46 s up and 10 min 21 s down, and the real worker answered 500 to its outbox and inbox calls from 02:27 to 02:29 during the second restart (none was logged during the first).
- **Changes to the plan.** A third temporary secret (the seed's `psql` refuses `no-verify`), a temporary service account without roles for the issuer and k6, and a temporary access of the API's service account to the load Redis secret. The tier was raised after the temporary API had been tried. All of it was removed and the real stack was read back as it was before.
- **The roles are instance-wide.** The migration job carried the real role-password secrets (the migration runner sets the four service roles' passwords from them), so it ran `ALTER ROLE ... PASSWORD` on the real roles with the same values: no credential changed, but the run did write to the real roles, and a different value in one of those secrets would have changed a real password.
- **Left open.** What limits one instance (CPU is not ruled out, because Cloud Monitoring's figures are per minute; the pool of five connections is one untested reading, which one short run with `DATABASE_POOL_MAX` at 20 would test), why the fourth instance did not start, and every scenario but reads.
