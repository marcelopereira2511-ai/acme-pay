# 0017. Data-subject rights: export and erasure

- Status: accepted
- Date: 2026-11-30

## Context

ADR 0016 closed the storage-limitation half of GDPR. This one is the rights of the person: to receive a copy of their data (Art. 15 and 20) and to have it erased (Art. 17). Phase 5c-2 of the plan.

What this system holds about a person, found by reading the schema, not by memory:

| Where                                 | What it is                            | Fate on erasure                                  |
| ------------------------------------- | ------------------------------------- | ------------------------------------------------ |
| Supabase Auth (outside this database) | e-mail, password hash, factors        | deleted through the admin API                    |
| `memberships`                         | which merchant, which role            | deleted                                          |
| `terms_acceptances`, `consents`       | proof that a text was accepted        | unlinked, kept 3 years, then deleted (ADR 0016)  |
| `audit_log.actor_user_id`, `target`   | who changed money or permissions      | kept 5 years; the id no longer leads to a person |
| `refunds.created_by`                  | who asked for a refund                | kept with the refund (10 years); same            |
| Payments, ledger, events              | accounting records, no person in them | untouched                                        |

The user id is the subject claim of the Supabase token. It is **pseudonymous**: the only table that maps it to a person is Supabase's. Deleting the Supabase user cuts that link, and that is what makes the retained rows (audit, refunds) no longer personal data. The decisions below were made by the owner on 2026-11-29 and are not reopened: export and erasure both need a recent second factor; the Supabase login is deleted through the admin API with a secret key held only by the API service, only after the second factor and only for the token's own user; the last owner of a merchant is refused with a 409 until they hand ownership over; the merchant's payments are accounting records and are not deleted.

## Decision

**Two routes, both about the caller and both needing a second factor verified within `STEP_UP_MAX_AGE_SECONDS`** (the rule of ADR 0006, no new mechanism):

- `GET /v1/me/export` returns one JSON document: the memberships (with merchant names), the acceptances and consents, the actions the person took (their audit entries, newest first), what was done to them (entries that name them as the target, such as a role changed by someone else, **without saying by whom**), and the refunds they asked for. Each of the three long lists is cut at 5 000 rows and carries a flag when it was. It says plainly that the e-mail and the password live at Supabase and are not in it, and that the id of a member whose role the person changed is part of that action and so is in it: the file is the person's record, and it is not free of every other id.
- `POST /v1/me/erasure` erases, in the order below, and answers 204.

**The order of an erasure, and why.** The database first, in one transaction; the identity provider second.

1. Take the person's lock exclusively (below). Then, for every merchant where the caller is an owner, lock that merchant's owners (merchants by id, owners by user id, `FOR UPDATE`). If any of those merchants has no other owner: 409 `last_owner`, nothing changed.
2. For every membership, delete it, and for each one that this statement removed write an `account.erased` audit entry for that merchant.
3. Delete the person's terms acceptances and consents. A trigger copies each row, without the user id, into a table of unlinked proofs before it goes (below).
4. Record the id in `erased_accounts`.
5. Commit. Then delete the Supabase user. A `404` from Supabase counts as done only if its body says the user is not there (`user_not_found`): a wrong address or a proxy answers 404 too, and "already gone" must not be told to someone whose login is alive.

If step 5 fails the answer is 502 `identity_deletion_failed`, and the person's data is already gone. Calling the route again repeats step 5 only: every earlier step finds nothing to do. The reverse order was rejected: deleting the login first and failing in the database leaves linked data and no way for the person to ask again, because they can no longer sign in.

**After a 502 the person must still be able to ask again.** The marker makes every other route refuse their token, `GET /v1/me` included, so a dashboard that only knew "401, go to sign-in" would loop: signing in works, and every page sends them back. The 401 for an erased account carries its own code, `account_erased` (visible only to the holder of a signed token for that very account). The dashboard reads it: every page that needs a session sends such a person to the account page, which opens for anyone signed in (no merchant, no accepted terms, an erased account) and then offers only "finish deleting your account". Without this the ADR's own rejected scenario, a person with no way to ask again, would have happened as soon as they closed the dialog.

