import base64
import json

import pytest

from warehouse.load import EmulatorLoader, PubSubError
from warehouse.raw import connect


def message(message_id: str, event_id: str) -> dict:
    envelope = {"id": event_id, "type": "payment.paid", "aggregate_type": "payment"}
    return {
        "ackId": f"ack-{message_id}",
        "message": {
            "messageId": message_id,
            "publishTime": "2026-12-03T10:00:00.123456789Z",
            "attributes": {"event_id": event_id},
            "data": base64.b64encode(json.dumps(envelope).encode()).decode(),
        },
    }


class FakeEmulator:
    """Hands out batches of messages and records every call."""

    def __init__(self, batches: list[list[dict]], ack_status: int = 200) -> None:
        self.batches = batches
        self.ack_status = ack_status
        self.calls: list[tuple[str, str]] = []
        self.acked: list[str] = []

    def __call__(self, method: str, url: str, body: dict | None) -> tuple[int, dict]:
        self.calls.append((method, url.rsplit("/", 1)[-1]))
        if url.endswith(":pull"):
            return 200, {"receivedMessages": self.batches.pop(0) if self.batches else []}
        if url.endswith(":acknowledge"):
            self.acked.extend(body["ackIds"] if body else [])
            return self.ack_status, {}
        return 200, {}


@pytest.fixture
def database():
    return connect(":memory:")


def rows(database) -> list[tuple]:
    return database.execute(
        "SELECT message_id, json_extract_string(data, '$.id') FROM raw.payment_events ORDER BY 1"
    ).fetchall()


def test_stores_every_message_then_acknowledges_it(database):
    emulator = FakeEmulator([[message("m1", "1"), message("m2", "2")]])

    stored = EmulatorLoader("http://pubsub:8085", "acme-pay-local", emulator).drain(database)

    assert stored == 2
    assert rows(database) == [("m1", "1"), ("m2", "2")]
    assert emulator.acked == ["ack-m1", "ack-m2"]


def test_a_message_delivered_again_is_kept_once(database):
    emulator = FakeEmulator([[message("m1", "1")], [message("m1", "1")]])

    stored = EmulatorLoader("http://pubsub:8085", "p", emulator).drain(database)

    assert stored == 1
    assert rows(database) == [("m1", "1")]
    # Acknowledged both times, so the emulator stops redelivering it.
    assert emulator.acked == ["ack-m1", "ack-m1"]


def test_a_failed_acknowledge_is_an_error_after_the_rows_are_safe(database):
    emulator = FakeEmulator([[message("m1", "1")]], ack_status=503)

    with pytest.raises(PubSubError, match="acknowledge answered 503"):
        EmulatorLoader("http://pubsub:8085", "p", emulator).drain(database)

    assert rows(database) == [("m1", "1")]


def test_the_time_keeps_its_microseconds_and_is_utc(database):
    emulator = FakeEmulator([[message("m1", "1")]])

    EmulatorLoader("http://pubsub:8085", "p", emulator).drain(database)

    (published,) = database.execute("SELECT publish_time FROM raw.payment_events").fetchone()
    assert published.isoformat().startswith("2026-12-03T10:00:00.123456")


def test_an_unreadable_message_is_set_aside_and_does_not_stop_the_rest(database):
    broken = {"ackId": "ack-bad", "message": {"messageId": "bad", "data": "not base64 json"}}
    emulator = FakeEmulator([[broken, message("m1", "1")]])
    loader = EmulatorLoader("http://pubsub:8085", "p", emulator)

    assert loader.drain(database) == 1
    assert loader.unreadable == 1
    assert rows(database) == [("m1", "1")]
    assert emulator.acked == ["ack-bad", "ack-m1"]


def test_an_emulator_that_is_not_up_is_a_pubsub_error():
    from warehouse.load import http_send

    with pytest.raises(PubSubError, match="could not be reached"):
        http_send("PUT", "http://127.0.0.1:9/v1/projects/p/topics/t", {})


def test_creates_the_topic_and_subscription_and_accepts_that_they_exist():
    calls: list[tuple[str, str]] = []

    def send(method: str, url: str, body: dict | None) -> tuple[int, dict]:
        calls.append((method, url.rsplit("/", 1)[-1]))
        return 409, {}

    EmulatorLoader("http://pubsub:8085", "acme-pay-local", send).ensure_subscription()

    assert calls == [("PUT", "acme-pay-payment-events"), ("PUT", "acme-pay-warehouse")]


def test_a_refused_subscription_is_an_error():
    def send(method: str, url: str, body: dict | None) -> tuple[int, dict]:
        return 500, {}

    with pytest.raises(PubSubError, match="answered 500"):
        EmulatorLoader("http://pubsub:8085", "p", send).ensure_subscription()
