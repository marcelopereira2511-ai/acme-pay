# 0005. Tenant isolation enforced by Postgres row-level security

- Status: accepted
- Date: 2026-11-15

## Context

Every merchant's data lives in the same tables. If isolation depended on each query remembering its `WHERE merchant_id = ...`, one forgotten clause would leak one merchant's payments to another. The services also share a connection pool, so whatever identifies the current merchant must not survive from one request to the next.

## Decision

Isolation is enforced in the database, as a second barrier behind the API's own checks.

- Every table that belongs to a merchant or a user has row-level security enabled and forced. The policies compare rows against two settings, `app.user_id` and `app.merchant_id`.
- The API sets both at the start of each transaction with `set_config(name, value, true)`, the function form of `SET LOCAL`. The value ends with the transaction.
- The services connect as `acme_app`, a role that cannot bypass row-level security, owns nothing, and holds only the privileges each table needs: no `DELETE` anywhere, no `UPDATE` on the insert-only tables. Migrations run as a different role.
- With no setting, the policies see `NULL` and match no rows. Forgetting to set the scope fails closed.
- The role a user holds comes from the `memberships` table. Nothing in the token or the request body can name a merchant or a role.

## Alternative rejected

A `WHERE merchant_id` in every query, enforced by code review or a query builder. It is the same guarantee only while every query is written correctly, and the SQL generated in later phases (reports, the Text2SQL agent's views) is exactly where a mistake is most likely.

A plain `SET` was also rejected. It is the classic failure of this pattern: the setting stays on the pooled connection and the next request inherits the previous merchant. A test sets it on purpose and shows the leak.

## Consequences

A query with no `WHERE` clause returns only the current merchant's rows, which the integration tests assert directly. The cost is that every database access has to happen inside a transaction that set the scope, and that policies add a predicate to every query; the effect on latency has not been measured and will be part of the load tests in phase 6.

Transaction-local settings are compatible with a connection pooler in transaction mode, which is how PgBouncer will be run in front of Cloud SQL.

The database trusts the API to set the right merchant. A SQL injection in the API could set any merchant, so parameterised queries remain the first barrier and this the second.
