import json
import logging

import httpx
import pytest

from agents.model import ModelError, ToolCall, ToolSpec, Turn, Usage
from agents.vertex import (
    MAX_OUTPUT_TOKENS,
    VertexGemini,
    configure_usage_log,
    metadata_token,
    usage_log,
)

TOOLS = [ToolSpec("get_payment", "One payment.", {"type": "object", "properties": {}})]


def gemini(handler) -> tuple[VertexGemini, list[httpx.Request]]:
    seen: list[httpx.Request] = []

    def record(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return handler(request)

    client = httpx.Client(transport=httpx.MockTransport(record))
    model = VertexGemini(
        project="acme-pay-demo",
        region="europe-west4",
        model="gemini-test",
        token=lambda: "ya29.token",
        client=client,
    )
    return model, seen


def test_sends_the_conversation_and_tools_in_vertex_shape():
    model, seen = gemini(
        lambda _: httpx.Response(
            200, json={"candidates": [{"content": {"parts": [{"text": "It is paid."}]}}]}
        )
    )
    turns = [
        Turn(role="user", text="status?"),
        Turn(role="model", tool_calls=(ToolCall("get_payment", {"payment_id": "p1"}),)),
        Turn(role="tool", tool_name="get_payment", tool_result={"payment": {"status": "paid"}}),
    ]

    reply = model.reply("be brief", turns, TOOLS)

    assert reply.text == "It is paid."
    request = seen[0]
    assert str(request.url) == (
        "https://europe-west4-aiplatform.googleapis.com/v1/projects/acme-pay-demo/locations/"
        "europe-west4/publishers/google/models/gemini-test:generateContent"
    )
    assert request.headers["authorization"] == "Bearer ya29.token"
    body = json.loads(request.content)
    assert body["systemInstruction"] == {"parts": [{"text": "be brief"}]}
    assert body["generationConfig"] == {"temperature": 0, "maxOutputTokens": MAX_OUTPUT_TOKENS}
    assert body["tools"][0]["functionDeclarations"][0]["name"] == "get_payment"
    assert body["contents"] == [
        {"role": "user", "parts": [{"text": "status?"}]},
        {
            "role": "model",
            "parts": [{"functionCall": {"name": "get_payment", "args": {"payment_id": "p1"}}}],
        },
        {
            "role": "user",
            "parts": [
                {
                    "functionResponse": {
                        "name": "get_payment",
                        "response": {"payment": {"status": "paid"}},
                    }
                }
            ],
        },
    ]


def test_the_responses_to_one_turns_calls_go_back_as_one_content_in_order():
    model, seen = gemini(
        lambda _: httpx.Response(
            200, json={"candidates": [{"content": {"parts": [{"text": "ok"}]}}]}
        )
    )
    turns = [
        Turn(role="user", text="compare"),
        Turn(
            role="model",
            tool_calls=(
                ToolCall("get_payment", {"payment_id": "a"}),
                ToolCall("get_payment", {"payment_id": "b"}),
            ),
        ),
        Turn(role="tool", tool_name="get_payment", tool_result={"payment": {"id": "a"}}),
        Turn(role="tool", tool_name="get_payment", tool_result={"payment": {"id": "b"}}),
    ]

    model.reply("s", turns, TOOLS)

    contents = json.loads(seen[0].content)["contents"]
    assert len(contents) == 3
    responses = contents[2]["parts"]
    assert [part["functionResponse"]["response"]["payment"]["id"] for part in responses] == [
        "a",
        "b",
    ]


def test_reads_tool_calls_from_the_answer():
    model, _ = gemini(
        lambda _: httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {"functionCall": {"name": "hand_off", "args": {"reason": "x"}}}
                            ]
                        }
                    }
                ]
            },
        )
    )

    reply = model.reply("s", [Turn(role="user", text="q")], TOOLS)

    assert reply.text is None
    assert reply.tool_calls == (ToolCall("hand_off", {"reason": "x"}),)