**A request of the person's own must not write while their erasure runs.** The check that the account is not erased is a read, and a read does not stop a commit: a request could pass it just before the erasure commits and then write a row for an account that has just been erased. So every request of a person takes an advisory lock on their id **shared**, and the erasure takes it **exclusively**: a request under way finishes first and the erasure removes what it wrote, or the erasure finishes first and the request finds the marker. Held to the end of the transaction, never across the call to Supabase. The cost is one extra statement on every authenticated request; it has not been measured.

**The last-owner rule is enforced by the database for removal, not only by the route.** A `BEFORE DELETE` trigger on `memberships` refuses to remove an owner if the merchant would have none. It is a `SECURITY DEFINER` function that locks the owners in a fixed order, so two owners erasing themselves at the same moment queue instead of both succeeding. It reads `memberships`, which has forced row-level security with policies only for the API role, so it sees every row **only if the table's owner is not held back by RLS**. The owner is a superuser on a laptop and in the tests, and ADR 0010 warns that this is not something to assume of a managed database: under a plain owner the function would see no row, find no other owner and refuse every owner who tried to leave, and its lock would lock nothing. The migration therefore gives the owner its own SELECT and UPDATE policies (`TO CURRENT_USER`). **That fix is reasoned and not exercised**: no test here runs the migrations as a non-superuser. The rule covers removal only: demoting the last owner with `PATCH /v1/team/:userId` stays the route's job (role check and row locks), and deleting a merchant, which nothing does, would be refused by the same trigger.

**Unlinked proofs, by trigger.** A `BEFORE DELETE` trigger on `terms_acceptances` and on `consents` copies the row, without the user id, into `unlinked_proofs`. The API role gets DELETE on its own rows of the two tables (policy: `user_id = app_current_user_id()`), but no privilege at all on `unlinked_proofs`: the copy is made by the trigger's definer. So no proof can be deleted without leaving its unlinked copy, whatever code issues the DELETE, and the API cannot write the date the 3 years are counted from. The worker's role may delete from `unlinked_proofs` only rows whose `erased_at` is more than 3 years old (the pattern of ADR 0016: the age is in the policy).

**The date is a day, not a moment.** `unlinked_proofs.erased_at` and `erased_accounts.erased_at` default to the **day** of the erasure. The first build used `now()`, which is the start of the transaction and identical to the microsecond on the `account.erased` audit entry the same erasure wrote, so `JOIN ... ON erased_at = occurred_at` gave back the user id for anyone who had a membership, and the marker gave it for seven days to anyone at all. That is the re-identification the ADR rejected a hashed tombstone for. Three years and seven days need no finer date. A test fails if a join on the date finds anything.

**A lingering token must not undo an erasure.** A Supabase access token is a signed JWT and stays valid until it expires, which can be up to a week by configuration, after the user is deleted. With one, a deleted person could accept the terms again and write a new row linked to a dead id. `erased_accounts` holds the id of every erased account, and every route except the erasure itself (which must be repeatable) answers 401 for a token whose subject is in it. The API's role may add its own id and read it back and nothing more (column grant on `user_id`, so it cannot choose the date), and the worker's role may delete markers older than 7 days, the longest token lifetime the project's Supabase setting allows. The id is kept for those days only, which is the cost of closing this.

**The export's extra read rights are for the export only.** Reading the person's own audit entries, the entries about them and the refunds they asked for, in every merchant, needs three new SELECT policies. Policies are added together, so unguarded they would widen what every merchant-scoped request can read: with merchant B selected, a person who also acted in merchant A would see their rows of A. Each carries `AND app_current_merchant_id() IS NULL`, and the export selects no merchant. The first build did not, and the code review of the first draft found that no test noticed widening them: the export's own `WHERE` clause hid it. Any future list of audit entries or refunds must say `WHERE merchant_id = ...` and must not lean on these policies.

**The audit log's INSERT grant is narrowed.** The API could write any column of an audit entry, `occurred_at` included, and so back-date one to make it old enough for the five-year job to delete at once. The `account.erased` entries are evidence, so the grant is now the six columns the API's code writes, and the date is always the moment. This closes a hole older than this change; it is here because the entries of this change are the first that depend on it.

**Where the key lives.** `AUTH_ADMIN_KEY` is read by the API only (the receiver and the worker never get it), it is optional (an empty value counts as unset, which is what Compose passes), and without it `POST /v1/me/erasure` answers 503 `erasure_unavailable` instead of pretending. It is sent only to the issuer's own host, over https or to a local host: the configuration refuses an issuer that is not a URL, has a query, a fragment (it would swallow the admin path), credentials in it (`fetch` refuses such an address, which would make every erasure fail after the data is gone) or does not end in `/auth/v1`. The client refuses redirects, checks that the id is a uuid before building the path, never logs the key or anything the provider said, and puts a new-style `sb_secret_` key in the `apikey` header alone and a legacy JWT key in both headers. The admin client lives in `src/auth/identity-admin.ts` behind a one-method interface, so the tests replace it.

