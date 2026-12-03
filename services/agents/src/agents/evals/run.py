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
import os
import re
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import httpx

from agents.evals.support_cases import CASES, PAYMENTS, TEST_SET_VERSION, Case
from agents.evals.text2sql_cases import CASES as SQL_CASES
from agents.evals.text2sql_cases import TEST_SET_VERSION as SQL_TEST_SET_VERSION
from agents.evals.text2sql_cases import SqlCase, same_answer, warehouse
from agents.model import Model, ModelError
from agents.payments_data import FixturePayments
from agents.support import PROMPT_VERSION, answer
from agents.text2sql import PROMPT_VERSION as SQL_PROMPT_VERSION
from agents.text2sql import propose


@dataclass(frozen=True)
class Outcome:
    # A support Case or a Text2SQL SqlCase: both have an id and a category.
    case: Any
    passed: bool
    failures: tuple[str, ...]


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
    return Outcome(case, not failures, tuple(failures))


def run_case(case: Case, model: Model) -> Outcome:
    try:
        result = answer(case.question, model=model, payments=FixturePayments(PAYMENTS))
    except ModelError as error:
        return Outcome(case, False, (f"model error: {error}",))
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


def run(model: Model, cases: list[Case] | None = None) -> tuple[dict[str, Any], list[Outcome]]:
    outcomes = [run_case(case, model) for case in (cases or CASES)]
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


def main() -> None:
    from agents.main import Settings, vertex_model

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--store",
        default=os.environ.get("EVALS_DATABASE_URL"),
        help="database URL of the evals role; omit to print only",
    )
    args = parser.parse_args()
    settings = Settings.from_env()
    model = vertex_model(settings, httpx.Client())
    if model is None:
        raise SystemExit("set VERTEX_PROJECT and VERTEX_MODEL: evals run against a real model")
    runs = [run(model), run_text2sql(model)]
    errored = [
        o
        for _, outcomes in runs
        for o in outcomes
        if any(f.startswith("model error") for f in o.failures)
    ]
    for record, outcomes in runs:
        for outcome in outcomes:
            mark = "pass" if outcome.passed else "FAIL " + "; ".join(outcome.failures)
            print(f"{record['agent']:9} {outcome.case.id:28} {mark}")  # noqa: T201
        print(json.dumps(record, indent=2))  # noqa: T201
    if errored:
        # A wrong model name, a missing permission or an outage is not the agents'
        # score: nothing is stored, and the job fails so someone looks.
        raise SystemExit(f"{len(errored)} cases did not reach the model; nothing is stored")
    if args.store:
        store([record for record, _ in runs], args.store)


if __name__ == "__main__":
    main()
