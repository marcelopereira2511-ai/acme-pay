# 0030. Managing the team from the dashboard: changing a role and removing a member

- Status: accepted
- Date: 2026-12-07

## Context

A merchant's team could be read in the dashboard and a role could be changed through the API (`PATCH /v1/team/:userId`, ADR 0006), but the page was a plain table with no controls and there was no way to remove a member at all: a person who left a company stayed a member until someone ran SQL. Removing a member is the same table and the same risks as changing a role, with one more: the merchant must never be left without an owner.

## Decision

**A member is removed with `DELETE /v1/team/:userId`.** It needs the `team:manage` permission (owners and admins), a recent second factor (the same check as a role change), and is refused for the demo merchant. The rules about who may remove whom live in one function, `canRemoveMember`, beside `canChangeRole`: nobody removes themselves, and only an owner removes an owner. The route reads the caller's and the target's memberships under a row lock, ordered by user id, exactly as a role change does, so two owners removing each other at the same moment queue and the second finds that it has already been removed. The removal and its audit entry (`team.member_removed`, with the role the person had) are written in one transaction. The route has a budget of ten a minute, like the role change.

**The database gets a delete policy of its own, and the last-owner rule stays where it was.** Migration 0011 adds `memberships_delete_in_merchant` for the API's role: any membership of the merchant that is selected for the request, and none of another. Until now that role could delete only a person's own membership, for an erasure (ADR 0017); that policy is untouched, and the new one needs a selected merchant, which an erasure does not have, so an erasure's reach does not widen (tested directly as the API's role). The rule that a merchant never loses its last owner is the trigger from migration 0006, which refuses the delete whatever the route decided; the route's own rules mean it cannot fire from here, and a test shows it still does from a direct delete.

**The dashboard offers only what the API would allow.** On the team page an owner or admin sees, for every member they may manage, a role selector with a Save button and a Remove button that opens a confirmation. Nobody is offered anything about themselves, an admin is offered nothing about an owner, only an owner can choose the owner role, and the demo merchant's team is read-only. That is a courtesy to the person: the API repeats every check and its answer is what counts. A missing or stale second factor is not an error to show: the person goes to the code screen and comes back to the team page, as for a refund. The page says what went wrong in words written in the dashboard from the status and code of the answer, never the API's own message.

## Alternative rejected

Marking a membership as removed (a status column) instead of deleting the row. It would keep a history in the table, but that history is what the audit log is for, it would turn every query about who belongs to a merchant into one that must remember to filter, and a removed member would still be a row that row-level security and the last-owner trigger have to reason about. A deleted row and an audit entry say the same thing with less to get wrong.

## Consequences

A removed person's tokens still verify until they expire, but they carry no membership: their next request answers that the merchant is not found, or that they belong to none. Their other sessions, their sign-in and their data are untouched; only an erasure (ADR 0017) removes those. Removing someone does not tell them, and does not tell the identity provider: there is no e-mail yet (the notifications block is later).

The dashboard's controls were checked with unit and component tests, and the removal dialog by the accessibility pass; none of it was looked at by a person in a browser with a real sign-in. The role list is still the five fixed roles of ADR 0006: a merchant cannot define its own.
