# 0023. The warehouse is fed by the outbox, through Pub/Sub, and modelled by dbt

- Status: accepted
- Date: 2026-12-03

## Context

Phase 7 of the plan asks for a warehouse in BigQuery, dbt models on top of it, and a dashboard. Three things constrained it. The owner decided (2026-12-02) that development uses no cloud account: dbt runs against a local database and the models must stay compatible with BigQuery. The outbox already publishes every payment and refund status change to Pub/Sub (ADR 0012), in order per payment, at least once. And threat model F11 said the outbox could not be trusted by a consumer yet: the API's and the worker's roles held a plain INSERT on it, so a taken-over API could queue a made-up `payment.paid` about its own merchant.

## Decision

**The outbox first (F11, migration 0008).** The two triggers that queue an event run as the schema's owner (`SECURITY DEFINER`, a fixed `search_path`), and neither service role may insert into `outbox_events` any more. Both roles may still insert into `payment_events`, so the payment trigger queues an event only if it records a real change: the payment is now in the event's status, and the event continues the payment's own history by a step the state machine allows (the security review found that without this a `paid` event could be written for a payment still open). A refund event comes from the refund row itself, whose changes the refund triggers already govern. The merchant is the one the caller's transaction names, which the caller chooses (D5): a taken-over role can still make real changes within its rights, and those are published as what they are.

**In the cloud no code of ours moves data.** A BigQuery subscription on the payment-events topic writes each message, with its id, time and attributes, into a raw table partitioned by day. A message BigQuery refuses goes to the existing dead letters, which an alert watches. A Cloud Run job runs `dbt build` against BigQuery every night at 03:30 UTC as its own service account. That account may read the raw dataset, write the marts dataset and run queries, and nothing else. The scheduler starts the job through Cloud Run's API.

**On the laptop the same table is in DuckDB.** `warehouse.load` pulls from the Pub/Sub emulator and writes the same four columns. It acknowledges a message only after the row is committed, and keeps a redelivered message once. The dbt models read either warehouse. The one thing that differs, reading a field out of JSON, is a macro with a DuckDB and a BigQuery form; everything else uses dbt's cross-database types.

**The models.** `stg_outbox_events` keeps each event once by its own id (an event published twice arrives as two messages). Two staging models split payments and refunds. `fct_payments` and `fct_refunds` give one row each with the latest status, ordered by the outbox's sequence and not by arrival. `merchant_daily` counts money on the day it moved: a payment on the day it was paid, a refund on the day it succeeded. The models carry dbt tests: unique and not-null keys, accepted statuses, every refund pointing at a known payment, one row per merchant and day, refunds never more than the payment, and the daily table adding up to the facts.

**Tested against the truth.** A generator makes synthetic events that follow the database's state machines, including duplicate deliveries, and keeps its own totals. The tests run the whole `dbt build` and compare final statuses, paid and refunded totals, and every merchant's every day with what was generated. CI runs this on every push.

**The dashboard.** On the laptop, `warehouse.report` writes one self-contained HTML page from the marts: totals, a bar chart of net volume a day with a tooltip, and the same numbers as tables, in light and dark. In the cloud the marts are in BigQuery for Looker Studio, which the owner connects; that needs no code and no new credential.

## Alternative rejected

**A consumer service that reads Pub/Sub and writes BigQuery itself**, mirroring the laptop loader. It would be code to run, scale, secure and pay for in the cloud, doing what a BigQuery subscription does natively with dead-lettering included. The loader exists only because the emulator has no BigQuery to write to.

**Postgres as the local warehouse** (it is already running). It would have hidden dialect differences behind a database whose SQL is far from BigQuery's, and mixed the warehouse with the source of truth. DuckDB is closer in dialect (window functions, `qualify`, JSON paths) and is a file.

## Consequences

The warehouse holds merchant ids, payment and refund ids, amounts, statuses and times, and no personal data, because the outbox carries none. It is behind the database by up to a day in the cloud (the nightly build), or by a run of the loader locally. It is not a source of truth: a correction is made in the database and flows through. A Pub/Sub subscription sees only what is published after it exists, so the cloud warehouse starts at the first deploy, and a laptop warehouse at its first run. Nothing here has run in BigQuery: the BigQuery forms of the macro and of the casts are written to the documentation and not executed. The marts are derived and can be dropped and rebuilt (no deletion protection); the raw table has deletion protection. The staging view reads the whole raw table every night, so the nightly build's 1 GB cap on a query will be reached as the table grows; an incremental model is the next step then. Whether the dbt account's grants suffice for dbt-bigquery's own dataset checks is unverified until the first run. The raw events are kept as long as BigQuery keeps them, which no retention rule governs yet (ADR 0016 covers the database).
