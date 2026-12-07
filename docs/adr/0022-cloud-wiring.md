# 0022. Wiring the services for the cloud

- Status: accepted
- Date: 2026-12-03

## Context

The Terraform written in phase 0 described the cloud before any of the services needed it. The threat model (2026-11-30) found it would not have worked, and would have been weaker than the laptop where it did: the three backend services shared one database secret, so one role served all three (F1); the CI identity accepted any branch of a repository named by its changeable name, and could act as any service account in the project (F2); the receiver, the worker and the dashboard lacked secrets and settings they refuse to start without, the worker could only publish to the Pub/Sub emulator, and Cloud Scheduler's identity token would have failed the worker's shared-token check (F4); the migrator's password sat in the Terraform state (F7); nothing alerted on anything (F8); and nothing required TLS to Redis (F17) or https for the signing keys (F10). The proof-of-work login remembered spent challenges in one process (ADR 0021). The owner decided on 2026-12-02 that Claude writes all of this and does not touch the cloud account: the owner applies it.

## Decision

**The services know where they run.** A setting `RUNTIME` (`local` by default, `cloud` from the Terraform) turns on the checks that only make sense in the cloud: `rediss://` for every Redis address, https for the keys address, no shared task token, no emulator, and no proof-of-work secret that is the public Compose default. It is not `NODE_ENV`, because Compose runs production builds.

**The worker is told what to do by the scheduler's own identity.** Cloud Scheduler calls each task with a Google identity token for its own service account. Cloud Run checks that this account may invoke the worker, and the worker checks again that the token was signed by Google, is for the worker's address, and names that account with a verified address (`worker/task-auth.ts`). A second account given invoker by mistake still cannot run a task. On the laptop the shared token stays. The config takes exactly one of the two.

**The worker publishes to Google Cloud with its own account.** It asks the metadata server for an access token, keeps it until a minute before it expires, and sends the same REST calls it sends the emulator, without creating the topic (`worker/metadata-token.ts`, `worker/pubsub.ts`). No key file exists.

**Each role has its own secret, and the plan refuses otherwise.** `database-url-app`, `-webhook` and `-system` are each readable by one service; a `terraform_data` precondition fails the plan if two services ever read the same one. A Cloud Run job, `acme-pay-migrate`, runs the migrations as the migrator and sets the three role passwords. The migrator itself is created by hand, so its password never enters Terraform.

**Deploying is narrow.** The workload identity provider accepts a token only from the repository's numeric id and only from `refs/heads/main`. The deployer may act as the runtime service accounts one by one (not as any account in the project) and push to one image repository. The deploy workflow runs only when started by hand, from `main`.

**Alerts are on log lines the code owns.** Five messages (rate limited, account erased, member role changed, a failed payment the provider says was paid, unhandled error) live in `shared/alert-messages.ts`; the monitoring module turns each into a log metric and an e-mail. A test fails if the module and the code stop matching word for word.

**Spent proof-of-work challenges are shared.** The dashboard marks a challenge spent with one atomic `SET … NX PX` in Redis, kept as long as the challenge could be accepted. Without Redis on the laptop, the in-process memory stays. If Redis cannot be reached, sign-in is refused rather than the check skipped.

**Base images are pinned by digest**, Dependabot moves the digests, and CI keeps a CycloneDX bill of materials for each image.

## Alternative rejected

**Cloud Armor and a load balancer in front of everything (F9).** It is the proper edge: per-address limits that see the real caller, rules against known attacks, and one place to keep the services' own ingress closed. It costs about 18 USD a month before any traffic, for a demonstration with test-mode payments. Not built; the Redis limits are the only throttle, and `TRUST_PROXY_HOPS` is set to 1 (Cloud Run's front end) for the owner to measure.

**Keeping the shared task token and storing it in Secret Manager for the scheduler to send as a header.** It would work, but a long-lived secret would sit in two places and in the scheduler's job definition, while the identity token is minted per call by Google and cannot be copied into anything useful.

## Consequences

The configuration plans cleanly with placeholders (103 resources) and has still never been applied: whether Cloud Run's `X-Forwarded-For` really needs one hop, whether `jsonPayload.msg` is where Cloud Logging puts the logger's message, and whether the deployer's roles are enough to update the migration job are all unverified until the owner applies it. The owner has more to do before the first apply (the README lists ten steps), most of it putting values into secrets. A database URL and its role password are two secrets that must agree, which is a chance for a mistake; the migration job fails loudly if a password is missing, not if it differs from the URL.

## Addendum, 2026-12-07: it was applied

The configuration was applied once, on 2026-12-04, following the steps in the Terraform README: 131 resources in `europe-west4` (the plan with placeholders now counts 131, not 103). The `deploy` workflow ran once, approved on the `production` environment, with every step green, and the five services answered (the API 401, the dashboard 200, the worker and the agents 403, the receiver 400 on a bad signature). Of the questions the paragraph above leaves open, `TRUST_PROXY_HOPS` was measured on the same day for the too-high case only: with the value 1, 400 requests to the receiver from one machine, each with a different `X-Forwarded-For`, got 301 answers and 99 `429`, so a made-up header does not escape the limit; the too-low case needs a second machine and was not checked. The other two were not looked at again. The cloud is not kept running after the Google credit ends (the owner's decision of 2026-12-07).
