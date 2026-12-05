#!/bin/sh
# Applies /seed.sql to the database in DATABASE_URL, owner-side.
#
# Forced row-level security binds a table's owner too, and the migrator that owns the
# tables is not a superuser and does not bypass it. The temporary database is thrown
# away, so the seed turns FORCE off for its own inserts and turns it back on after,
# leaving the database as the migrations made it. The API's role is not the owner, so
# row-level security applies to it either way: what the test measures is unchanged.
set -eu

: "${DATABASE_URL:?DATABASE_URL is required}"

tables=$(psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -At -c \
  "select format('%I.%I', schemaname, tablename) from pg_tables
   where schemaname = 'public' and rowsecurity order by 1")

{
  echo "BEGIN;"
  for t in $tables; do echo "ALTER TABLE $t NO FORCE ROW LEVEL SECURITY;"; done
  # The seed's own BEGIN/COMMIT is dropped: everything is one transaction here.
  grep -v '^BEGIN;$' /seed.sql | grep -v '^COMMIT;$'
  for t in $tables; do echo "ALTER TABLE $t FORCE ROW LEVEL SECURITY;"; done
  echo "COMMIT;"
} | psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q

echo "seeded"
