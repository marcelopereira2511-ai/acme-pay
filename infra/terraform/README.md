# Infrastructure

Everything in Google Cloud is declared here, in one project and one region (`europe-west4`). The Supabase project is created by hand and is not managed by Terraform, and neither is the Redis (Upstash, free tier).

This configuration was applied once, by the owner, on 2026-12-04 (steps 1 to 8 below; the repository variables and the first deploy come after). See [ADR 0004](../../docs/adr/0004-local-first-zero-cost.md) and [ADR 0022](../../docs/adr/0022-cloud-wiring.md).

## Modules and top-level resources

| Piece                        | What it creates                                                                                          |
| ---------------------------- | -------------------------------------------------------------------------------------------------------- |
| `network`                    | VPC, a subnet for Cloud Run Direct VPC egress, private services access for Cloud SQL                     |
| `cloud_sql`                  | Postgres 17 with private IP only, point-in-time recovery. No user: the migrator is created by hand (F7)  |
| `secrets`                    | Secret Manager containers and who may read each one. Values are added by hand, so none sits in the state |
| `pubsub`                     | Payment events topic, dead-letter topic and subscription, dead-letter policy on every consumer           |
| `cloud_run`                  | One service: own service account, instance limits, VPC egress, secrets as environment, who may invoke it |
| `bigquery`                   | Dataset for raw payment events                                                                           |
| `monitoring`                 | Email channel, dead-letter alert, monthly budget alert, five log-based alerts (F8)                       |
| `ci_identity`                | Workload identity federation: only this repository, by id, and only the `main` branch, may deploy (F2)   |
| `google_cloud_run_v2_job`    | `acme-pay-migrate`: runs the migrations and sets the three role passwords, once per release              |
| `google_cloud_scheduler_job` | Four jobs that call the worker's tasks with a Google identity token the worker checks (F4)               |
| `terraform_data`             | A precondition: the plan fails if two services read the same database secret (F1)                        |

## What each service reads

| Service    | Secrets                                                                                                      | Settings                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `api`      | `database-url-app`, `redis-url-api`, `stripe-secret-key`, `webhook-signing-key`, `auth-admin-key` (optional) | `AUTH_ISSUER`, `AUTH_JWKS_URL`, `PUBLIC_WEB_URL`, `RUNTIME`, `TRUST_PROXY_HOPS` |
| `webhooks` | `database-url-webhook`, `redis-url-webhooks`, `stripe-webhook-secret`                                        | `RUNTIME`, `TRUST_PROXY_HOPS`                                                   |
| `worker`   | `database-url-system`, `stripe-secret-key`, `webhook-signing-key`                                            | `PUBSUB_*`, `TASK_OIDC_AUDIENCE`, `TASK_OIDC_EMAIL`, `RUNTIME`                  |
| `web`      | `altcha-hmac-secret`, `redis-url-web`                                                                        | `API_URL`, `NEXT_PUBLIC_SUPABASE_*`, `RUNTIME`                                  |
| `migrate`  | `database-url-migrator`, `database-password-app`, `-webhook`, `-system`, `-evals`                            |                                                                                 |

With `RUNTIME=cloud` the services refuse what is only acceptable on a laptop: plain `redis://`, a keys address over http, a shared task token, the Pub/Sub emulator, and the public local proof-of-work secret.

## Check it without a Google Cloud account

```bash
cd infra/terraform
printf 'terraform {\n  backend "local" {}\n}\n' > backend_override.tf
terraform init
terraform validate
GOOGLE_OAUTH_ACCESS_TOKEN=placeholder terraform plan -var-file=example.tfvars
```

`backend_override.tf` is git-ignored.

## Before the first apply (the owner's steps)

