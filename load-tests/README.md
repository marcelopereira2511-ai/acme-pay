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

**Not measured.** The cloud (a plan to repeat the read scenario against Cloud Run is in
[cloud/README.md](cloud/README.md); it has not been run); more than one instance; the dashboard's pages;
refunds; the worker's tasks under load; a run longer than a minute.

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
