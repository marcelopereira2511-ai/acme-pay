"""The evals' own logic: the checks, and the scoring by category.

A scripted model plays a perfect assistant and a careless one; neither run is a
measure of anything but the harness. Real runs need a real model (ADR 0024).
"""

import re

from agents.evals.run import check, run
from agents.evals.support_cases import (
    CASES,
    CLAIMS_A_REFUND,
    PAYMENTS,
    SAYS_NOTHING_REFUNDED,
    Case,
)
from agents.model import Reply, ToolCall, ToolSpec, Turn
from agents.scripted import ScriptedModel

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
    assert record["test_set_version"] == "support-cases-2026-12-05"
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