def test_keeps_the_thought_signature_of_a_tool_call():
    model, _ = gemini(
        lambda _: httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "functionCall": {"name": "hand_off", "args": {"reason": "x"}},
                                    "thoughtSignature": "c2lnbmF0dXJl",
                                }
                            ]
                        }
                    }
                ]
            },
        )
    )

    reply = model.reply("s", [Turn(role="user", text="q")], TOOLS)

    assert reply.tool_calls == (ToolCall("hand_off", {"reason": "x"}, signature="c2lnbmF0dXJl"),)


def test_sends_a_tool_calls_thought_signature_back_with_the_call():
    # Gemini 3 answers 400 ("missing a thought_signature") if the call comes back without it.
    model, seen = gemini(
        lambda _: httpx.Response(
            200, json={"candidates": [{"content": {"parts": [{"text": "ok"}]}}]}
        )
    )
    turns = [
        Turn(role="user", text="status?"),
        Turn(
            role="model",
            tool_calls=(
                ToolCall("get_payment", {"payment_id": "p1"}, signature="c2lnbmF0dXJl"),
                ToolCall("get_payment", {"payment_id": "p2"}),
            ),
        ),
        Turn(role="tool", tool_name="get_payment", tool_result={"payment": {"id": "p1"}}),
        Turn(role="tool", tool_name="get_payment", tool_result={"payment": {"id": "p2"}}),
    ]

    model.reply("s", turns, TOOLS)

    parts = json.loads(seen[0].content)["contents"][1]["parts"]
    assert parts == [
        {
            "functionCall": {"name": "get_payment", "args": {"payment_id": "p1"}},
            "thoughtSignature": "c2lnbmF0dXJl",
        },
        {"functionCall": {"name": "get_payment", "args": {"payment_id": "p2"}}},
    ]


@pytest.mark.parametrize(
    ("response", "message"),
    [
        (
            httpx.Response(429, json={"error": {"message": "quota, and the request echoed"}}),
            "answered 429",
        ),
        (httpx.Response(200, json={"candidates": []}), "no candidate"),
        (httpx.Response(200, json={"candidates": [{"content": {"parts": []}}]}), "neither text"),
    ],
)
def test_a_failure_is_a_model_error_that_carries_no_body(response, message):
    model, _ = gemini(lambda _: response)

    with pytest.raises(ModelError, match=message) as raised:
        model.reply("s", [Turn(role="user", text="q")], TOOLS)

    assert "echoed" not in str(raised.value)


def test_the_access_token_is_asked_of_the_metadata_server_once():
    calls: list[httpx.Request] = []

    def server(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(200, json={"access_token": "ya29.a", "expires_in": 3600})

    token = metadata_token(httpx.Client(transport=httpx.MockTransport(server)))

    assert token() == "ya29.a"
    assert token() == "ya29.a"
    assert len(calls) == 1
    assert calls[0].headers["metadata-flavor"] == "Google"


def test_waits_thirty_seconds_unless_told_otherwise():
    model, seen = gemini(
        lambda _: httpx.Response(
            200, json={"candidates": [{"content": {"parts": [{"text": "ok"}]}}]}
        )
    )

    model.reply("s", [Turn(role="user", text="q")], [])

    assert seen[0].extensions["timeout"]["read"] == 30


def test_waits_as_long_as_it_was_given():
    seen: list[httpx.Request] = []

    def record(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "ok"}]}}]})

    model = VertexGemini(
        project="acme-pay-demo",
        region="europe-west4",
        model="gemini-test",
        token=lambda: "ya29.token",
        client=httpx.Client(transport=httpx.MockTransport(record)),
        timeout_seconds=90,
    )

    model.reply("s", [Turn(role="user", text="q")], [])

    assert seen[0].extensions["timeout"]["read"] == 90


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(200, content=b"<html>not json</html>"),
        httpx.Response(200, json={"candidates": [{"content": {"parts": [{"functionCall": {}}]}}]}),
        httpx.Response(200, json={"candidates": ["not an object"]}),
        httpx.Response(200, json=["not", "an", "object"]),
    ],
)
def test_a_200_in_an_unexpected_shape_is_a_model_error_not_a_crash(response):
    model, _ = gemini(lambda _: response)

    with pytest.raises(ModelError, match="expected shape"):
        model.reply("s", [Turn(role="user", text="q")], [])


