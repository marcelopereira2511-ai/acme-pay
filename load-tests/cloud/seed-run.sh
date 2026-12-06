#!/bin/sh
# Applies /seed.sql to the database in DATABASE_URL, owner-side.
#
# It refuses any database that is not the temporary one: the seed writes payments, which
# are accounting records the database refuses to delete, so one run against the real
# database could never be undone (ADR 0028).
#
# Forced row-level security binds a table's owner too, and the migrator that owns the
# tables is not a superuser and does not bypass it. The temporary database is thrown
# away, so the seed turns FORCE off for its own inserts and turns it back on after, for
# exactly the tables that had it: a table the migrations chose not to force (one of them
# is read by SECURITY DEFINER triggers under its owner, migration 0006) stays as it was.
# The API's role is not the owner, so row-level security applies to it either way: what
# the test measures is unchanged.
set -eu

: "${DATABASE_URL:?DATABASE_URL is required}"

TEMPORARY_DATABASE=acme_pay_load

database=$(psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -At -c "select current_database()")
if [ "$database" != "$TEMPORARY_DATABASE" ]; then
  echo "refusing to seed '$database': only '$TEMPORARY_DATABASE' may be seeded" >&2
  exit 1
fi

tables=$(psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -At -c \
  "select format('%I.%I', n.nspname, c.relname)
   from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity and c.relforcerowsecurity
   order by 1")

{
  echo "BEGIN;"
  for t in $tables; do echo "ALTER TABLE $t NO FORCE ROW LEVEL SECURITY;"; done
  # The seed's own BEGIN/COMMIT is dropped: everything is one transaction here.
  grep -v '^BEGIN;$' /seed.sql | grep -v '^COMMIT;$'
  for t in $tables; do echo "ALTER TABLE $t FORCE ROW LEVEL SECURITY;"; done
  echo "COMMIT;"
} | psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q

echo "seeded"
