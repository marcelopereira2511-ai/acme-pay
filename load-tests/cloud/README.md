# Load test in the cloud

**Status: prepared, not run.** Nothing here has touched the cloud yet. When a run is done, its
numbers go in [../README.md](../README.md) and this file says what was done.

## What it measures, and what it does not

The local test ([../README.md](../README.md)) found that one API instance serves about 470 to 500
reads a second, limited by its one Node process. The question it could not answer is how that
scales with instances on Cloud Run, against a real Cloud SQL and over a real network. This run
measures **reads** (the `read` scenario: list 20 payments, open the first) with 1, 2 and 4 API
instances.

It does **not** measure:

- **Webhooks.** The receiver limits to 300 a minute per address, and a made-up `X-Forwarded-For`
  does not get around it (measured 2026-12-04), so one test machine would measure the limiter.
- **Creating payments.** In the cloud the API refuses the simulator and would call Stripe's
  sandbox: that measures Stripe's limits, not ours.

## Why it is built the way it is

- **The API only trusts Supabase**, so the test needs its own issuer. A temporary Cloud Run service
  serves one public key, and a temporary copy of the API (same image, same service account, same
  VPC) trusts it. `prepare.mjs` signs the users' tokens for that issuer.
- **The real database is never touched.** The synthetic merchants, users and payments go into a
  temporary database `acme_pay_load` on the same Cloud SQL instance, which is dropped at the end
  (payments are accounting records and the database refuses to delete them, so they must not be
  seeded into the real one).
- **A second Redis.** The API counts requests in Redis, the real receiver depends on the same
  Redis, and Upstash's free tier has a command quota. A test that spends it would make the real
  receiver answer 503. The temporary API gets its own Upstash database.
- **k6 runs in a Cloud Run job in `europe-west4`**, not on a laptop, so the home connection is not
  what is measured.
- **Cloud SQL's tier is raised for the run** (`db-f1-micro` is a shared core and too small) and put
  back after. Changing the tier restarts the instance.

## Steps

Each step that spends money or changes the cloud is the owner's to approve.

1. `LOAD_ISSUER=https://acme-pay-load-issuer-<project number>.europe-west4.run.app/auth/v1 node load-tests/cloud/prepare.mjs`
   (no cloud, no cost). Then build the three images from `load-tests/`:
   `docker build -f cloud/Dockerfile.issuer|seed|k6 ...`.
2. The owner creates a second Upstash database and its URL goes into a temporary secret.
3. `gcloud sql databases create acme_pay_load --instance=acme-pay-pg`, and temporary secrets for the
   migrator's and the app's URL on that database.
4. Raise `sql_tier` (restarts Cloud SQL), record the value.
5. Push the three images; deploy the issuer; run the migrations on the temporary database; run the
   seed job (`seed-run.sh`); deploy the temporary API.
6. Run the k6 job at 1, 2 and 4 instances, the same rate steps as the local test, and read the
   numbers from the job's log (k6 prints its summary as JSON).
7. Tear everything down: services, jobs, secrets, images, the temporary database, the Upstash
   database; put `sql_tier` back. Check the real services still answer.

## Gotchas known before the run

- Forced row-level security binds a table's owner, and the migrator is neither a superuser nor
  `BYPASSRLS` (checked 2026-12-04). `seed-run.sh` therefore turns FORCE off for its inserts and on
  again after; the API's role is not the owner, so RLS applies to it either way.
- The seed SQL predates migrations 0008 to 0010 (outbox triggers, the reports views). On 2026-12-06 it was
  run, through `seed-run.sh` as written, against a scratch Postgres migrated through 0010 as an owner that is
  neither a superuser nor `BYPASSRLS` (like the Cloud SQL `migrator`): 20 merchants, 1 000 memberships and
  1 000 payments went in, and the API's role read 50 payments for one merchant and none without one.
  `sh load-tests/cloud/check-seed-local.sh` repeats it (Docker, Node and the `acme-pay/backend:local` image).
  It has still not run in the cloud. The script refuses any database but `acme_pay_load`, and forces again only
  the tables that were forced: one table (`unlinked_proofs`, migration 0006) is deliberately not forced, because
  `SECURITY DEFINER` triggers write to it, and forcing it would break the erasure of an account.
- The k6 image has its users' tokens in it, valid four hours and only for the temporary issuer.
  Delete the image in step 7.
