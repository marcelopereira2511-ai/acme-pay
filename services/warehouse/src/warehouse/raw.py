"""The raw table, laid out the way a BigQuery subscription writes it.

In the cloud Pub/Sub writes every message straight into BigQuery (a BigQuery
subscription with `write_metadata`), so nothing of ours runs there. On the laptop
the loader writes the same columns into DuckDB, and the dbt models read either.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime

import duckdb

RAW_SCHEMA = "raw"
RAW_TABLE = "payment_events"

CREATE_RAW = f"""
CREATE SCHEMA IF NOT EXISTS {RAW_SCHEMA};
CREATE TABLE IF NOT EXISTS {RAW_SCHEMA}.{RAW_TABLE} (
  message_id   VARCHAR PRIMARY KEY,
  publish_time TIMESTAMP NOT NULL,
  attributes   JSON,
  data         JSON NOT NULL
);
"""


@dataclass(frozen=True)
class RawMessage:
    """One Pub/Sub message: its own id and time, and the event it carries."""

    message_id: str
    publish_time: datetime
    attributes: dict[str, str]
    data: dict[str, object]


def connect(path: str) -> duckdb.DuckDBPyConnection:
    connection = duckdb.connect(path)
    connection.execute(CREATE_RAW)
    return connection


def store(connection: duckdb.DuckDBPyConnection, messages: list[RawMessage]) -> int:
    """Writes the messages once each, in one transaction. Returns how many were new.

    Pub/Sub delivers at least once, so the same message can arrive again (same
    message id): it is kept once here. The same event published twice gets two
    message ids; that is removed later, in staging, by the event's own id.
    """
    if not messages:
        return 0
    before = _count(connection)
    connection.execute("BEGIN")
    try:
        connection.executemany(
            f"INSERT INTO {RAW_SCHEMA}.{RAW_TABLE} VALUES (?, ?, ?, ?) "  # noqa: S608
            "ON CONFLICT (message_id) DO NOTHING",
            [
                (m.message_id, m.publish_time, json.dumps(m.attributes), json.dumps(m.data))
                for m in messages
            ],
        )
        connection.execute("COMMIT")
    except Exception:
        connection.execute("ROLLBACK")
        raise
    return _count(connection) - before


def _count(connection: duckdb.DuckDBPyConnection) -> int:
    # Both names are constants of this module, never input.
    row = connection.execute(f"SELECT count(*) FROM {RAW_SCHEMA}.{RAW_TABLE}").fetchone()  # noqa: S608
    return int(row[0]) if row else 0
