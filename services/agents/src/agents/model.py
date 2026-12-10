"""What an agent needs from a language model, whichever one it is.

A conversation is a list of turns; a model answers with text, or with calls to the
tools it was offered, or both. Vertex AI's Gemini (vertex.py) implements it for the
cloud; a scripted model (scripted.py) implements it for the tests and the evals'
own checks. Nothing else in the agents knows which model it talks to.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal, Protocol


@dataclass(frozen=True)
class ToolCall:
    """A call the model asked for.

    `signature` is the model's own opaque note on its reasoning for the call (Gemini 3's
    thought signature). It is not ours to read or change, only to send back with the call
    in the next turn, or Vertex AI refuses the conversation with a 400. Models that have
    none leave it unset.
    """

    name: str
    arguments: dict[str, Any]
    signature: str | None = None


@dataclass(frozen=True)
class Turn:
    """One step of a conversation.

    `user`: the person's text. `model`: what the model said or called. `tool`: what a
    tool returned for the call of the same name, as data.
    """

    role: Literal["user", "model", "tool"]
    text: str | None = None
    tool_calls: tuple[ToolCall, ...] = ()
    tool_name: str | None = None
    tool_result: dict[str, Any] | None = None


@dataclass(frozen=True)
class Usage:
    """The tokens one call to the model was charged for, as the provider reports them.

    Only numbers: what was asked and what was answered is never part of it. `thought_tokens` is
    the model's own reasoning, which is paid as output.
    """

    prompt_tokens: int = 0
    output_tokens: int = 0
    thought_tokens: int = 0
    total_tokens: int = 0


@dataclass(frozen=True)
class Reply:
    text: str | None = None
    tool_calls: tuple[ToolCall, ...] = field(default_factory=tuple)
    # None when the model reports none (the scripted model of the tests, an unusual answer).
    usage: Usage | None = None


@dataclass(frozen=True)
class ToolSpec:
    """A tool as a model sees it: a name, what it is for, and a JSON Schema of its input."""

    name: str
    description: str
    parameters: dict[str, Any]


class ModelError(RuntimeError):
    """The model could not be asked, or answered with nothing usable."""


class Model(Protocol):
    @property
    def name(self) -> str: ...

    def reply(self, system: str, turns: list[Turn], tools: list[ToolSpec]) -> Reply: ...
