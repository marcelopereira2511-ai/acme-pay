# 0048. Cold starts, and what is kept warm

- Status: accepted and built (found by the guided tour of 2026-12-11, `docs/guided-tour-results-2026-12-11.md`)
- Date: 2026-12-11

## Context

The owner found the dashboard slow to load. The Cloud Run logs of the day (requests since 15:00 UTC) say where the time goes:

- **Warm, it is fast.** The dashboard answers in 0.1 s at the median (`/payments` 87 requests, `/balance` 82) and the API in 0.03 to 0.06 s.
- **Cold, it is not.** The slowest request of each page was 11 to 13.5 s (`/payments` 13.5 s, `/team` 12 s, the sign-in 11 s) and the slowest `GET /v1/me` of the API 10.4 s. Five instances of the dashboard and eight of the API were started in those hours. Every service had `min_instance_count = 0`, so after a pause the first visit starts the dashboard and then the API, one after the other.
- **Most of a cold start is waiting, not booting.** The log of one API start that was read shows the server listening 3 seconds after the instance began and the startup probe succeeding on its **second** attempt, about 7 seconds later. The probe was the default one (`/healthz`, every 10 seconds), so a service that was ready waited for the next check.

`/healthz`, which the probe calls, answers a fixed JSON and does not touch the database. The same tour saw the API killed once for memory (641 MiB used of 512 MiB), not reproduced and unexplained.

## Decision

- **A startup probe that checks every second** (`period_seconds = 1`, `timeout_seconds = 1`, `failure_threshold = 30`, so up to 30 seconds to start), and **startup CPU boost** (`startup_cpu_boost = true`), on all five services. This costs nothing and removes the wait.
- **`warm_services`**, a list of the services that keep one instance running (`min_instance_count = 1`). It is **empty by default**, so the zero-cost rule stands. For a demo or the recording, `prod.tfvars` names `web` and `api`, which are the two a person waits for in a row; the worker, the receiver and the agents are called by machines or after a question and do not need it.
- **`memory_by_service`**, a map for a service that needs more than the default 512 MiB. The API is given 1 GiB in `prod.tfvars` because of the kill above: it is a margin against an event whose cause is not known, not a fix for it.

## Rejected alternatives

- **`min_instances = 1` for the five services** (the variable that already existed). It keeps the three that nobody waits for warm too, at five times the cost.
- **A scheduled request every minute to keep an instance alive.** It pays for CPU all the time like a minimum instance does, does not guarantee the instance that serves the next visit, and hides the setting in a job.
- **Leaving it and explaining it in the video.** A first visit of 20 seconds is a poor demonstration, and the cause turned out to be a default.

## Consequences

**Cost, from Google's page on 2026-12-11, not checked for the owner's currency or the region's price tier:** an idle minimum instance is billed US$ 0.0000025 per vCPU-second and US$ 0.0000025 per GiB-second, so one instance of 1 vCPU and 512 MiB is about US$ 9.7 for 30 days, and 1 GiB about US$ 13. `web` at 512 MiB and `api` at 1 GiB are about US$ 23 a month, under a dollar a day, from the 90-day credit. It is meant for the days of a demo and the recording and is taken out of `prod.tfvars` afterwards.

**A cold start does not go away, it gets shorter.** The services that are not kept warm (the worker, the receiver, the agents) still start from zero, and so does any extra instance. The expected cold start without a minimum instance is about the 3 seconds the server needs, which is **not measured yet**: it is to be read from the logs after the change.

**A new revision of every service** is created by the apply (the probe changes), with the image left alone (it is under `ignore_changes`) and the traffic on "latest", so the new revisions are served as soon as they are ready. After the apply, open the dashboard once and read the plan before saying yes: a misspelt service name in `warm_services` or `memory_by_service` is refused by the validation, and a valid name that does nothing shows in the plan as no change.

**The unexplained memory kill stays open.** A bigger limit makes it less likely and does not explain it.
