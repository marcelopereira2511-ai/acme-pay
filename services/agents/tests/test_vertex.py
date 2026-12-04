import json

import httpx
import pytest

from agents.model import ModelError, ToolCall, ToolSpec, Turn
from agents.vertex import VertexGemini, metadata_token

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
    assert body["generationConfig"] == {"temperature": 0}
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
