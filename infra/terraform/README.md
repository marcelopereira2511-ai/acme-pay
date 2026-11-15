# Infrastructure

Everything in Google Cloud is declared here, in one project and one region (`europe-west4`). The Supabase project is created by hand and is not managed by Terraform.

This configuration has never been applied. See [ADR 0004](../../docs/adr/0004-local-first-zero-cost.md).

## Modules

| Module        | What it creates                                                                                |
| ------------- | ---------------------------------------------------------------------------------------------- |
| `network`     | VPC, a subnet for Cloud Run Direct VPC egress, private services access for Cloud SQL           |
| `cloud_sql`   | Postgres 17 with private IP only, point-in-time recovery, the migrator user                    |
| `secrets`     | Secret Manager containers and who may read each one. Values are added by hand                  |
| `pubsub`      | Payment events topic, dead-letter topic and subscription, dead-letter policy on every consumer |
| `cloud_run`   | One service: own service account, instance limits, VPC egress, secrets as environment          |
| `bigquery`    | Dataset for raw payment events                                                                 |
| `monitoring`  | Email channel, dead-letter alert, monthly budget alert                                         |
| `ci_identity` | Workload identity federation so GitHub Actions deploys without stored keys                     |

## Check it without a Google Cloud account

```bash
cd infra/terraform
printf 'terraform {\n  backend "local" {}\n}\n' > backend_override.tf
terraform init
terraform validate
GOOGLE_OAUTH_ACCESS_TOKEN=placeholder terraform plan -var-file=example.tfvars
```

`backend_override.tf` is git-ignored.

## Before the first apply

1. Create the state bucket by hand, with object versioning on.
2. Copy `example.tfvars` to a git-ignored `.tfvars` file and fill in real values.
3. Apply the secrets and the image registry first (`-target=module.secrets -target=google_artifact_registry_repository.containers`).
4. Add a version to each secret with `gcloud secrets versions add`. Cloud Run refuses to start a service whose secret has no version.
5. Push the three images to the Artifact Registry repository. Cloud Run also refuses a service whose image does not exist.
6. Apply the rest.

## Cost brakes

- Budget alert from the first apply. It is an alert, not a cap; the hard stop is the free trial closing on its own.
- `max_instances` on every Cloud Run service, zero minimum instances by default.
- The smallest Cloud SQL tier by default. Raise `sql_tier` only for the load test and record the value used.

## Known gaps

- The provider is pinned to the 6.x line the configuration was written against. Moving to the current major is a follow-up once `terraform validate` runs in CI.
- Dashboards, SLO alerts and Cloud Scheduler jobs arrive with the phases that need them.