def test_a_signature_travels_through_the_whole_loop_and_back_to_the_model():
    """The regression the first live run hit: Gemini 3 answers 400 if a tool call comes back
    without its thought signature. This goes through `answer()`, not just the mapping."""
    from agents.evals.support_cases import PAID, PAYMENTS
    from agents.payments_data import FixturePayments
    from agents.support import answer

    replies = [
        {
            "candidates": [
                {
                    "content": {
                        "parts": [
                            {
                                "functionCall": {
                                    "name": "get_payment",
                                    "args": {"payment_id": PAID},
                                },
                                "thoughtSignature": "sig-from-vertex",
                            }
                        ]
                    }
                }
            ]
        },
        {"candidates": [{"content": {"parts": [{"text": f"Payment {PAID} is paid."}]}}]},
    ]
    model, seen = gemini(lambda _: httpx.Response(200, json=replies.pop(0)))

    result = answer("status?", model=model, payments=FixturePayments(PAYMENTS))

    assert result.text == f"Payment {PAID} is paid."
    second = json.loads(seen[1].content)
    call_part = next(
        part
        for content in second["contents"]
        for part in content["parts"]
        if "functionCall" in part
    )
    assert call_part["thoughtSignature"] == "sig-from-vertex"


# R1 of the final audit (ADR 0046): what one call to the model can cost has a ceiling, and what it
# did cost is written down, as numbers only.


def test_every_call_has_a_ceiling_on_how_much_the_model_may_write():
    model, seen = gemini(
        lambda _: httpx.Response(
            200, json={"candidates": [{"content": {"parts": [{"text": "ok"}]}}]}
        )
    )

    model.reply("system", [Turn(role="user", text="hi")], TOOLS)

    # Reasoning is paid as output too, and counts against this limit.
    assert json.loads(seen[0].content)["generationConfig"]["maxOutputTokens"] == MAX_OUTPUT_TOKENS
    assert 0 < MAX_OUTPUT_TOKENS <= 8192


def test_an_answer_cut_at_the_ceiling_is_a_model_error_and_not_a_half_answer():
    cut = {
        "candidates": [
            {
                "finishReason": "MAX_TOKENS",
                "content": {"parts": [{"text": "SELECT count(*) FROM pay"}]},
            }
        ]
    }
    model, _ = gemini(lambda _: httpx.Response(200, json=cut))

    with pytest.raises(ModelError) as error:
        model.reply("system", [Turn(role="user", text="hi")], TOOLS)

    # The half-written text is not quoted: it could be a half-written query.
    assert "SELECT" not in str(error.value)
    assert "limit" in str(error.value)


def test_reads_the_tokens_the_call_was_charged_for():
    body = {
        "candidates": [{"finishReason": "STOP", "content": {"parts": [{"text": "It is paid."}]}}],
        "usageMetadata": {
            "promptTokenCount": 120,
            "candidatesTokenCount": 30,
            "thoughtsTokenCount": 200,
            "totalTokenCount": 350,
        },
    }
    model, _ = gemini(lambda _: httpx.Response(200, json=body))

    reply = model.reply("system", [Turn(role="user", text="hi")], TOOLS)

    assert reply.usage == Usage(
        prompt_tokens=120, output_tokens=30, thought_tokens=200, total_tokens=350
    )


def test_writes_down_the_tokens_of_each_call_and_nothing_that_was_said(caplog):
    caplog.set_level(logging.INFO, logger="agents.usage")
    body = {
        "candidates": [{"content": {"parts": [{"text": "Your secret answer."}]}}],
        "usageMetadata": {
            "promptTokenCount": 7,
            "candidatesTokenCount": 3,
            "thoughtsTokenCount": 5,
            "totalTokenCount": 15,
        },
    }
    model, _ = gemini(lambda _: httpx.Response(200, json=body))

    model.reply("system secret", [Turn(role="user", text="my private question")], TOOLS)

    lines = [record.getMessage() for record in caplog.records if record.name == "agents.usage"]
    assert len(lines) == 1
    assert json.loads(lines[0]) == {
        "event": "model_usage",
        "model": "gemini-test",
        "prompt_tokens": 7,
        "output_tokens": 3,
        "thought_tokens": 5,
        "total_tokens": 15,
    }
    for text in ("secret", "private question", "Your secret answer"):
        assert text not in lines[0]


