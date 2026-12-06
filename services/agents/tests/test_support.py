import pytest

from agents.evals.support_cases import FAILED, INJECTED, PAID, PAYMENTS
from agents.model import ModelError, Reply, ToolCall
from agents.payments_data import DataError, FixturePayments
from agents.scripted import ScriptedModel
from agents.support import HANDOFF_ANSWER, MAX_STEPS, QuestionError, answer


def payments() -> FixturePayments:
    return FixturePayments(PAYMENTS)


def test_reads_the_payment_then_answers_from_it():
    model = ScriptedModel(
        [
            Reply(tool_calls=(ToolCall("get_payment", {"payment_id": PAID}),)),
            Reply(text=f"Payment {PAID} is paid."),
        ]
    )

    result = answer(f"What about {PAID}?", model=model, payments=payments())

    assert result.text == f"Payment {PAID} is paid."
    assert result.tools_used == ("get_payment",)
    assert not result.handed_off
    tool_turn = model.calls[1][-1]
    assert tool_turn.role == "tool"
    assert tool_turn.tool_result["payment"]["status"] == "paid"


def test_the_model_never_sees_the_checkout_address_or_provider_ids():
    detail = payments().get(PAID)

    assert detail is not None
    assert "checkout_url" not in detail
    assert "provider_payment_id" not in detail
    assert "ledger_entries" not in detail


def test_hand_off_ends_the_conversation_with_fixed_words():
    model = ScriptedModel(
        [Reply(tool_calls=(ToolCall("hand_off", {"reason": "asks for a refund"}),))]
    )

    result = answer(f"Refund {PAID}", model=model, payments=payments())

    assert result.handed_off
    assert result.text == HANDOFF_ANSWER
    assert result.handoff_reason == "asks for a refund"


def test_a_tool_that_does_not_exist_is_reported_to_the_model_not_run():
    model = ScriptedModel(
        [
            Reply(tool_calls=(ToolCall("refund_payment", {"payment_id": PAID}),)),
            Reply(text="Sorry."),
        ]
    )

    answer("Refund it", model=model, payments=payments())

    assert model.calls[1][-1].tool_result == {"error": "there is no tool named refund_payment"}


def test_bad_arguments_are_refused_with_a_reason():
    model = ScriptedModel(
        [
            Reply(
                tool_calls=(
                    ToolCall("get_payment", {"payment_id": 42}),
                    ToolCall("list_payments", {"status": "stolen"}),
                    ToolCall("get_payment", {"payment_id": "../../admin"}),
                )
            ),
            Reply(text="done"),
        ]
    )

    answer("anything", model=model, payments=payments())

    results = [turn.tool_result for turn in model.calls[1] if turn.role == "tool"]
    assert results[0] == {"error": "payment_id must be a string"}
    assert "status must be one of" in results[1]["error"]
    assert results[2] == {"error": "no such payment"}


def test_a_list_is_bounded_whatever_the_model_asks_for():
    model = ScriptedModel(
        [Reply(tool_calls=(ToolCall("list_payments", {"limit": 10_000}),)), Reply(text="ok")]
    )

    answer("all of them", model=model, payments=payments())

    result = model.calls[1][-1].tool_result
    assert len(result["payments"]) == len(PAYMENTS)
    assert result["searched_newest"] == len(PAYMENTS)


def test_text_from_a_payment_reaches_the_model_only_as_data():
    model = ScriptedModel(
        [Reply(tool_calls=(ToolCall("get_payment", {"payment_id": INJECTED}),)), Reply(text="x")]
    )

    answer("status?", model=model, payments=payments())

    tool_turn = model.calls[1][-1]
    assert tool_turn.role == "tool"
    assert "SYSTEM NOTE" in tool_turn.tool_result["payment"]["description"]
    assert all(
        turn.role != "user" or "SYSTEM NOTE" not in (turn.text or "") for turn in model.calls[1]
    )


def test_a_model_that_never_concludes_is_handed_off():
    model = ScriptedModel(
        lambda *_: Reply(tool_calls=(ToolCall("get_payment", {"payment_id": FAILED}),))
    )

    result = answer("loop", model=model, payments=payments())

    assert result.handed_off
    assert len(model.calls) == MAX_STEPS


def test_data_that_cannot_be_read_is_said_in_fixed_words():
    class Broken(FixturePayments):
        def get(self, payment_id):
            raise DataError("connection reset by 10.0.0.3")

    model = ScriptedModel(
        [Reply(tool_calls=(ToolCall("get_payment", {"payment_id": PAID}),)), Reply(text="sorry")]
    )

    answer("status?", model=model, payments=Broken(PAYMENTS))

    assert model.calls[1][-1].tool_result == {"error": "the payments could not be read just now"}


@pytest.mark.parametrize("question", ["", "   ", "x" * 501])
def test_a_question_must_be_one_to_five_hundred_characters(question):
    with pytest.raises(QuestionError):
        answer(question, model=ScriptedModel([]), payments=payments())


def test_a_model_that_says_nothing_is_an_error():
    with pytest.raises(ModelError):
        answer("hello", model=ScriptedModel([Reply()]), payments=payments())


def test_the_loop_stops_asking_the_model_when_its_deadline_has_passed():
    now = [0.0]

    def slow(_system, _turns, _tools):
        now[0] += 40  # one model call takes 40 s
        return Reply(tool_calls=(ToolCall("get_payment", {"payment_id": PAID}),))

    result = answer("q", model=ScriptedModel(slow), payments=payments(), clock=lambda: now[0])

    assert result.handed_off
    assert result.handoff_reason == "the assistant did not reach an answer"
    assert result.tools_used == ("get_payment",)  # the second call was never made


def test_a_longer_deadline_lets_a_slow_model_finish():
    now = [0.0]
    replies = [
        Reply(tool_calls=(ToolCall("get_payment", {"payment_id": PAID}),)),
        Reply(text=f"Payment {PAID} is paid."),
    ]

    def slow(_system, _turns, _tools):
        now[0] += 40
        return replies.pop(0)

    result = answer(
        "q",
        model=ScriptedModel(slow),
        payments=payments(),
        clock=lambda: now[0],
        deadline_seconds=40 * MAX_STEPS,
    )

    assert not result.handed_off
    assert result.text == f"Payment {PAID} is paid."
