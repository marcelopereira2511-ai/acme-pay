# Load tests (k6)

Three scenarios against the whole local stack, run as its own Compose project
(`acme-pay-load`) with its own database, so the development data is never touched.
The API trusts a local token issuer for the run, so k6 can sign in a thousand
synthetic users without sending anything to Supabase; payments go to the simulator.

| Scenario   | What one iteration does                                                                    |
| ---------- | ------------------------------------------------------------------------------------------ |
| `read`     | Lists a merchant's payments (20), then opens the first: two requests, both through RLS     |
| `create`   | Creates a payment with a new Idempotency-Key: two transactions and a call to the simulator |
| `webhooks` | Posts a Stripe-signed event to the receiver, which verifies it and stores it once          |

Each is an open model (`constant-arrival-rate`): iterations arrive at the set rate
whether or not the server keeps up, so a slow server shows as latency and dropped
iterations instead of quietly lowering the load.

## Results (2026-12-03, one laptop)

Measured on an AMD Ryzen 7 170 (16 logical processors), 14 GB of memory, Docker
Desktop on WSL2 with 16 processors and 6.6 GB. k6 ran on the same machine, inside
the same Docker. One instance of each service, 60 seconds a run. Real rate limits
on (the users are many enough to stay under them, see below).

| Scenario | Iterations/s asked | Requests/s achieved | Failed | Median   | p95      | p99      |
| -------- | ------------------ | ------------------- | ------ | -------- | -------- | -------- |
| read     | 50                 | 100                 | 0      | 5.9 ms   | 8.2 ms   | 10.8 ms  |
| read     | 100                | 200                 | 0      | 5.9 ms   | 8.3 ms   | 11.1 ms  |
| read     | 200                | 400                 | 0      | 7.2 ms   | 77.6 ms  | 124.0 ms |
| read     | 300                | 471 (saturated)     | 0      | 2,198 ms | 3,263 ms | 3,978 ms |
| read     | 400                | 502 (saturated)     | 0      | 3,080 ms | 3,239 ms | 3,303 ms |
| create   | 20                 | 20                  | 0      | 18.6 ms  | 23.6 ms  | 30.0 ms  |
| create   | 50                 | 50                  | 0      | 16.4 ms  | 22.2 ms  | 30.3 ms  |
| create   | 100                | 100                 | 0      | 16.9 ms  | 26.5 ms  | 38.5 ms  |
| webhooks | 100                | 100                 | 0      | 3.4 ms   | 4.4 ms   | 5.4 ms   |
| webhooks | 300                | 300                 | 0      | 2.8 ms   | 4.2 ms   | 5.7 ms   |

**What limits it.** One API instance serves about 470 to 500 requests a second of
reads and no more. During a saturated run the API container used one processor
(110%) and Postgres 170%: the limit is the API's one Node process, not the
database and not the connection pool (a pool of 20 instead of 5 gave the same
452 requests a second). More throughput means more instances, which Cloud Run gives;
it was not measured here. Creating a payment and receiving a webhook were not
pushed to their limit.

**The rate limits are part of the result.** With 200 users, 200 read iterations a
second (400 requests) failed 1.7% of requests, every one a `429`: 120 requests a
minute per user is two a second, and random users sometimes go over. That is the
per-user budget doing its job (ADR 0014), not a capacity. The runs in the table
use 1,000 users so that the budget is not what is measured.

**Not measured on the laptop.** More than one instance; the dashboard's pages; refunds; the worker's
tasks under load; a run longer than a minute.

## Results in the cloud (2026-12-07)

The read scenario only, on a temporary copy of the API on Cloud Run (1 vCPU, 512 MiB, concurrency 80,
a pool of five database connections), Cloud SQL raised to 4 vCPU, a second Redis on Upstash's free
plan, and k6 as a Cloud Run job in the same region. 1,000 synthetic users, steps of 20 seconds, one
run per point, the instance count fixed by setting the minimum and the maximum equal. What was done
is in [cloud/README.md](cloud/README.md), the figures in
[cloud/results-2026-12-07.json](cloud/results-2026-12-07.json). Everything temporary was deleted.

