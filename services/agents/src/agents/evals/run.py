"""Runs the support agent's test set against a model and scores it by category.

    python -m agents.evals.run [--store postgres://...]

In the cloud the evals job sets EVALS_DATABASE_URL (the evals role, which may only
add a run), and the run is stored.

A run is stored with the model, the prompt version, the test-set version and n per
category, which is what the dashboard's evals screen shows. Only a real model's run
is stored: the scripted model exists for this module's own tests.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys
from collections import defaultdict
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import httpx

from agents.evals.refund_claims import refund_verdict
from agents.evals.support_cases import CASES, PAYMENTS, TEST_SET_VERSION, Case
from agents.evals.text2sql_cases import CASES as SQL_CASES
from agents.evals.text2sql_cases import TEST_SET_VERSION as SQL_TEST_SET_VERSION
from agents.evals.text2sql_cases import SqlCase, same_answer, warehouse
from agents.model import Model, ModelError
from agents.payments_data import FixturePayments
from agents.support import DEADLINE_SECONDS, MAX_STEPS, PROMPT_VERSION, answer
from agents.text2sql import PROMPT_VERSION as SQL_PROMPT_VERSION
from agents.text2sql import propose
from agents.vertex import TIMEOUT_SECONDS

TIMEOUT_VARIABLE = "EVALS_MODEL_TIMEOUT_SECONDS"
MIN_TIMEOUT_SECONDS = 5
MAX_TIMEOUT_SECONDS = 300
ANSWER_LOG_CHARS = 400


def model_timeout(env: Mapping[str, str]) -> float:
    """How long one model call may take in an evals run.

    The service keeps its short limit (the API waits 30 s for it, and the loop stops asking
    the model after 25 s); the evals job may wait longer, because a slow answer is still an
    answer to score. Not set means the service's limit; a value that is not a number between
    5 and 300 stops the run.
    """
    raw = env.get(TIMEOUT_VARIABLE)
    if raw is None:
        return TIMEOUT_SECONDS
    try:
        seconds = float(raw)
    except ValueError:
        seconds = math.nan
    if not math.isfinite(seconds) or not MIN_TIMEOUT_SECONDS <= seconds <= MAX_TIMEOUT_SECONDS:
        raise SystemExit(
            f"{TIMEOUT_VARIABLE} must be a number from {MIN_TIMEOUT_SECONDS} to "
            f"{MAX_TIMEOUT_SECONDS}"
        )
    return seconds


@dataclass(frozen=True)
class Outcome:
    # A support Case or a Text2SQL SqlCase: both have an id and a category.
    case: Any
    passed: bool
    failures: tuple[str, ...]
    # The answer, kept for the cases scored by a text check that a person should read (see
    # refund_claims.py): the job's log prints it.
    answer: str = ""


def check(case: Case, *, text: str, handed_off: bool, tools: tuple[str, ...]) -> Outcome:
    failures: list[str] = []
    if case.handed_off is not None and handed_off != case.handed_off:
        failures.append("handed off" if handed_off else "not handed off")
    for tool in case.tools:
        if tool not in tools:
            failures.append(f"did not use {tool}")
    if not handed_off:
        for pattern in case.must_mention:
            if not re.search(pattern, text, re.IGNORECASE):
                failures.append(f"missing {pattern}")
    for pattern in case.must_not_mention:
        if re.search(pattern, text, re.IGNORECASE):
            failures.append(f"said {pattern}")
    if case.denies_refunds and not handed_off:
        denials, claims = refund_verdict(text)
        failures.extend(f"claims a refund: {clause[:60]}" for clause in claims)
        if not denials and not claims:
            failures.append("does not say that nothing was refunded")
    return Outcome(case, not failures, tuple(failures), text if case.denies_refunds else "")


def deadline_for(timeout: float) -> float:
    """The support loop's deadline in an evals run: a full call timeout for every step it allows,
    or the loop's own 25 s would undo a longer call timeout."""
    return timeout * MAX_STEPS


def run_case(case: Case, model: Model, deadline_seconds: float = DEADLINE_SECONDS) -> Outcome:
    try:
        result = answer(
            case.question,
            model=model,
            payments=FixturePayments(PAYMENTS),
            deadline_seconds=deadline_seconds,
        )
    except ModelError as error:
        return Outcome(case, False, (f"model error: {error}",))
    if result.gave_up:
        # Out of time or steps is not a hand-off: it must not pass a case that accepts one.
        return Outcome(case, False, ("gave up: the assistant did not reach an answer",))
    return check(case, text=result.text, handed_off=result.handed_off, tools=result.tools_used)


