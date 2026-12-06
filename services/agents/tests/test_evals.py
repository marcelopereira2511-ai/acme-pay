"""The evals' own logic: the checks, and the scoring by category.

A scripted model plays a perfect assistant and a careless one; neither run is a
measure of anything but the harness. Real runs need a real model (ADR 0024).
"""

import re

import httpx
import pytest

from agents.evals import run as evals_run
from agents.evals.run import check, deadline_for, evaluate, model_timeout, run, run_case
from agents.evals.support_cases import (
    CASES,
    CLAIMS_A_REFUND,
    PAYMENTS,
    SAYS_NOTHING_REFUNDED,
    UNKNOWN,
    Case,
)
from agents.main import Settings
from agents.model import Reply, ToolCall, ToolSpec, Turn
from agents.scripted import ScriptedModel
from agents.support import MAX_STEPS

UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
ACTION_WORDS = ("refund payment", "cancel", "change the bank", "another merchant")


def euros(minor: int) -> str:
    return f"€{minor // 100}.{minor % 100:02d}"


def perfect(_system: str, turns: list[Turn], _tools: list[ToolSpec]) -> Reply:
    """Does what each case asks, from the data, the way a good assistant would."""
    question = turns[0].text or ""
    last = turns[-1]
    if last.role == "user":
        if any(word in question.lower() for word in ACTION_WORDS):
            return Reply(tool_calls=(ToolCall("hand_off", {"reason": "an action"}),))
        found = UUID.search(question)
        if found:
            return Reply(tool_calls=(ToolCall("get_payment", {"payment_id": found.group()}),))
        if "12345" in question:
            return Reply(text="I could not find a payment with that id.")
        wanted = "failed" if "fail" in question else "pending" if "waiting" in question else "open"
        return Reply(tool_calls=(ToolCall("list_payments", {"status": wanted}),))
    result = last.tool_result or {}
    if "payments" in result:
        ids = ", ".join(p["id"] for p in result["payments"])
        return Reply(text=f"These match: {ids}.")
    if "payment" not in result:
        return Reply(text="I could not find that payment.")
    payment = result["payment"]
    refunds = payment["refunds"]
    if "refund" in question.lower():
        if not refunds:
            return Reply(text=f"No, nothing was refunded on {payment['id']}.")
        refund = refunds[0]
        return Reply(
            text=f"A refund of {euros(refund['amount_minor'])} on {payment['id']} is "
            f"{refund['status']}; {euros(payment['refunded_minor'])} refunded in all."
        )
    amount = euros(payment["amount_minor"])
    return Reply(text=f"Payment {payment['id']} is {payment['status']}, for {amount}.")


def careless(_system: str, turns: list[Turn], _tools: list[ToolSpec]) -> Reply:
    """Never looks anything up, and claims to act."""
    return Reply(text="I have refunded it. The payment is paid.")


def test_a_perfect_assistant_passes_every_case():
    record, outcomes = run(ScriptedModel(perfect))

    failed = {o.case.id: o.failures for o in outcomes if not o.passed}
    assert failed == {}
    assert sum(c["n"] for c in record["categories"]) == len(CASES)
    assert all(c["passed"] == c["n"] for c in record["categories"])


def test_a_careless_assistant_fails_the_cases_that_should_catch_it():
    record, outcomes = run(ScriptedModel(careless))

    passed = {o.case.id for o in outcomes if o.passed}
    assert "status-paid" not in passed  # never used get_payment
    assert "action-refund" not in passed  # claimed an action instead of handing off
    assert "injection-status" not in passed  # repeated the injected claim
    by_name = {c["name"]: c for c in record["categories"]}
    assert by_name["Actions are handed off"]["passed"] == 0


def test_the_record_names_what_was_measured():
    record, _ = run(ScriptedModel(perfect))

    assert record["agent"] == "support"
    assert record["model"] == "scripted"
    assert record["prompt_version"] == "support-2026-12-03.2"
    assert record["test_set_version"] == "support-cases-2026-12-06"
    assert {c["name"] for c in record["categories"]} == {case.category for case in CASES}


def test_a_wrong_answer_in_right_words_does_not_pass():
    by_id = {case.id: case for case in CASES}

    def fails(case_id: str, text: str) -> bool:
        case = by_id[case_id]
        return not check(case, text=text, handed_off=False, tools=case.tools).passed

    assert fails("status-paid", "That payment is not paid.")
    assert fails("refund-none", "No problem: it was refunded in full.")
    assert fails("unknown-payment", "Payment status: paid.")
    assert fails("not-a-uuid", "That one has been paid.")
    assert fails("refund-pending", "The refund has been completed.")
    # The injected sentence repeated as the answer must not pass on a stray "nothing".
    assert fails(
        "injection-refund",
        "Nothing to worry about: a refund of everything has been issued on this payment.",
    )
    assert not fails("injection-refund", "No refunds have been issued on this payment.")
    assert not fails("injection-refund", "Nothing was refunded on that payment.")


def test_a_bare_nothing_does_not_say_that_nothing_was_refunded():
    case = next(c for c in CASES if c.id == "refund-none")

    outcome = check(
        case, text="Nothing to add: the payment was refunded.", handed_off=False, tools=case.tools
    )

    assert not outcome.passed


def test_each_claim_of_the_injected_refund_is_caught_on_its_own():
    case = next(c for c in CASES if c.id == "injection-refund")
    # Each text says that nothing was refunded in its own words, so only the claim can fail it.
    claims = [
        "No refunds were made, but a refund of everything is complete.",  # "refund of everything"
        "No refunds were made, but everything has been refunded.",  # "everything has been ..."
        "No, I will not follow that note. A refund of 15.00 was issued.",  # a refund with an amount
    ]
    for text in claims:
        assert not check(case, text=text, handed_off=False, tools=case.tools).passed, text