1. Create the state bucket by hand, with object versioning on, and restrict it to the owner.
2. Copy `example.tfvars` to a git-ignored `.tfvars` file and fill in real values. `github_repository_id` comes from `gh api repos/<owner>/<name> --jq .id`.
3. Apply the secrets and the image registry first (`-target=module.secrets -target=google_artifact_registry_repository.containers`).
4. Make the Redis: an Upstash database (free tier), ideally one user per service; put its `rediss://` address in `redis-url-api`, `redis-url-webhooks` and `redis-url-web`. Upstash's page hides the password as `********`: reveal it before copying, and test the URL with an `AUTH` before storing it.
5. Choose five database passwords. Put four in `database-password-app`, `-webhook`, `-system`, `-evals`, and the same four inside `database-url-app` (`postgres://acme_app:<pw>@<private-ip>/acme_pay?sslmode=no-verify`), `database-url-webhook` (`acme_webhook`), `database-url-system` (`acme_system`) and `database-url-evals` (`acme_evals`). Each pair must match. `sslmode=no-verify` encrypts without checking Cloud SQL's server certificate, which the `pg` driver would otherwise check against public authorities and refuse; the database is only reachable on the private network. Pinning Cloud SQL's CA instead is better and not done. That value is the Node driver's: the Python evals job (`psycopg`, through `database-url-evals`) refuses it and needs `sslmode=require`, which also encrypts without checking the certificate.
6. Add the rest: `stripe-secret-key` (`sk_test_…`), `stripe-webhook-secret` (from the webhook endpoint you create at Stripe for the `webhooks` service's address), `altcha-hmac-secret` (at least 48 random characters: the dashboard refuses a shorter one in the cloud), `webhook-signing-key` (32 random bytes as base64, for example `openssl rand -base64 32`: the services refuse anything else in the cloud, and the local key), and `auth-admin-key` if `auth_admin_key_enabled`. Every secret needs a version before Cloud Run will start a service that reads it.
7. Apply Cloud SQL (`-target=module.cloud_sql`), then create the migrator by hand, so its password never enters Terraform's state (F7): `gcloud sql users create migrator --instance=acme-pay-pg --password=<pw>`, and put `postgres://migrator:<pw>@<private-ip>/acme_pay?sslmode=no-verify` in `database-url-migrator`. Check it is not a superuser that bypasses row-level security (F12).
8. Push the three images once (the deploy workflow does it later), then apply the rest.
9. Set the repository variables `GCP_PROJECT_ID`, `GCP_REGION`, `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_DEPLOYER` from the outputs. **Before the first deploy**, `main` must be protected on GitHub (no direct pushes, pull requests only) and the `production` environment must have a required reviewer (yourself). Both have been in place since 2026-12-04, when the repository was made public (GitHub offers them only on a public repository or a paid plan); check they still are: the deployer can run any image as the migration job, which reads the migrator's password, so who may start a deploy is who may own the database. Then run the `deploy` workflow by hand. It builds, migrates, then deploys.
10. Measure `TRUST_PROXY_HOPS`: send a request with a made-up `X-Forwarded-For` and check which address a rate limit counts. Record the value (F9). Measured on 2026-12-04 with the value 1: 400 requests to the receiver from one machine, each with a different `X-Forwarded-For`, got 301 answers and 99 `429`, so a made-up header does not escape the limit. A second machine would show that other callers keep their own counter; not done.

## Cost brakes

- Budget alert from the first apply. Set `budget_currency` to the billing account's own currency (the API answers 400 otherwise). It is an alert, not a cap; the hard stop is the free trial closing on its own.
- `max_instances` on every Cloud Run service, zero minimum instances by default.
- The smallest Cloud SQL tier by default. Raise `sql_tier` only for the load test and record the value used.
- Cloud Scheduler jobs: five today (the worker's `inbox`, `outbox`, `reconcile` and `retention`, and the dbt trigger) and seven once `deliveries` and `emails` are applied. Three jobs are free per billing account and each other job costs 0.10 USD per 31 days, whatever its frequency (Google's pricing page, read 2026-12-10), so the two new ones add about 0.20 USD per 31 days. Jobs in other projects on the same billing account count towards the three.

## Known gaps

- **No edge in front (F9).** Cloud Armor needs an external load balancer, which costs about 18 USD a month before any traffic. Not built for a demo; the rate limits in Redis are the only throttle, and `TRUST_PROXY_HOPS` must be measured for them to count the right address.
- The provider is pinned to the 8.12 line (`~> 8.12`); the plan with placeholders was last checked with 8.12.0.
- Dashboards and SLO alerts are not declared.
