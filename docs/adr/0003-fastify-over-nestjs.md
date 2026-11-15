# 0003. Fastify over NestJS

- Status: accepted
- Date: 2026-11-15

## Context

The backend needs strict request validation, an OpenAPI specification generated from the same schemas, and a small surface that one person can hold in their head. The plan left the choice between Fastify and NestJS open.

## Decision

Fastify, with Zod schemas as the single source for validation, types and the OpenAPI document.

## Alternative rejected

NestJS. Its modules, decorators and dependency injection container pay off when several teams share one codebase. Here they would add a layer of framework convention between the reader and the payment logic, and its validation story centres on class-validator, not on the Zod schemas the plan already commits to.

## Consequences

Less structure is given for free: module boundaries are kept by directory layout and review, not by the framework. Dependency wiring is explicit function arguments, which keeps tests simple.
