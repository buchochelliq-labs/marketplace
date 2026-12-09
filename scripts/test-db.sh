#!/usr/bin/env bash
# Applies the migrations to a scratch database on a plain Postgres (with a
# stub of Supabase's auth schema) and runs supabase/tests/*.test.sql.
#   PGHOST=... PGPORT=... PGUSER=... scripts/test-db.sh
set -euo pipefail
cd "$(dirname "$0")/.."
db="${TEST_DB:-hub_test}"
dropdb --if-exists "$db" && createdb "$db"
run() { psql -q -X -v ON_ERROR_STOP=1 -d "$db" -f "$1"; }
run supabase/tests/auth-stub.sql
for f in supabase/migrations/*.sql; do run "$f"; done
for f in supabase/tests/*.test.sql; do echo "== $f"; run "$f"; done
echo "database tests passed"
