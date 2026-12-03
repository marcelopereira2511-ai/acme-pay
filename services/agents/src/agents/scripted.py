"""A model that is not a model: it answers from a script.

For the tests, and to check the evals' own logic. It is never used to produce a
number anyone reads as a measure of the agent: an eval run records the model's name,
and this one is called "scripted".
"""

from __future__ import annotations

from collections.abc import Callable

from agents.model import Reply, ToolSpec, Turn

Script = Callable[[str, list[Turn], list[ToolSpec]], Reply]


class ScriptedModel:
    def __init__(self, script: Script | list[Reply]) -> None:
        if isinstance(script, list):
            replies = list(script)

            def next_reply(_system: str, _turns: list[Turn], _tools: list[ToolSpec]) -> Reply:
                if not replies:
                    return Reply(text="(the script has ended)")
                return replies.pop(0)

            self._script: Script = next_reply
        else:
            self._script = script
        self.calls: list[list[Turn]] = []

    @property
    def name(self) -> str:
        return "scripted"

    def reply(self, system: str, turns: list[Turn], tools: list[ToolSpec]) -> Reply:
        self.calls.append(list(turns))
        return self._script(system, turns, tools)
