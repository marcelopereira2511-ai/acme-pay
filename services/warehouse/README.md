# Warehouse

Payment and refund events from the outbox, modelled with dbt ([ADR 0023](../../docs/adr/0023-warehouse-from-the-outbox.md)).

| Piece               | Laptop                                      | Cloud                                              |
| ------------------- | ------------------------------------------- | -------------------------------------------------- |
| Raw events          | `warehouse.load` pulls the Pub/Sub emulator | A BigQuery subscription writes them                |
| Where they are kept | DuckDB (`warehouse.duckdb`)                 | BigQuery, `acme_pay_events.payment_events`         |
| Models (`dbt/`)     | `dbt build`, target `local`                 | The `acme-pay-dbt` job, nightly, target `bigquery` |
| Dashboard           | `warehouse.report` writes one HTML page     | Looker Studio on `acme_pay_marts` (the owner's)    |

Models: `stg_outbox_events` (each event once), `stg_payment_events`, `stg_refund_events`, `fct_payments`, `fct_refunds`, `merchant_daily` (money counted on the day it moved).

## Run it

With the stack up, `docker compose --profile warehouse run --rm warehouse` pulls what was published, builds the models with their tests and writes `services/warehouse/out/report.html`. A subscription sees only what is published after it exists, so run it once before making payments.

To see the report without making payments, fill a warehouse with synthetic events:

```bash
cd services/warehouse
pip install -r requirements-dev.txt
PYTHONPATH=src python -m warehouse.synthetic --database warehouse.duckdb
(cd dbt && WAREHOUSE_PATH=../warehouse.duckdb dbt build --profiles-dir .)
PYTHONPATH=src python -m warehouse.report --database warehouse.duckdb --out out/report.html
```

## Test

`pytest` runs the loader against a fake emulator, and the whole `dbt build` on synthetic events whose totals are checked against what the generator made. `ruff check .` and `ruff format --check .` as in CI.