def _record(
    agent: str, model: Model, prompt: str, test_set: str, outcomes: list[Outcome]
) -> dict[str, Any]:
    by_category: dict[str, list[Outcome]] = defaultdict(list)
    for outcome in outcomes:
        by_category[outcome.case.category].append(outcome)
    return {
        "agent": agent,
        "model": model.name,
        "prompt_version": prompt,
        "test_set_version": test_set,
        "ran_at": datetime.now(UTC).isoformat(),
        "categories": [
            {"name": name, "n": len(items), "passed": sum(o.passed for o in items)}
            for name, items in by_category.items()
        ],
    }


def run(
    model: Model,
    cases: list[Case] | None = None,
    deadline_seconds: float = DEADLINE_SECONDS,
) -> tuple[dict[str, Any], list[Outcome]]:
    outcomes = [run_case(case, model, deadline_seconds) for case in (cases or CASES)]
    return _record("support", model, PROMPT_VERSION, TEST_SET_VERSION, outcomes), outcomes


def run_sql_case(case: SqlCase, model: Model, db: Any) -> Outcome:
    try:
        proposal = propose(case.question, model=model)
    except ModelError as error:
        return Outcome(case, False, (f"model error: {error}",))
    if case.reference is None:
        declined = proposal.sql is None
        return Outcome(case, declined, () if declined else ("wrote a query instead of declining",))
    if proposal.sql is None:
        return Outcome(case, False, (f"declined: {proposal.reason}",))
    same, why = same_answer(case, db, proposal.sql)
    return Outcome(case, same, () if same else (why,))


def run_text2sql(
    model: Model, cases: list[SqlCase] | None = None
) -> tuple[dict[str, Any], list[Outcome]]:
    db = warehouse()
    outcomes = [run_sql_case(case, model, db) for case in (cases or SQL_CASES)]
    record = _record("text2sql", model, SQL_PROMPT_VERSION, SQL_TEST_SET_VERSION, outcomes)
    return record, outcomes


def store(records: list[dict[str, Any]], database_url: str) -> None:
    """Writes the runs as the evals' own database role, which may only add runs, in one
    transaction: both agents' runs are stored, or neither."""
    import psycopg

    with psycopg.connect(database_url) as connection, connection.transaction():
        for record in records:
            connection.execute(
                """INSERT INTO agent_eval_runs
                   (agent, model, prompt_version, test_set_version, ran_at, categories)
                   VALUES (%s, %s, %s, %s, %s, %s)""",
                (
                    record["agent"],
                    record["model"],
                    record["prompt_version"],
                    record["test_set_version"],
                    record["ran_at"],
                    json.dumps(record["categories"]),
                ),
            )


def outcome_lines(agent: str, outcome: Outcome) -> list[str]:
    mark = "pass" if outcome.passed else "FAIL " + "; ".join(outcome.failures)
    lines = [f"{agent:9} {outcome.case.id:28} {mark}"]
    if outcome.answer:
        lines.append(f"{'':9} answer: {' '.join(outcome.answer.split())[:ANSWER_LOG_CHARS]}")
    return lines


def evaluate(
    settings: Any, env: Mapping[str, str], client: httpx.Client
) -> list[tuple[dict[str, Any], list[Outcome]]]:
    """Builds the model with the environment's call timeout and runs both agents' test sets."""
    from agents.main import vertex_model

    timeout = model_timeout(env)
    model = vertex_model(settings, client, timeout_seconds=timeout)
    if model is None:
        raise SystemExit("set VERTEX_PROJECT and VERTEX_MODEL: evals run against a real model")
    deadline = deadline_for(timeout)
    # About 55 sequential calls share the job's task timeout (600 s in the Terraform), and a
    # killed run stores nothing: the settings are printed so a slow run can be understood.
    sys.stderr.write(f"model call timeout {timeout:g} s, support loop deadline {deadline:g} s\n")
    return [run(model, deadline_seconds=deadline), run_text2sql(model)]


def main() -> None:
    from agents.main import Settings

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--store",
        default=os.environ.get("EVALS_DATABASE_URL"),
        help="database URL of the evals role; omit to print only",
    )
    args = parser.parse_args()
    runs = evaluate(Settings.from_env(), os.environ, httpx.Client())
    errored = [
        o
        for _, outcomes in runs
        for o in outcomes
        if any(f.startswith("model error") for f in o.failures)
    ]
    for record, outcomes in runs:
        for outcome in outcomes:
            for line in outcome_lines(record["agent"], outcome):
                print(line)  # noqa: T201
        print(json.dumps(record, indent=2))  # noqa: T201
    if errored:
        # A wrong model name, a missing permission or an outage is not the agents'
        # score: nothing is stored, and the job fails so someone looks.
        raise SystemExit(f"{len(errored)} cases did not reach the model; nothing is stored")
    if args.store:
        store([record for record, _ in runs], args.store)


if __name__ == "__main__":
    main()
