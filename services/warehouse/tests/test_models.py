"""dbt, end to end: synthetic events in, models and their tests built, numbers checked.

The generator keeps its own totals while it follows the state machines, so these
tests compare what the models compute with what actually happened.
"""

from collections import defaultdict
from pathlib import Path

import duckdb
import pytest
from dbt.cli.main import dbtRunner

from warehouse.raw import connect, store
from warehouse.synthetic import generate

PROJECT = Path(__file__).resolve().parents[1] / "dbt"


@pytest.fixture(scope="module")
def built(tmp_path_factory, monkeypatch_module):
    path = tmp_path_factory.mktemp("warehouse") / "warehouse.duckdb"
    messages, truth = generate(seed=11, merchants=3, days=10, per_day=10)
    connection = connect(str(path))
    store(connection, messages)
    connection.close()

    monkeypatch_module.setenv("WAREHOUSE_PATH", str(path))
    target = tmp_path_factory.mktemp("target")
    result = dbtRunner().invoke(
        [
            "build",
            "--project-dir",
            str(PROJECT),
            "--profiles-dir",
            str(PROJECT),
            "--target-path",
            str(target),
            "--log-path",
            str(target),
            "--quiet",
        ]
    )
    assert result.success, result.exception
    # dbt ran in this process and DuckDB keeps one database per file and process.
    return duckdb.connect(str(path)), truth, messages


@pytest.fixture(scope="module")
def monkeypatch_module():
    with pytest.MonkeyPatch.context() as patch:
        yield patch


def test_every_payment_once_with_its_final_status(built):
    database, truth, _ = built
    statuses = dict(database.execute("SELECT payment_id, status FROM fct_payments").fetchall())

    assert statuses == truth.final_status


def test_some_events_arrive_after_the_ones_that_follow_them(built):
    """Otherwise the next tests could not tell the outbox's order from arrival order."""
    _, _, messages = built
    by_payment: dict[str, list[tuple[object, int]]] = defaultdict(list)
    for message in messages:
        by_payment[str(message.data["aggregate_id"])].append(
            (message.publish_time, int(str(message.data["id"])))
        )
    overtaken = 0
    for deliveries in by_payment.values():
        sequence = [seq for _, seq in sorted(deliveries)]
        overtaken += sequence != sorted(sequence)
    assert overtaken > 10


def test_duplicate_deliveries_are_counted_once(built):
    database, truth, messages = built
    distinct_events = len({m.data["id"] for m in messages})

    assert len(messages) > distinct_events, "the generator should have sent some twice"
    (staged,) = database.execute("SELECT count(*) FROM stg_outbox_events").fetchone()
    assert staged == distinct_events


def test_paid_and_refunded_totals_match_what_happened(built):
    database, truth, _ = built
    paid, refunded, payments_paid = database.execute(
        "SELECT sum(paid_minor), sum(refunded_minor), sum(payments_paid) FROM merchant_daily"
    ).fetchone()

    assert paid == truth.paid_minor
    assert refunded == truth.refunded_minor
    assert payments_paid == truth.paid
    assert truth.refunded_minor > 0, "the generator should have made successful refunds"


def test_each_day_of_each_merchant_matches(built):
    database, truth, _ = built
    found = defaultdict(dict)
    for merchant, day, created, paid_count, paid, refunded, net in database.execute(
        "SELECT merchant_id, day, payments_created, payments_paid, paid_minor, refunded_minor,"
        " net_minor FROM merchant_daily"
    ).fetchall():
        found[(merchant, day)] = {
            "payments_created": created,
            "payments_paid": paid_count,
            "paid_minor": paid,
            "refunded_minor": refunded,
        }
        assert net == paid - refunded

    assert set(found) == set(truth.by_day)
    for key, values in truth.by_day.items():
        for name in ("payments_created", "payments_paid", "paid_minor", "refunded_minor"):
            assert found[key][name] == values.get(name, 0), (key, name)
