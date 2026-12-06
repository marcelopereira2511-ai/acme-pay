#!/bin/sh
# Checks the cloud load test's seed against a throwaway Postgres on this machine. No cloud,
# no cost. It reproduces what the Cloud SQL `migrator` is: an owner that is neither a
# superuser nor BYPASSRLS, which migrates the schema (all migrations, as the migrate job does)
# and then seeds it with seed-run.sh exactly as the seed job would.
#
#   sh load-tests/cloud/check-seed-local.sh
#
# Needs Docker, Node, and the image acme-pay/backend:local (docker compose build migrate).
# It checks that the seed goes in, that the API's role reads it through row-level security
# (one merchant's 50 payments, and none without a merchant), that a table the migrations
# do not force stays unforced, and that the script refuses any other database.
set -eu
cd "$(dirname "$0")/../.."

NET=seedcheck-net
PG=seedcheck-pg
MIGRATOR_URL="postgres://migrator:migr_pw_scratch@$PG:5432"
export MSYS_NO_PATHCONV=1

cleanup() {
  docker rm -f "$PG" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  rm -rf load-tests/cloud/.work
}
trap cleanup EXIT
cleanup

fail() { echo "FAIL: $1" >&2; exit 1; }
psql_admin() { docker exec "$PG" psql -U postgres -v ON_ERROR_STOP=1 -At "$@"; }

LOAD_ISSUER=https://seedcheck.invalid/auth/v1 node load-tests/cloud/prepare.mjs

docker network create "$NET" >/dev/null
docker run -d --name "$PG" --network "$NET" -e POSTGRES_PASSWORD=pgsuper postgres:17-alpine >/dev/null
until docker exec "$PG" pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1; do sleep 1; done
psql_admin -d postgres \
  -c "CREATE ROLE migrator LOGIN PASSWORD 'migr_pw_scratch' CREATEROLE CREATEDB" \
  -c "CREATE DATABASE acme_pay_load OWNER migrator" \
  -c "CREATE DATABASE acme_pay OWNER migrator" >/dev/null

migrate() {
  docker run --rm --network "$NET" \
    -e MIGRATION_DATABASE_URL="$MIGRATOR_URL/$1" \
    -e APP_DATABASE_PASSWORD=app_scratch_pw_123 -e WEBHOOK_DATABASE_PASSWORD=webhook_scratch_pw_123 \
    -e SYSTEM_DATABASE_PASSWORD=system_scratch_pw_123 -e EVALS_DATABASE_PASSWORD=evals_scratch_pw_123 \
    acme-pay/backend:local node dist/db/migrate.js >/dev/null
}
migrate acme_pay_load
migrate acme_pay

seed() {
  docker run --rm --network "$NET" -e DATABASE_URL="$MIGRATOR_URL/$1" \
    -v "$(pwd)/load-tests/cloud/seed-run.sh:/seed-run.sh:ro" \
    -v "$(pwd)/load-tests/cloud/.work/data/seed.sql:/seed.sql:ro" \
    --entrypoint sh postgres:17-alpine /seed-run.sh
}

echo "--- the seed goes into the temporary database"
seed acme_pay_load
counts=$(psql_admin -d acme_pay_load -c "select (select count(*) from merchants) || ' ' || (select count(*) from memberships) || ' ' || (select count(*) from payments)")
[ "$counts" = "20 1000 1000" ] || fail "expected '20 1000 1000' merchants, memberships, payments; got '$counts'"

echo "--- the API's role reads one merchant's payments, and none without a merchant"
merchant=$(psql_admin -d acme_pay_load -c "select id from merchants order by name limit 1")
app="postgres://acme_app:app_scratch_pw_123@localhost:5432/acme_pay_load"
seen=$(docker exec "$PG" psql "$app" -At -c "begin; select set_config('app.merchant_id','$merchant',true); select count(*) from payments; commit;" | sed -n 3p)
[ "$seen" = "50" ] || fail "expected 50 payments for one merchant; got '$seen'"
none=$(docker exec "$PG" psql "$app" -At -c "select count(*) from payments")
[ "$none" = "0" ] || fail "expected 0 payments without a merchant; got '$none'"

echo "--- a table the migrations do not force stays unforced"
unforced=$(psql_admin -d acme_pay_load -c "select string_agg(relname, ',' order by relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity and not c.relforcerowsecurity")
[ "$unforced" = "unlinked_proofs" ] || fail "expected only unlinked_proofs unforced; got '$unforced'"

echo "--- any other database is refused, and nothing is written to it"
if seed acme_pay >/dev/null 2>&1; then fail "the seed was applied to a database that is not acme_pay_load"; fi
real=$(psql_admin -d acme_pay -c "select count(*) from merchants")
[ "$real" = "0" ] || fail "the refused seed left $real merchants behind"

echo "seed check passed"
