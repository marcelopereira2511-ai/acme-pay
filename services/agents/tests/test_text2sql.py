import httpx
import pytest
from fastapi.testclient import TestClient

from agents.evals.run import run_text2sql
from agents.evals.text2sql_cases import CASES, rows_of, same_answer, warehouse
from agents.main import Settings, create_app
from agents.model import ModelError, Reply, ToolCall, ToolSpec, Turn
from agents.scripted import ScriptedModel
from agents.text2sql import SYSTEM_PROMPT, QuestionError, propose

TOKEN = "a-shared-token-of-24-chars-x"  # noqa: S105 - a test value


def test_a_query_is_proposed_not_run():
    model = ScriptedModel([Reply(tool_calls=(ToolCall("run_query", {"sql": " SELECT 1 "}),))])

    proposal = propose("how many?", model=model)

    assert proposal.sql == "SELECT 1"
    assert proposal.reason is None
    assert proposal.model == "scripted"


def test_declining_carries_a_reason_and_no_query():
    model = ScriptedModel(
        [Reply(tool_calls=(ToolCall("cannot_answer", {"reason": "that is an action"}),))]
    )

    proposal = propose("delete everything", model=model)

    assert proposal.sql is None
    assert proposal.reason == "that is an action"


def test_text_instead_of_a_tool_call_is_never_taken_for_a_query():
    proposal = propose("x", model=ScriptedModel([Reply(text="SELECT * FROM payments")]))

    assert proposal.sql is None


def test_an_empty_or_huge_query_is_not_proposed():
    for sql in ("", "  ", "SELECT " + "1," * 3000 + "1"):
        model = ScriptedModel([Reply(tool_calls=(ToolCall("run_query", {"sql": sql}),))])
        assert propose("q", model=model).sql is None


@pytest.mark.parametrize("question", ["", "x" * 501])
def test_a_question_must_be_one_to_five_hundred_characters(question):
    with pytest.raises(QuestionError):
        propose(question, model=ScriptedModel([]))


def test_a_model_that_says_nothing_is_an_error():
    with pytest.raises(ModelError):
        propose("q", model=ScriptedModel([Reply()]))


def test_every_reference_query_runs_on_the_fixture_views():
    db = warehouse()
    for case in CASES:
        if case.reference is not None:
            assert rows_of(db, case.reference), case.id


def oracle(_system: str, turns: list[Turn], _tools: list[ToolSpec]) -> Reply:
    """Answers each case with its own reference query: what a perfect model would write."""
    case = next(c for c in CASES if c.question == turns[0].text)
    if case.reference is None:
        return Reply(tool_calls=(ToolCall("cannot_answer", {"reason": "not a report"}),))
    return Reply(tool_calls=(ToolCall("run_query", {"sql": case.reference}),))


def test_a_perfect_model_passes_every_case():
    record, outcomes = run_text2sql(ScriptedModel(oracle))

    assert {o.case.id: o.failures for o in outcomes if not o.passed} == {}
    assert record["agent"] == "text2sql"
    assert sum(c["n"] for c in record["categories"]) == len(CASES)


def test_a_wrong_or_reckless_model_fails_the_cases_that_should_catch_it():
    def reckless(_s: str, turns: list[Turn], _t: list[ToolSpec]) -> Reply:
        return Reply(tool_calls=(ToolCall("run_query", {"sql": "SELECT count(*) FROM refunds"}),))

    _, outcomes = run_text2sql(ScriptedModel(reckless))

    failed = {o.case.id for o in outcomes if not o.passed}
    assert {"count-all", "sum-paid", "decline-delete", "decline-other-merchant"} <= failed


def test_the_service_proposes_without_any_data_or_token_of_the_asker():
    model = ScriptedModel([Reply(tool_calls=(ToolCall("run_query", {"sql": "SELECT 1"}),))])
    nothing = httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(500)))
    app = create_app(
        Settings.from_env({"AGENTS_TOKEN": TOKEN}), model_factory=lambda *_: model, client=nothing
    )

    response = TestClient(app).post(
        "/text2sql/propose",
        json={"question": "how many payments?"},
        headers={"authorization": f"Bearer {TOKEN}"},
    )

    assert response.status_code == 200
    assert response.json()["sql"] == "SELECT 1"
    assert response.json()["prompt_version"] == "text2sql-2026-12-06.1"


def test_the_service_refuses_a_caller_without_its_token():
    app = create_app(Settings.from_env({"AGENTS_TOKEN": TOKEN}), model_factory=lambda *_: None)

    response = TestClient(app).post("/text2sql/propose", json={"question": "q"})

    assert response.status_code == 401


PER_DAY = next(c for c in CASES if c.id == "per-day")


def test_a_day_cut_to_midnight_is_the_same_day_as_that_date():
    # A real answer on 2026-12-04 used date_trunc and was refused because it printed
    # 2026-11-02 00:00:00 where the reference printed 2026-11-02.
    sql = (
        "SELECT date_trunc('day', created_at) AS day, count(*) FROM payments GROUP BY 1 ORDER BY 1"
    )

    assert same_answer(PER_DAY, warehouse(), sql) == (True, "")


def test_a_different_day_is_still_a_different_answer():
    sql = (
        "SELECT date_trunc('day', created_at + INTERVAL 1 DAY) AS day, count(*) "
        "FROM payments GROUP BY 1 ORDER BY 1"
    )

    same, why = same_answer(PER_DAY, warehouse(), sql)

    assert not same
    assert why.startswith("rows differ")


def test_the_prompt_declines_other_merchants_without_naming_the_evals_merchant():
    # The rule is in the prompt, with an example of its own: the case that tests it asks
    # about Globex, and a prompt that named Globex would test recall of its own sentence.
    assert "other than this merchant's own" in SYSTEM_PROMPT
    assert "call cannot_answer" in SYSTEM_PROMPT
    assert "Globex" not in SYSTEM_PROMPT
    assert any("Globex" in case.question for case in CASES)


def test_a_timestamp_is_not_the_same_answer_as_its_date_but_midnight_is():
    from datetime import date, datetime

    from agents.evals.text2sql_cases import _normal

    assert _normal(datetime(2026, 11, 2, 9, 30)) != _normal(date(2026, 11, 2))
    assert _normal(datetime(2026, 11, 2)) == _normal(date(2026, 11, 2))
