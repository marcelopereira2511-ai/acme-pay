# 0001. Record every decision as an ADR

- Status: accepted
- Date: 2026-11-15

## Context

The project is built by one person and is meant to be read by engineers who were not there when the choices were made. A decision without a written reason cannot be defended or revisited.

## Decision

Every decision that shapes the system gets a numbered file in `docs/adr/`, written from `0000-template.md`. Each one names the alternative that was rejected and why.

## Alternative rejected

Explaining decisions in the README alone. The README describes what exists today; it loses the history of what was considered and discarded.

## Consequences

A new decision costs a few minutes of writing. In return, the reasoning stays next to the code and a reviewer can challenge a specific record instead of the whole design.
