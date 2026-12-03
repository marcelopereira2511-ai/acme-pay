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
    name: str
    arguments: dict[str, Any]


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
class Reply:
    text: str | None = None
    tool_calls: tuple[ToolCall, ...] = field(default_factory=tuple)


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
