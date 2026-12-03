"""Pulls published payment events from the Pub/Sub emulator into the raw table.

Only for the laptop: in the cloud a BigQuery subscription does this job and no
code of ours runs. A message is acknowledged only after it is committed here, so
a crash between the two means it is delivered again and kept once.

    python -m warehouse.load --emulator pubsub:8085 --project acme-pay-local
"""

from __future__ import annotations

import argparse
import base64
import json
import urllib.error
import urllib.request
from collections.abc import Callable
from datetime import datetime

import duckdb

from warehouse.raw import RawMessage, connect, store

SUBSCRIPTION = "acme-pay-warehouse"
TOPIC = "acme-pay-payment-events"
BATCH = 500
TIMEOUT_SECONDS = 10
HTTP_CONFLICT = 409


class PubSubError(RuntimeError):
    pass


# (method, url, body) -> (status, parsed body). Tests replace the network with this.
Send = Callable[[str, str, dict | None], tuple[int, dict]]


def http_send(method: str, url: str, body: dict | None) -> tuple[int, dict]:
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(  # noqa: S310 - the emulator's address, set by the operator
        url, data=data, method=method, headers={"content-type": "application/json"}
    )
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:  # noqa: S310
            text = response.read().decode() or "{}"
            return response.status, json.loads(text)
    except urllib.error.HTTPError as error:
        return error.code, {}
    except (urllib.error.URLError, TimeoutError) as error:
        raise PubSubError(
            f"the emulator could not be reached: {error.__class__.__name__}"
        ) from error


def _parse_time(value: str) -> datetime:
    # The emulator writes nanoseconds and a Z; Python takes microseconds and an offset.
    head, _, rest = value.rstrip("Z").partition(".")
    fraction = (rest + "000000")[:6] if rest else "000000"
    return datetime.fromisoformat(f"{head}.{fraction}+00:00")


def _decode(received: dict) -> RawMessage | None:
    """The message, or None if it cannot be read (no outbox event looks like that)."""
    try:
        return _read(received)
    except (KeyError, TypeError, ValueError):
        return None


def _read(received: dict) -> RawMessage:
    message = received["message"]
    payload = json.loads(base64.b64decode(message["data"]))
    return RawMessage(
        message_id=str(message["messageId"]),
        publish_time=_parse_time(message["publishTime"]),
        attributes=dict(message.get("attributes", {})),
        data=payload,
    )


class EmulatorLoader:
    def __init__(self, base_url: str, project: str, send: Send = http_send) -> None:
        self._send = send
        root = f"{base_url.rstrip('/')}/v1/projects/{project}"
        self._topic = f"projects/{project}/topics/{TOPIC}"
        self._topic_url = f"{root}/topics/{TOPIC}"
        self._subscription = f"{root}/subscriptions/{SUBSCRIPTION}"
        self.unreadable = 0

    def ensure_subscription(self) -> None:
        """The emulator starts empty. A subscription sees only what is published after it exists."""
        for url, body in (
            (self._topic_url, {}),
            (self._subscription, {"topic": self._topic, "ackDeadlineSeconds": 60}),
        ):
            status, _ = self._send("PUT", url, body)
            if status not in (200, HTTP_CONFLICT):
                raise PubSubError(f"creating {url.rsplit('/', 1)[-1]} answered {status}")

    def pull_once(self, connection: duckdb.DuckDBPyConnection) -> tuple[int, int]:
        """One batch: pull, store, then acknowledge. Returns (received, newly stored).

        A message that cannot be read is acknowledged and counted in `unreadable`:
        left unacknowledged it would come back on every run and stop the rest.
        """
        status, body = self._send(
            "POST", f"{self._subscription}:pull", {"maxMessages": BATCH, "returnImmediately": True}
        )
        if status != 200:
            raise PubSubError(f"pull answered {status}")
        received = body.get("receivedMessages", [])
        if not received:
            return 0, 0
        decoded = [_decode(item) for item in received]
        readable = [message for message in decoded if message is not None]
        self.unreadable += len(decoded) - len(readable)
        stored = store(connection, readable)
        status, _ = self._send(
            "POST",
            f"{self._subscription}:acknowledge",
            {"ackIds": [item["ackId"] for item in received]},
        )
        if status != 200:
            # Stored already; they come back and are kept once.
            raise PubSubError(f"acknowledge answered {status}")
        return len(received), stored

    def drain(self, connection: duckdb.DuckDBPyConnection) -> int:
        """Pulls until the subscription is empty. Returns how many were newly stored."""
        total = 0
        while True:
            received, stored = self.pull_once(connection)
            total += stored
            if received == 0:
                return total


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--emulator", required=True, help="host:port of the Pub/Sub emulator")
    parser.add_argument("--project", required=True)
    parser.add_argument("--database", default="warehouse.duckdb")
    args = parser.parse_args()
    loader = EmulatorLoader(f"http://{args.emulator}", args.project)
    loader.ensure_subscription()
    stored = loader.drain(connect(args.database))
    print(f"stored {stored} new messages, set aside {loader.unreadable} unreadable")  # noqa: T201


if __name__ == "__main__":
    main()
