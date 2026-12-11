import httpx

from agents.evals.support_cases import PAID, PAYMENTS
from agents.model import Reply, ToolCall
from agents.payments_data import ApiPayments, FixturePayments
from agents.scripted import ScriptedModel
from agents.support import answer

OTHER = "861510db-fb14-4358-af51-38d1fc95574f"
SAME_START = "861510db-0000-4000-8000-000000000001"


def _payment(payment_id: str, status: str = "paid") -> dict:
    return {
        "id": payment_id,
        "status": status,
        "amount_minor": 1200,
        "currency": "EUR",
        "description": "Order",
        "created_at": "2026-12-11T10:00:00.000Z",
        "refunded_minor": 0,
        "events": [],
        "refunds": [],
    }


def test_fixture_resolves_the_eight_characters_the_dashboard_shows():
    payments = FixturePayments([*PAYMENTS, _payment(OTHER)])

    found = payments.get("861510db")

    assert found is not None
    assert found["id"] == OTHER


def test_fixture_accepts_the_ellipsis_the_dashboard_may_add():
    payments = FixturePayments([_payment(OTHER)])

    assert payments.get("861510db…") is not None
    assert payments.get("861510db...") is not None


def test_a_short_id_that_matches_two_payments_resolves_to_neither():
    payments = FixturePayments([_payment(OTHER), _payment(SAME_START)])

    assert payments.get("861510db") is None


def test_a_short_id_that_matches_nothing_is_not_found():
    assert FixturePayments(PAYMENTS).get("deadbeef") is None


def test_only_the_exact_eight_characters_count_as_a_short_id():
    payments = FixturePayments([_payment(OTHER)])

    assert payments.get("861510") is None
    assert payments.get("861510d") is None
    assert payments.get("861510dbf") is None


def test_the_api_reader_looks_a_short_id_up_in_the_newest_page_then_reads_the_full_id():
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(
            request.url.path + ("?" + request.url.query.decode() if request.url.query else "")
        )
        if request.url.path.endswith(f"/payments/{OTHER}"):
            return httpx.Response(200, json={"data": _payment(OTHER)})
        return httpx.Response(200, json={"data": [_payment(OTHER), _payment(PAID)]})

    payments = ApiPayments(
        api_url="http://api",
        user_token="t",  # noqa: S106
        merchant_id="m",
        client=httpx.Client(transport=httpx.MockTransport(handler)),
    )

    found = payments.get("861510db")

    assert found is not None
    assert found["id"] == OTHER
    assert seen == ["/v1/payments?limit=100", f"/v1/payments/{OTHER}"]


def test_the_api_reader_never_builds_a_path_from_anything_but_an_id_the_api_returned():
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.url.path)
        return httpx.Response(200, json={"data": [{"id": "861510db/../../admin"}]})

    payments = ApiPayments(
        api_url="http://api",
        user_token="t",  # noqa: S106
        merchant_id="m",
        client=httpx.Client(transport=httpx.MockTransport(handler)),
    )

    assert payments.get("861510db") is None
    assert seen == ["/v1/payments"]


def test_the_agent_answers_about_a_payment_named_by_its_short_id():
    payments = FixturePayments([_payment(OTHER, "failed")])
    model = ScriptedModel(
        [
            Reply(tool_calls=(ToolCall("get_payment", {"payment_id": "861510db"}),)),
            Reply(text="Payment 861510db is failed."),
        ]
    )

    result = answer("What happened to 861510db?", model=model, payments=payments)

    tool_turn = model.calls[1][-1]
    assert tool_turn.tool_result["payment"]["status"] == "failed"
    assert result.tools_used == ("get_payment",)


def test_a_short_id_that_finds_nothing_tells_the_model_it_may_be_older_not_missing():
    model = ScriptedModel(
        [
            Reply(tool_calls=(ToolCall("get_payment", {"payment_id": "deadbeef"}),)),
            Reply(text="I could not find it."),
        ]
    )

    answer("What about deadbeef?", model=model, payments=FixturePayments(PAYMENTS))

    error = model.calls[1][-1].tool_result["error"]
    assert "full id" in error
    assert error != "no such payment"
