"""Where the support agent reads payments: the API, as the person asking.

The agent has no access of its own. Every read goes to the API with the person's own
token and merchant, so it sees exactly what that person may see in the dashboard,
through the same row-level security (ADR 0024). The tests and the evals use a fixed
set of payments instead (FixturePayments).
"""

from __future__ import annotations

import re
from typing import Any, Protocol

import httpx

UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
# The dashboard shows a payment as the first eight characters of its id, so that is how a
# person quotes one. It is looked up among the newest payments only (SEARCH_DEPTH).
SHORT_ID = re.compile(r"[0-9a-f]{8}")
PAYMENT_STATUSES = ("created", "open", "pending", "paid", "failed", "expired")
MAX_LIST = 20
# How many of the newest payments a search by status looks through (the API's page size).
SEARCH_DEPTH = 100
TIMEOUT_SECONDS = 10

# What the agent is shown of a payment. Not the checkout address, not the provider's
# ids, not the ledger: nothing it needs to answer, and less to leak.
PAYMENT_FIELDS = ("id", "status", "amount_minor", "currency", "description", "created_at")
EVENT_FIELDS = ("from_status", "to_status", "source", "occurred_at")
REFUND_FIELDS = ("id", "status", "amount_minor", "currency", "reason", "created_at")


class DataError(RuntimeError):
    """The data could not be read. The agent tells the model so, in fixed words."""


class NotAllowedError(DataError):
    """The API refused the person's token or merchant."""


def shape_payment(payment: dict[str, Any], *, detail: bool) -> dict[str, Any]:
    shaped = {key: payment.get(key) for key in PAYMENT_FIELDS}
    if detail:
        shaped["refunded_minor"] = payment.get("refunded_minor", 0)
        shaped["history"] = [
            {key: event.get(key) for key in EVENT_FIELDS} for event in payment.get("events", [])
        ]
        shaped["refunds"] = [
            {key: refund.get(key) for key in REFUND_FIELDS} for refund in payment.get("refunds", [])
        ]
    return shaped


def short_id_of(text: str) -> str | None:
    """The eight characters a person quotes, or None when the text is something else."""
    candidate = text.strip().lower().rstrip("….").strip()
    return candidate if SHORT_ID.fullmatch(candidate) else None


def unique_match(ids: list[str], short_id: str) -> str | None:
    """The one full id that starts with the short one. Two matches resolve to neither."""
    matches = [found for found in ids if found.startswith(short_id)]
    return matches[0] if len(matches) == 1 else None


class Payments(Protocol):
    def get(self, payment_id: str) -> dict[str, Any] | None: ...

    def recent(self, status: str | None, limit: int) -> list[dict[str, Any]]: ...

    @property
    def searched(self) -> int:
        """How many of the newest payments the last `recent` looked through."""
        ...


class ApiPayments:
    def __init__(
        self, *, api_url: str, user_token: str, merchant_id: str, client: httpx.Client
    ) -> None:
        self._base = f"{api_url.rstrip('/')}/v1"
        self._headers = {"authorization": f"Bearer {user_token}", "x-merchant-id": merchant_id}
        self._client = client
        self.searched = 0

    def _get(self, path: str, params: dict[str, Any] | None = None) -> httpx.Response:
        try:
            return self._client.get(
                f"{self._base}{path}", params=params, headers=self._headers, timeout=TIMEOUT_SECONDS
            )
        except httpx.HTTPError as error:
            raise DataError("the payments could not be read") from error

    def check_access(self) -> None:
        """One cheap read as the person, before any model is asked anything."""
        response = self._get("/payments", {"limit": 1})
        if response.status_code in (
            httpx.codes.UNAUTHORIZED,
            httpx.codes.FORBIDDEN,
            httpx.codes.NOT_FOUND,
        ):
            raise NotAllowedError("the person may not read this merchant's payments")
        if response.status_code != httpx.codes.OK:
            raise DataError(f"the payments could not be read ({response.status_code})")

    def get(self, payment_id: str) -> dict[str, Any] | None:
        short_id = short_id_of(payment_id)
        if short_id is not None:
            response = self._get("/payments", {"limit": SEARCH_DEPTH})
            if response.status_code != httpx.codes.OK:
                raise DataError(f"the payments could not be read ({response.status_code})")
            ids = [str(row.get("id")) for row in response.json()["data"]]
            payment_id = unique_match(ids, short_id) or ""
        # Checked here too: the id becomes part of a URL path, whoever it came from.
        if not UUID.fullmatch(payment_id):
            return None
        response = self._get(f"/payments/{payment_id}")
        if response.status_code == httpx.codes.NOT_FOUND:
            return None
        if response.status_code != httpx.codes.OK:
            raise DataError(f"the payment could not be read ({response.status_code})")
        return shape_payment(response.json()["data"], detail=True)

    def recent(self, status: str | None, limit: int) -> list[dict[str, Any]]:
        # The API pages newest first and has no status filter: the newest page is filtered.
        response = self._get("/payments", {"limit": SEARCH_DEPTH if status else limit})
        if response.status_code != httpx.codes.OK:
            raise DataError(f"the payments could not be read ({response.status_code})")
        rows = response.json()["data"]
        self.searched = len(rows)
        if status is not None:
            rows = [row for row in rows if row.get("status") == status]
        return [shape_payment(row, detail=False) for row in rows[:limit]]


class FixturePayments:
    """A fixed set of payments, already in the API's detail shape."""

    def __init__(self, payments: list[dict[str, Any]]) -> None:
        self._payments = payments
        self.searched = 0

    def get(self, payment_id: str) -> dict[str, Any] | None:
        short_id = short_id_of(payment_id)
        if short_id is not None:
            payment_id = unique_match([str(p["id"]) for p in self._payments], short_id) or ""
        for payment in self._payments:
            if payment["id"] == payment_id:
                return shape_payment(payment, detail=True)
        return None

    def recent(self, status: str | None, limit: int) -> list[dict[str, Any]]:
        rows = sorted(self._payments, key=lambda p: str(p["created_at"]), reverse=True)
        rows = rows[:SEARCH_DEPTH]
        self.searched = len(rows)
        if status is not None:
            rows = [row for row in rows if row["status"] == status]
        return [shape_payment(row, detail=False) for row in rows[:limit]]
