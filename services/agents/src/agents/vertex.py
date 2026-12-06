"""Gemini on Vertex AI, through its REST API (`generateContent` with tools).

The service account's own token comes from the metadata server, as for every
Cloud Run service here: no key file. Temperature 0, so the same question gets the
same answer as far as the model allows, which the evals rely on.

Written against Vertex AI's documented request and response. It first ran against
Vertex AI on 2026-12-04, which found that Gemini 3 wants each tool call's thought
signature sent back (see `ToolCall.signature`). The tests check the mapping both ways
with a fake transport.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable
from typing import Any

import httpx

from agents.model import ModelError, Reply, ToolCall, ToolSpec, Turn

# An address, not a password.
METADATA_TOKEN_URL = (
    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token"  # noqa: S105, E501
)
TIMEOUT_SECONDS = 30
REFRESH_MARGIN_SECONDS = 60


def metadata_token(client: httpx.Client) -> Callable[[], str]:
    """The service account's access token, kept until a minute before it expires."""
    cached: dict[str, Any] = {}
    lock = threading.Lock()

    def token() -> str:
        with lock:
            return fresh()

    def fresh() -> str:
        if cached and time.monotonic() < cached["refresh_at"]:
            return str(cached["token"])
        response = client.get(METADATA_TOKEN_URL, headers={"metadata-flavor": "Google"})
        if response.status_code != httpx.codes.OK:
            raise ModelError(f"the metadata server answered {response.status_code}")
        body = response.json()
        cached["token"] = body["access_token"]
        cached["refresh_at"] = time.monotonic() + int(body["expires_in"]) - REFRESH_MARGIN_SECONDS
        return str(cached["token"])

    return token


def _call_part(call: ToolCall) -> dict[str, Any]:
    part: dict[str, Any] = {"functionCall": {"name": call.name, "args": call.arguments}}
    if call.signature is not None:
        part["thoughtSignature"] = call.signature
    return part


def _contents(turns: list[Turn]) -> list[dict[str, Any]]:
    contents: list[dict[str, Any]] = []
    for turn in turns:
        if turn.role == "user":
            contents.append({"role": "user", "parts": [{"text": turn.text or ""}]})
        elif turn.role == "model":
            parts: list[dict[str, Any]] = []
            if turn.text:
                parts.append({"text": turn.text})
            parts.extend(_call_part(call) for call in turn.tool_calls)
            contents.append({"role": "model", "parts": parts})
        else:
            part = {
                "functionResponse": {"name": turn.tool_name, "response": turn.tool_result or {}}
            }
            # Vertex AI wants every response to one turn's calls in a single content,
            # as many parts as there were calls, in their order.
            previous = contents[-1] if contents else None
            if previous is not None and previous.get("_responses"):
                previous["parts"].append(part)
            else:
                contents.append({"role": "user", "parts": [part], "_responses": True})
    for content in contents:
        content.pop("_responses", None)
    return contents


def _reply(body: dict[str, Any]) -> Reply:
    candidates = body.get("candidates") or []
    if not candidates:
        raise ModelError("the model returned no candidate")
    parts = (candidates[0].get("content") or {}).get("parts") or []
    texts = [part["text"] for part in parts if isinstance(part.get("text"), str)]
    calls = tuple(
        ToolCall(
            name=str(part["functionCall"]["name"]),
            arguments=part["functionCall"].get("args") or {},
            signature=part["thoughtSignature"]
            if isinstance(part.get("thoughtSignature"), str)
            else None,
        )
        for part in parts
        if isinstance(part.get("functionCall"), dict)
    )
    text = "".join(texts).strip() or None
    if text is None and not calls:
        raise ModelError("the model returned neither text nor a tool call")
    return Reply(text=text, tool_calls=calls)


class VertexGemini:
    def __init__(
        self,
        *,
        project: str,
        region: str,
        model: str,
        token: Callable[[], str],
        client: httpx.Client,
        timeout_seconds: float = TIMEOUT_SECONDS,
    ) -> None:
        self._model = model
        self._timeout = timeout_seconds
        self._token = token
        self._client = client
        self._url = (
            f"https://{region}-aiplatform.googleapis.com/v1/projects/{project}"
            f"/locations/{region}/publishers/google/models/{model}:generateContent"
        )

    @property
    def name(self) -> str:
        return self._model

    def reply(self, system: str, turns: list[Turn], tools: list[ToolSpec]) -> Reply:
        body: dict[str, Any] = {
            "systemInstruction": {"parts": [{"text": system}]},
            "contents": _contents(turns),
            "generationConfig": {"temperature": 0},
        }
        if tools:
            body["tools"] = [
                {
                    "functionDeclarations": [
                        {"name": t.name, "description": t.description, "parameters": t.parameters}
                        for t in tools
                    ]
                }
            ]
        try:
            response = self._client.post(
                self._url,
                json=body,
                headers={"authorization": f"Bearer {self._token()}"},
                timeout=self._timeout,
            )
        except httpx.HTTPError as error:
            raise ModelError(
                f"Vertex AI could not be reached: {error.__class__.__name__}"
            ) from error
        if response.status_code != httpx.codes.OK:
            # The body can echo the request; only the status is kept.
            raise ModelError(f"Vertex AI answered {response.status_code}")
        try:
            return _reply(response.json())
        except (ValueError, KeyError, TypeError, AttributeError) as error:
            # A 200 whose body is not Vertex AI's documented shape: one more way for the
            # model to be unusable, not a crash of the caller. The body is never quoted.
            raise ModelError("Vertex AI's answer was not in the expected shape") from error
