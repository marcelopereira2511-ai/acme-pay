"""Synthetic outbox events, shaped exactly as the worker publishes them.

Used by the tests (and to fill an empty laptop warehouse for a look at the
report). The generator follows the payment and refund state machines the
database enforces, and keeps its own totals, so a test can compare what dbt
computes with what was actually generated. No customer data: ids and amounts.
"""

from __future__ import annotations

import random
import uuid
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta

from warehouse.raw import RawMessage

CURRENCY = "EUR"


@dataclass
class Truth:
    """What was generated, per merchant and per day, in minor units."""

    payments: int = 0
    paid: int = 0
    paid_minor: int = 0
    refunded_minor: int = 0
    by_day: dict[tuple[str, date], dict[str, int]] = field(
        default_factory=lambda: defaultdict(lambda: defaultdict(int))
    )
    final_status: dict[str, str] = field(default_factory=dict)


class _Outbox:
    """Numbers events the way the outbox does: one increasing id across everything."""

    def __init__(self, rng: random.Random) -> None:
        self._rng = rng
        self._next_id = 1
        self.messages: list[RawMessage] = []

    def publish(
        self,
        merchant: str,
        aggregate: str,
        aggregate_id: str,
        kind: str,
        at: datetime,
        payload: dict[str, object],
    ) -> None:
        envelope = {
            "id": str(self._next_id),
            "type": f"{aggregate}.{kind}",
            "merchant_id": merchant,
            "aggregate_type": aggregate,
            "aggregate_id": aggregate_id,
            "created_at": _iso(at),
            "data": payload,
        }
        self._next_id += 1
        # Across payments order is not kept, and a publish that failed is retried
        # later: now and then an event arrives hours after the ones that follow it.
        late = (
            timedelta(hours=self._rng.randint(1, 6)) if self._rng.random() < 0.1 else timedelta(0)
        )
        self._deliver(envelope, at + late)
        # Pub/Sub publishes at least once: now and then the same event goes out twice,
        # the second copy sometimes before the first.
        if self._rng.random() < 0.05:
            self._deliver(envelope, at + late - timedelta(seconds=self._rng.choice([-1, 1])))

    def _deliver(self, envelope: dict[str, object], at: datetime) -> None:
        self.messages.append(
            RawMessage(
                message_id=str(uuid.UUID(int=self._rng.getrandbits(128))),
                publish_time=at + timedelta(milliseconds=self._rng.randint(5, 900)),
                attributes={"event_id": str(envelope["id"]), "event_type": str(envelope["type"])},
                data=envelope,
            )
        )