**What is audited.** Erasure writes `account.erased` to each merchant the person belonged to, so the owners of that merchant can see that a member left and when. Export is not audited: the audit log is the trail of who changed money and permissions, and a copy of one's own data changes neither. Rate limits: 3 a minute for the erasure, 5 for the export, per user.

**Dashboard.** An Account page, reached from the account menu, from the terms screen and from the no-merchant screen, in a route group of its own that asks only for a session. The export is a download served by a route handler, so the token stays on the server; it redirects to the code screen with a **relative** address (an absolute one built from the request is built from the address the server was started on, which is `0.0.0.0` in the container), the link has no `download` attribute (a download would save the redirect as a file instead of following it), and a request another site made is refused. The delete-account dialog asks to type the word `delete`, then calls a server action. A missing second factor sends the person to the step-up screen and back. After the erasure the dashboard clears the session and shows the sign-in page with a notice.

## Alternatives rejected

**Hard-delete everything linked, the audit log and refunds included.** Simple, and wrong for two reasons: the audit log is a security record and the refunds are accounting records with their own periods (ADR 0016), and neither contains a person once the link at Supabase is cut. Deleting them to satisfy erasure would destroy the evidence the periods exist to keep.

**Keep the tombstones keyed by a hash of the user id.** It would let a support person find "did this person erase their account". It is also a way to re-identify: the id is a UUID, so a hash of it is easy to match against the audit log. The unlinked proofs have no key at all, and no date fine enough to be one either.

**Soft delete** (a `deleted_at` on memberships and acceptances). The data would still be there, linked, for as long as anyone forgot to clean it. Erasure means the link goes.

**Delete the Supabase user first, then the database.** Rejected above: a failure between the two leaves linked data and no way to retry.

**A blocklist check in the token verifier instead of in the database transaction.** It would run before the database is opened, but the verifier would need its own connection and role. The check costs one indexed lookup inside the transaction every request already opens.

**The marker check without a lock.** What the first build had. A read cannot stop a commit, so a concurrent request could write a row for an erased account. A test holds the exclusive lock the way the erasure does and shows a request waiting for it and then being refused.

**Answering the erased account's `GET /v1/me` with `{ erased: true }` instead of a 401 with a code.** It would also break the loop. It makes the one route that every page calls answer success for an account that no longer exists, and every client would have to know. A distinct 401 code is the smaller change.

**A separate `acme_erasure` database role.** Honest isolation, and the usual answer in this project (ADR 0010). The erasure runs inside a signed-in person's request and only ever touches that person's own rows, which row-level security already limits; the delete rights granted to the API role are the person's own rows of three tables, with triggers that cannot be skipped. A third role would add a connection and a pool for no extra guarantee.

## Consequences

**"None of the service roles can DELETE except the worker" is no longer true.** The API's role may delete its own person's membership, terms acceptances and consents (three tables, own rows, behind the triggers above). Since ADR 0030 it may also delete another member's membership in the merchant selected for the request, when the caller is that merchant's owner or an admin (an admin only a member who is not an owner), through a policy of its own that never admits the caller's own row; an erasure's reach is therefore still its own person's rows even though it selects each merchant while it works. A compromised API could still insert markers for any id it names in `set_config` (a seven-day lockout of that person) or flood `unlinked_proofs` with insert-then-delete pairs that live three years. That is the existing role model: the API sets the values its own row-level security reads (ADR 0005).

**A person whose sole-owner membership blocks erasure has a path:** promote another owner (PATCH `/v1/team/:userId`), then erase. A merchant with a single member who wants out has none until a delete-merchant flow exists, which is not planned: its payments are accounting records. The demo merchant counts: a person who owns it alone is refused like any other last owner.

**If the person never finishes a half-done erasure, their login at Supabase survives**, with their e-mail and password hash, and works as a blank account once the marker expires after seven days. Nothing here cleans it up: the worker has no key, on purpose. The dashboard offers the finish on every page, and an operator can delete the user at Supabase; a job that does it is not planned.

