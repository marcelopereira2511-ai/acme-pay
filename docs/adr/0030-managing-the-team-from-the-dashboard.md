# 0030. Managing the team from the dashboard: changing a role and removing a member

- Status: accepted
- Date: 2026-12-07

## Context

A merchant's team could be read in the dashboard and a role could be changed through the API (`PATCH /v1/team/:userId`, ADR 0006), but the page was a plain table with no controls and there was no way to remove a member at all: a person who left a company stayed a member until someone ran SQL. Removing a member is the same table and the same risks as changing a role, with one more: the merchant must never be left without an owner.

## Decision

**A member is removed with `DELETE /v1/team/:userId`.** It needs the `team:manage` permission (owners and admins), a recent second factor (the same check as a role change), and is refused for the demo merchant. The rules about who may remove whom live in one function, `canRemoveMember`, beside `canChangeRole`: nobody removes themselves, and only an owner removes an owner. The removal and its audit entry (`team.member_removed`, with the role the person had) are written in one transaction, and the route insists that exactly one row was deleted before it writes the entry or answers: if the database's policy refused the delete, nothing is reported as done. The route has a budget of ten a minute, like the role change, and a removal logs a message that a log alert in the cloud matches (`member removed`), because it is the one team change that cannot be undone.

**The same rules are written into the database, because the route's checks can be bypassed by a bug.** Migration 0011 adds `memberships_delete_in_merchant` for the API's role. It admits a delete only inside the merchant selected for the request, never of the caller's own row (leaving is `memberships_delete_own` from migration 0006), and only if the caller's own membership in that merchant, read in the same statement, is owner or is admin and the row is not an owner's. That last part matters beyond this route: an erasure selects each merchant while it works (`erase.ts`), so a policy that only said "this merchant" would have let any statement of an erasure that forgot its `WHERE user_id` take every member of the merchant; with this one it can take only the caller's own row. The rule that a merchant never loses its last owner stays where it was, the trigger from migration 0006, which refuses the delete whatever any policy allows; through this policy the caller is an owner and so is not the last one, so the one way left to trip the trigger is a person's own row.

**The lock covers every owner, in one statement.** The role change and the removal lock the caller's and the target's memberships under a row lock, ordered by user id, so two owners acting on each other at the same moment queue and the second finds what the first did. The database's last-owner trigger, and an erasure, lock all of a merchant's owners in that same order. Taking only the pair first and the owners later could ask for a lock below one already held, and with three owners two requests deadlock (found by the security review and reproduced in SQL). The route now locks the pair and all the owners in one ordered statement, and a test with three owners removing each other fails if it does not.

**The dashboard offers only what the API would allow, and acts only on the merchant it showed.** On the team page an owner or admin sees, for every member they may manage, a role selector with a Save button and a Remove button that opens a confirmation. Nobody is offered anything about themselves, an admin is offered nothing about an owner, only an owner can choose the owner role, and the demo merchant's team is read-only. That is a courtesy to the person: the API and the database repeat every check and their answer is what counts. A missing or stale second factor is not an error to show: the person goes to the code screen and comes back to the team page, as for a refund. The page says what went wrong in words written in the dashboard from the status and code of the answer, never the API's own message. The merchant the page showed is sent with every change and must be the one in the session: the active merchant is a cookie that every tab shares, so a person who switched to another merchant in another tab, and then pressed Remove in a tab that still shows the first, would otherwise remove a member of the second, with an id that is in both.

## Alternative rejected

Marking a membership as removed (a status column) instead of deleting the row. It would keep a history in the table, but that history is what the audit log is for, it would turn every query about who belongs to a merchant into one that must remember to filter, and a removed member would still be a row that row-level security and the last-owner trigger have to reason about. A deleted row and an audit entry say the same thing with less to get wrong.

A policy that said only "this merchant" and left the roles to the route, as the first version of this migration did. It was simpler and it was wrong in the way described above.

## Consequences

A removed person's tokens still verify until they expire, but they carry no membership: their next request answers that the merchant is not found, or that they belong to none. Their other sessions, their sign-in and their data are untouched; only an erasure (ADR 0017) removes those. Removing someone does not tell them, and there is no way to add them back yet (invitations are a later piece of work): the dialog does not say otherwise.

A taken-over API (threat model D5) sets the user and the merchant its own policies read, so the policy does not bound it: it can remove any member who is not a merchant's last owner, in any merchant, as it could already change any role. That is the existing role model (ADR 0005), not something this adds a way around.

The dashboard's controls were checked with unit and component tests, and the removal dialog by the accessibility pass; none of it was looked at by a person in a browser with a real sign-in. The role list is still the five fixed roles of ADR 0006: a merchant cannot define its own.