def _iso(at: datetime) -> str:
    return at.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.") + f"{at.microsecond // 1000:03d}Z"


def generate(
    *,
    seed: int = 7,
    merchants: int = 3,
    days: int = 14,
    per_day: int = 12,
    start: date = date(2026, 11, 16),
) -> tuple[list[RawMessage], Truth]:
    # Reproducible synthetic data, not secrets: a seeded generator is the point.
    rng = random.Random(seed)  # noqa: S311
    outbox = _Outbox(rng)
    truth = Truth()
    merchant_ids = [str(uuid.UUID(int=rng.getrandbits(128))) for _ in range(merchants)]

    for day_offset in range(days):
        day = start + timedelta(days=day_offset)
        for merchant in merchant_ids:
            for _ in range(rng.randint(per_day // 2, per_day)):
                _one_payment(rng, outbox, truth, merchant, day)
    outbox.messages.sort(key=lambda m: m.publish_time)
    return outbox.messages, truth


def _one_payment(
    rng: random.Random, outbox: _Outbox, truth: Truth, merchant: str, day: date
) -> None:
    payment = str(uuid.UUID(int=rng.getrandbits(128)))
    amount = rng.randint(100, 50_000)
    at = datetime(day.year, day.month, day.day, tzinfo=UTC) + timedelta(
        seconds=rng.randint(0, 20 * 3600)
    )
    status = "created"

    def move(to: str, source: str, after: int) -> None:
        nonlocal at, status
        at = at + timedelta(seconds=after)
        outbox.publish(
            merchant,
            "payment",
            payment,
            to,
            at,
            {
                "payment_id": payment,
                "merchant_id": merchant,
                "from_status": status,
                "to_status": to,
                "amount_minor": amount,
                "currency": CURRENCY,
                "source": source,
                "occurred_at": _iso(at),
            },
        )
        status = to

    # The first event of a payment has no from_status.
    at_created = at
    outbox.publish(
        merchant,
        "payment",
        payment,
        "created",
        at,
        {
            "payment_id": payment,
            "merchant_id": merchant,
            "from_status": None,
            "to_status": "created",
            "amount_minor": amount,
            "currency": CURRENCY,
            "source": "api",
            "occurred_at": _iso(at),
        },
    )
    truth.payments += 1
    truth.by_day[(merchant, at_created.date())]["payments_created"] += 1

    move("open", "api", 1)
    roll = rng.random()
    if roll < 0.6:
        move("paid", "webhook", rng.randint(30, 900))
    elif roll < 0.75:
        move("pending", "webhook", rng.randint(30, 900))
        if rng.random() < 0.7:
            move("paid", "webhook", rng.randint(3600, 3 * 86_400))
        else:
            move("failed", "webhook", rng.randint(3600, 3 * 86_400))
    else:
        move("expired", "webhook", 1800)
    truth.final_status[payment] = status

    if status != "paid":
        return
    truth.paid += 1
    truth.paid_minor += amount
    truth.by_day[(merchant, at.date())]["payments_paid"] += 1
    truth.by_day[(merchant, at.date())]["paid_minor"] += amount
    if rng.random() < 0.2:
        _one_refund(rng, outbox, truth, merchant, payment, amount, at)


def _one_refund(
    rng: random.Random,
    outbox: _Outbox,
    truth: Truth,
    merchant: str,
    payment: str,
    paid: int,
    paid_at: datetime,
) -> None:
    refund = str(uuid.UUID(int=rng.getrandbits(128)))
    amount = paid if rng.random() < 0.5 else rng.randint(1, paid)
    at = paid_at + timedelta(seconds=rng.randint(600, 5 * 86_400))
    for status in ("created", "pending", rng.choice(["succeeded", "succeeded", "failed"])):
        outbox.publish(
            merchant,
            "refund",
            refund,
            status,
            at,
            {
                "refund_id": refund,
                "payment_id": payment,
                "merchant_id": merchant,
                "status": status,
                "amount_minor": amount,
                "currency": CURRENCY,
                "occurred_at": _iso(at),
            },
        )
        at = at + timedelta(seconds=rng.randint(5, 600))
        last = status
    if last == "succeeded":
        truth.refunded_minor += amount
        # Counted on the day the success was recorded (the event's own time).
        truth.by_day[(merchant, _event_day(outbox, refund))]["refunded_minor"] += amount


def _event_day(outbox: _Outbox, refund: str) -> date:
    for message in reversed(outbox.messages):
        data = message.data
        if data["aggregate_id"] == refund and data["type"] == "refund.succeeded":
            return datetime.fromisoformat(str(data["created_at"]).replace("Z", "+00:00")).date()
    raise AssertionError("the refund's success was not published")


def main() -> None:
    """Fills a warehouse with synthetic events, for a look at the report on the laptop."""
    import argparse

    from warehouse.raw import connect, store

    parser = argparse.ArgumentParser(description=main.__doc__)
    parser.add_argument("--database", default="warehouse.duckdb")
    parser.add_argument("--days", type=int, default=30)
    args = parser.parse_args()
    messages, _ = generate(days=args.days)
    print(f"stored {store(connect(args.database), messages)} synthetic messages")  # noqa: T201


if __name__ == "__main__":
    main()