**The first thing to learn when the Supabase call is run for real** is whether it works at all. If its request shape is wrong in any systematic way (the key's header, the 404 body), every erasure ends as a 502 and the state above. See "Not verified".

**A password-only session can enrol its own authenticator on an account that has none** (ADR 0015's known limit), and can then erase it. The mitigation is the same: Supabase's enrolment e-mails and requiring the app at onboarding. It now gates an irreversible action.

**Erased audit entries stay personal-looking.** The pseudonymous id is still in `audit_log` and `refunds` for their periods. After the Supabase user is deleted nothing maps it to a person, which is the argument; it is the argument of ADR 0016 too, and the one a lawyer should confirm. An action of the person that names another member (a role change) keeps that member's id in it.

**Supabase's own copies** (backups, logs) are the processor's retention, under its DPA, not this service's.

**The agents service (phase 8) will keep conversations.** When it does, its data of a person joins the table above and the erasure transaction; this ADR is where that gets added.

**Export is not a portability file for another service.** It is complete and machine-readable JSON, which is what Art. 20 asks for.

**Verified**, against a real Postgres and in plain Node:

- the export holds the person's memberships from every merchant, acceptances, consents, actions, what was done to them (without by whom) and refund requests, newest first, cut and flagged past 5 000, and for an account with no merchant and no accepted terms; it is refused without a recent second factor;
- the erasure removes the links, unlinks the proofs (no column of the table could name the person, and no join on a date finds them), writes one note per merchant, keeps the payments, refunds and ledger (still summing to zero) and the other owner; the last owner is refused with a 409 that names at most five merchants and counts the rest; two owners erasing at the same moment, eight times over, always end with one gone and one refused; the database refuses removing the last owner with no route in the way; a failed login deletion gives a 502 with the data gone and a second call finishes it; two erasures at once leave one note; doing it twice does no more;
- the token of an erased account is refused everywhere else with the code `account_erased` (a bad token keeps `unauthenticated`), and a request that began while the erasure was running waits for it and is refused, so it writes nothing;
- the API's role cannot read, write or delete unlinked proofs, cannot choose a marker's date, change or remove a marker, back-date an audit entry, or read another person's rows with or without a merchant selected; the worker's role deletes proofs three years after the erasure and markers after seven days, a day either side of each line, sees nothing else of either table and cannot age a row; the periods in the job are compared with the policies' text;
- the admin client's address, headers (both key shapes), refusal of redirects and non-uuid ids, the 404 rule, the timeout (a provider that never answers is given up on) and that neither the key nor the provider's text reaches an error; the configuration's refusals, including an issuer that is not a URL, which now names the variables instead of throwing;
- in the dashboard: the confirmation word shared by the button and the server, what each failure says, the step-up detour, the session cleared on success, the retry offered on a half-finished erasure, the sequence that must not loop (an erased account is sent to the account page, not to sign-in), the download's headers, its relative redirects and its refusal of another site, the dialog staying open while the request is out;
- nineteen mutations of the migration, the route, the lock, the identity client and the dashboard, each caught by a test, after the first round let one through (widening the audit-log read policy) and a test was added.

**Not verified:**

- **The call to Supabase has never been made for real.** Every test uses a fake `fetch`. Unconfirmed: that a new-style secret key belongs in the `apikey` header alone, that the 404 body of a missing user is what `saysUserNotFound` expects, and that the admin endpoint takes `should_soft_delete`. One real deletion of a throwaway user settles all three, and it is the first thing to do after setting `AUTH_ADMIN_KEY`.
- **The migration under a non-superuser owner.** The policies that let the last-owner trigger see every membership were added after a review pointed out the gap and have not been exercised: the tests and the Compose stack migrate as a superuser. Check `rolsuper` and `rolbypassrls` of the Cloud SQL migrator role, and run these tests with a migrator created `NOSUPERUSER NOBYPASSRLS`, before phase 6.
- **The account pages and the download in a browser**, under the production policy: the redirect with a relative address and the removal of `download` are reasoned from Next 16's source and tested for headers, not run in a browser.
- **The cost of the per-person lock** on every request, and its behaviour under load.
- **`AUTH_ADMIN_KEY` in the cloud**: not in the Terraform, which would hold it in Secret Manager (phase 6).
- **The legal claim**, that a pseudonymous id with no link to a person is no longer personal data, and the periods it rests on.
