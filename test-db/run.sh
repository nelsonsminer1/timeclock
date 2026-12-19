#!/usr/bin/env bash
# Runs the migrations and the SQL tests against a throwaway local database.
# Needs a local Postgres 15+ you can reach with psql as a superuser, e.g.
#   PGHOST=localhost PGUSER=postgres npm run test:db
set -euo pipefail
cd "$(dirname "$0")/.."
bash test-db/check-where.sh
DB=${TEST_DB:-timeclock_test}
export PGOPTIONS="-c client_min_messages=warning"
psql -q -v ON_ERROR_STOP=1 -d postgres -c "drop database if exists $DB" -c "create database $DB"
run() { psql -q -X -v ON_ERROR_STOP=1 -d "$DB" -f "$1"; }
run test-db/supabase-stubs.sql
for pass in 1 2; do                                     # every migration must be safe to run twice
  for m in supabase/migrations/*.sql; do run "$m"; done
done
run test-db/tests.sql
echo "database tests passed"