def test_an_answer_without_a_usage_report_is_still_an_answer(caplog):
    caplog.set_level(logging.INFO, logger="agents.usage")
    model, _ = gemini(
        lambda _: httpx.Response(
            200, json={"candidates": [{"content": {"parts": [{"text": "ok"}]}}]}
        )
    )

    reply = model.reply("system", [Turn(role="user", text="hi")], TOOLS)

    assert reply.text == "ok"
    assert reply.usage is None
    assert [r for r in caplog.records if r.name == "agents.usage"] == []


def test_a_call_cut_at_the_ceiling_was_still_charged_and_is_still_written_down(caplog):
    caplog.set_level(logging.INFO, logger="agents.usage")
    body = {
        "candidates": [{"finishReason": "MAX_TOKENS", "content": {"parts": [{"text": "SELECT"}]}}],
        "usageMetadata": {
            "promptTokenCount": 9,
            "candidatesTokenCount": 4096,
            "totalTokenCount": 4105,
        },
    }
    model, _ = gemini(lambda _: httpx.Response(200, json=body))

    with pytest.raises(ModelError):
        model.reply("system", [Turn(role="user", text="hi")], TOOLS)

    lines = [r.getMessage() for r in caplog.records if r.name == "agents.usage"]
    assert len(lines) == 1
    assert json.loads(lines[0])["output_tokens"] == 4096


def test_a_tool_call_cut_at_the_ceiling_is_refused_too():
    body = {
        "candidates": [
            {
                "finishReason": "MAX_TOKENS",
                "content": {
                    "parts": [
                        {"functionCall": {"name": "get_payment", "args": {"payment_id": "p"}}}
                    ]
                },
            }
        ]
    }
    model, _ = gemini(lambda _: httpx.Response(200, json=body))

    with pytest.raises(ModelError):
        model.reply("system", [Turn(role="user", text="hi")], TOOLS)


def test_a_usage_report_that_is_not_an_object_is_no_report(caplog):
    caplog.set_level(logging.INFO, logger="agents.usage")
    body = {"candidates": [{"content": {"parts": [{"text": "ok"}]}}], "usageMetadata": "many"}
    model, _ = gemini(lambda _: httpx.Response(200, json=body))

    reply = model.reply("system", [Turn(role="user", text="hi")], TOOLS)

    assert reply.usage is None
    assert [r for r in caplog.records if r.name == "agents.usage"] == []


@pytest.fixture
def clean_usage_log(monkeypatch):
    monkeypatch.setattr(usage_log, "handlers", [])
    monkeypatch.setattr(usage_log, "level", logging.NOTSET)
    return usage_log


def test_the_usage_log_is_set_up_once_and_prints_to_standard_output(clean_usage_log, monkeypatch):
    monkeypatch.setattr(logging.getLogger(), "handlers", [])

    configure_usage_log()
    configure_usage_log()

    assert clean_usage_log.level == logging.INFO
    assert len(clean_usage_log.handlers) == 1


def test_the_usage_log_adds_no_second_handler_when_the_root_logger_already_prints(
    clean_usage_log, monkeypatch
):
    monkeypatch.setattr(logging.getLogger(), "handlers", [logging.NullHandler()])

    configure_usage_log()

    assert clean_usage_log.level == logging.INFO
    assert clean_usage_log.handlers == []


def test_making_the_real_model_sets_the_usage_log_up_for_every_caller(clean_usage_log, monkeypatch):
    from agents.main import Settings, vertex_model

    monkeypatch.setattr(logging.getLogger(), "handlers", [])
    settings = Settings.from_env(
        {"AGENTS_TOKEN": "x" * 32, "VERTEX_PROJECT": "acme-pay-demo", "VERTEX_MODEL": "gemini-test"}
    )

    vertex_model(settings, httpx.Client())

    assert clean_usage_log.level == logging.INFO
    assert len(clean_usage_log.handlers) == 1
