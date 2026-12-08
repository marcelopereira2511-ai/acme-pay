# 0033. Creating a merchant

- Status: accepted
- Date: 2026-12-08

## Context

A merchant was made by hand, in SQL, and so was the first membership that tied a person to it. A person who signed in with no merchant saw a page that told them to ask an owner to add them, and there was no owner to ask: the project's own sign-up is off, so every person who exists was invited by the owner of the project, and the first of them had nobody above them.

## Decision

**A person who belongs to no merchant creates their own, and becomes its owner.** `POST /v1/merchants` takes `{ "name": ... }` and nothing else (strict: a role, a status, a merchant id or a demo flag in the body is a 400), a name of 1 to 200 characters after trimming with no control character. It answers 201 with the merchant and the role `owner`. It needs a signed-in person with the terms accepted (403 `terms_not_accepted`, so the dashboard sends the person to the terms first) and an account that was not erased (401, as everywhere). A person who already belongs to a merchant is refused with 409 `already_a_member`: this door is for the first merchant, not for making more. A second merchant for the same person arrives by invitation (A3), which is also how a team forms.

**The database function is the only door.** The API's role still has no `INSERT` on `merchants` or `memberships`. Migration 0012 adds `create_first_merchant(name, trace_id)`, `SECURITY DEFINER`, executable by the API's role and nobody else, which in one transaction makes the merchant (never a demo, active), the owner's membership and the audit entry `merchant.created` naming who made it. It takes who the person is from the request's own settings (`app.user_id`), never from an argument, and refuses a request with no person (`28000`), a request acting inside a merchant (`55000`) and a person who belongs to a merchant (`23505`, the 409). The check is made under a lock of that person's own, so two requests at the same moment make one merchant: the second waits, finds the membership the first wrote and is refused (tested by holding the lock, waiting until both requests queue behind it and letting them go together, and by taking the lock out). The owner of the function gets insert policies of its own on the three tables it writes (`TO CURRENT_USER`), as 0006 and 0008 did, because a managed database's migrator is not a superuser and the tables force row-level security (ADR 0010); the API's role gets nothing from them.

**It is limited like a sensitive route** (5 a minute per person): a few tries to get a name right is plenty, and the route makes one merchant a person. **No second factor is asked**, on purpose: the person is a newcomer who has not set an authenticator up yet (the dashboard makes them do it right after, before anything else, F5), the merchant is empty and in test mode, and every sensitive action inside it (a refund, a role change, a removal, the export, the erasure) still needs a code.

**The dashboard shows it where the dead end was.** `/no-merchant` becomes "Create your merchant": a labelled name field and a button, with the sign-out and account links kept. The terms come first (a person who has not accepted them is sent to `/terms`, which returns to the dashboard and so to this page), a person who already has a merchant is sent to the dashboard, and a second click or a second tab that lands on `already_a_member` goes on to the dashboard too, as the first would have. The page never shows what the API wrote, only its own words for the status and the code. The audit log viewer (ADR 0032) knows the new action.

## Alternative rejected

Granting the API's role `INSERT` on `merchants` and `memberships`, with policies saying "a person may insert a membership for themselves with the role owner on a merchant with no members". It is shorter to write and spreads the rule over two tables and four policies: a merchant cannot be returned to its maker until a membership exists (an `INSERT ... RETURNING` fails the select policy), "the first merchant of this person" cannot be stated as a policy without a subquery that races, and any future bug in the route would have the table-level reach to write a membership for someone else's merchant. The function keeps the reach to one statement-shaped step, which is also what the tests check: `INSERT` on either table is still `permission denied` for the API's role.

Making merchants unlimited for any signed-in person was rejected too: it makes the project's own table a free-for-all for a person who has done nothing but sign in, and nothing in a payments demo needs it.

## Consequences

A taken-over API can still make a merchant for any user id that belongs to none (D5): the function trusts the settings the API makes, as every policy does. The demo merchant is still made by hand, in SQL, and is the only way to make one that is read-only. Names are not unique (two people may call their merchants the same thing), because nothing identifies a merchant by name. The owner policies of the function were written for a migrator that is not a superuser and are not exercised by the tests, which migrate as a superuser, as 0006's and 0008's are not: the first apply in a cloud with such a migrator is where they would show.
