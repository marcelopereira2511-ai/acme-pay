# 0004. Local first, cloud only inside the credit window

- Status: accepted
- Date: 2026-11-15

## Context

Nothing in this project is paid for. The Google Cloud free trial lasts 90 days from the day the account is created, so creating it early wastes the window on work that does not need the cloud.

## Decision

Phases 0 to 5 run entirely on a laptop with Docker Compose. Postgres, Redis and the Pub/Sub emulator stand in for Cloud SQL, Upstash and Pub/Sub. The Terraform is written and checked with `terraform validate` and `terraform plan`, but never applied until the code is ready for the cloud.

Because no Google Cloud project exists yet, the pipeline plans against local state with a placeholder token. The configuration has no data sources, so planning makes no Google API call; values a data source would normally look up, such as the project number, are passed in as variables.

## Alternative rejected

Creating the Google Cloud account at the start and developing against real services. It gives earlier feedback on the infrastructure but starts the 90-day clock months before the load tests and the agents need it.

## Consequences

A plan against placeholder values proves the configuration is internally consistent. It does not prove it applies: quota, API enablement order and permissions are only tested in the credit window. The first real `terraform apply` should be expected to need fixes.