| API instances | Asked, requests/s | Served, requests/s | Failed | Median   | p95       | p99       |
| ------------- | ----------------- | ------------------ | ------ | -------- | --------- | --------- |
| 1             | 200               | 200                | 0      | 33.7 ms  | 40.0 ms   | 50.7 ms   |
| 1             | 400               | 354                | 0      | 847 ms   | 4,219 ms  | 4,981 ms  |
| 1             | 600               | 218                | 2.1%   | 5,103 ms | 9,758 ms  | 10,215 ms |
| 2             | 400               | 397                | 0      | 192 ms   | 817 ms    | 897 ms    |
| 2             | 800               | 503                | 4.6%   | 1,177 ms | 10,249 ms | 10,453 ms |
| 2             | 1,200             | 422                | 19.2%  | 1,829 ms | 10,365 ms | 10,535 ms |
| 3 (asked 4)   | 800               | 719                | 0      | 263 ms   | 4,383 ms  | 4,504 ms  |
| 3 (asked 4)   | 1,600             | 767                | 7.4%   | 2,117 ms | 10,241 ms | 10,429 ms |

"Asked" is two requests for each iteration a second that k6 was set to start; when no virtual user was free it dropped the iteration (the counts are in the JSON, up to 59% of those asked), so "Failed" is a share of the requests actually sent. "Served" is the number of 200 answers
completed inside the 20 seconds of offered load, counted from Cloud Run's request log: k6's own
requests-per-second is divided by the whole run, which in a saturated step includes up to ten seconds
of draining. Every failed request was Cloud Run's 429 "aborted after waiting too long for an available
instance" (4,142 in all, the same as k6's count). The API's log has no 5xx, no 429 of its own limiter
and no Redis store error.

**What it says.** One instance served 200 requests a second with a p95 of 40 ms and about 350 at the
edge of saturation, where the median was already 0.85 s; two served 400 with a p95 of 0.8 s; three
served about 720 to 770, with queues of several seconds. The best step of each count served 354, 503 and 767: about 1.4 and 2.2 times one instance, less than linear.

**What limits it was not found.** Cloud Monitoring reports CPU per minute, and a step is 20 to 30 seconds of it: the figures cannot show a saturation that short (a core saturated through a whole step would read about 0.4 to 0.5 if the minute is averaged). The API container's 0.51 at most (99th percentile of the minute) therefore does not rule CPU out; at 354 requests a second a saturated core would be spending 2.8 ms of CPU a request, near the 2.0 to 2.1 ms of the laptop's saturated instance. Memory was at most 26%, and Cloud SQL's CPU at most 16% of a minute, low even if the load filled only half of it. The database showed every active instance's five pooled connections open (7, 12 and 17 connections at 1, 2 and 3 instances: two others plus five an instance). One untested reading is the pool of five connections an instance against the round trips to Cloud SQL, each far longer than on the laptop; it would fit a ceiling per instance but not, by itself, the shortfall from adding instances. No run changed `DATABASE_POOL_MAX`; one short run would test that reading.

**Four instances were asked for and three started**: the revision's `MinInstancesProvisioned`
condition stayed `Unknown` and the logs do not say why.

**Compared with the laptop.** The median at light load was 34 ms here and 6 ms there: Redis (a
free-plan Upstash database, region not known) and Cloud SQL over the network are in these numbers.

**One short run, not a stable number.** Payment creation and webhooks were not measured in the cloud.
The Upstash command counter was not read; about 77,000 requests reached the API, at most about 230,000
commands if each cost three.

## Run it

```bash
docker compose stop                                   # the development stack holds the ports
node load-tests/setup.mjs keys                        # a signing key for the local issuer
docker compose -p acme-pay-load -f docker-compose.yml -f load-tests/compose.load.yml up --build --wait
LOAD_USERS_PER_MERCHANT=50 node load-tests/setup.mjs seed   # 20 merchants, 1,000 users
MSYS_NO_PATHCONV=1 docker compose -p acme-pay-load -f docker-compose.yml \
  -f load-tests/compose.load.yml --profile load run --rm -e RATE=100 k6 run /scenarios/read.js
docker compose -p acme-pay-load -f docker-compose.yml -f load-tests/compose.load.yml down --volumes
docker compose start
```

`RATE` is iterations a second, `DURATION` defaults to `60s`. Each run also writes
its numbers to `load-tests/.work/result-<scenario>-<rate>.json`. `MSYS_NO_PATHCONV`
stops Git Bash on Windows from rewriting `/scenarios/...` into a Windows path.