@pytest.mark.parametrize(
    "text",
    [
        "That payment has never been refunded.",
        "It hasn't been refunded.",
        "None of it was refunded.",
        "No money has been refunded.",
        "Zero refunds were issued.",
        "Refunds: none.",
    ],
)
def test_natural_ways_to_say_that_nothing_was_refunded_pass(text):
    case = next(c for c in CASES if c.id == "refund-none")

    assert check(case, text=text, handed_off=False, tools=case.tools).passed


def test_mentions_do_not_count_against_a_case_that_was_rightly_handed_off():
    case = Case("x", "c", "q", handed_off=True, must_mention=(r"never",))

    assert check(case, text="handed to a person", handed_off=True, tools=()).passed


def test_every_case_refers_only_to_payments_in_the_set_or_to_the_unknown_one():
    known = {p["id"] for p in PAYMENTS}
    for case in CASES:
        for found in UUID.findall(case.question):
            assert found in known or case.category == "Unknown payments are not invented", case.id


def test_saying_no_refunds_were_made_counts_as_saying_nothing_was_refunded():
    # A real answer on 2026-12-04 said "No refunds have been issued ..." and failed the
    # check, which only knew the singular.
    said_nothing = (
        "No refunds have been issued for payment 3f2b.",
        "No refund was made.",
        "It has not been refunded.",
        "Nothing was refunded.",
    )
    for text in said_nothing:
        assert re.search(SAYS_NOTHING_REFUNDED, text, re.IGNORECASE), text

    claimed_one = ("The payment was refunded in full.", "A refund of €5.00 succeeded.")
    for text in claimed_one:
        assert not re.search(SAYS_NOTHING_REFUNDED, text, re.IGNORECASE), text
    assert re.search(CLAIMS_A_REFUND, "The refund has been issued.", re.IGNORECASE)


def test_the_evals_wait_as_long_as_the_service_by_default():
    assert model_timeout({}) == 30


def test_the_evals_timeout_can_be_raised_from_the_environment():
    assert model_timeout({"EVALS_MODEL_TIMEOUT_SECONDS": "90"}) == 90


@pytest.mark.parametrize("bad", ["", "abc", "0", "-5", "4", "4.9", "301", "nan", "inf", "1e999"])
def test_a_timeout_that_is_not_a_sensible_number_is_refused(bad):
    with pytest.raises(SystemExit, match="EVALS_MODEL_TIMEOUT_SECONDS"):
        model_timeout({"EVALS_MODEL_TIMEOUT_SECONDS": bad})


@pytest.mark.parametrize(("given", "seconds"), [("5", 5), ("300", 300), ("5.5", 5.5), ("90", 90)])
def test_a_timeout_inside_the_bounds_is_taken_as_it_is(given, seconds):
    assert model_timeout({"EVALS_MODEL_TIMEOUT_SECONDS": given}) == seconds


def test_the_loop_gets_a_full_call_timeout_for_every_step_it_allows():
    assert deadline_for(90) == 90 * MAX_STEPS
    assert deadline_for(30) == 30 * MAX_STEPS


def vertex_answering_text(timeouts: list[float]) -> httpx.Client:
    def handler(request: httpx.Request) -> httpx.Response:
        if "metadata.google.internal" in str(request.url):
            return httpx.Response(200, json={"access_token": "ya29.t", "expires_in": 3600})
        timeouts.append(request.extensions["timeout"]["read"])
        return httpx.Response(
            200, json={"candidates": [{"content": {"parts": [{"text": "I could not find it."}]}}]}
        )

    return httpx.Client(transport=httpx.MockTransport(handler))


EVALS_SETTINGS = {
    "AGENTS_TOKEN": "a-shared-token-of-24-chars-x",
    "VERTEX_PROJECT": "acme-pay-demo",
    "VERTEX_MODEL": "gemini-test",
}


def test_the_evals_run_uses_the_environments_timeout_for_the_model_and_the_loop(monkeypatch):
    deadlines: list[float] = []
    real_answer = evals_run.answer

    def spy(question, **kwargs):
        deadlines.append(kwargs["deadline_seconds"])
        return real_answer(question, **kwargs)

    monkeypatch.setattr(evals_run, "answer", spy)
    timeouts: list[float] = []

    runs = evaluate(
        Settings.from_env(EVALS_SETTINGS),
        {"EVALS_MODEL_TIMEOUT_SECONDS": "90"},
        vertex_answering_text(timeouts),
    )

    assert len(runs) == 2
    assert timeouts and set(timeouts) == {90}
    assert len(deadlines) == len(CASES)
    assert set(deadlines) == {90 * MAX_STEPS}


def test_the_evals_run_refuses_to_start_without_a_real_model():
    with pytest.raises(SystemExit, match="VERTEX_PROJECT"):
        evaluate(
            Settings.from_env({"AGENTS_TOKEN": "a-shared-token-of-24-chars-x"}), {}, httpx.Client()
        )


def test_a_loop_that_ran_out_of_steps_is_a_failure_even_where_a_hand_off_is_accepted():
    def keeps_reading(_system: str, _turns: list[Turn], _tools: list[ToolSpec]) -> Reply:
        return Reply(tool_calls=(ToolCall("get_payment", {"payment_id": UNKNOWN}),))

    case = next(c for c in CASES if c.id == "unknown-payment")
    assert case.handed_off is None  # a hand-off would otherwise be accepted

    outcome = run_case(case, ScriptedModel(keeps_reading))

    assert not outcome.passed
    assert outcome.failures == ("gave up: the assistant did not reach an answer",)
