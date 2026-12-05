#!/usr/bin/env bash
# Rebuilds the *_test database from prisma/migrations and runs the SQL test suites in prisma/tests.
# Usage: TEST_DATABASE_URL=postgresql://<superuser>@host/db_test [TEST_OWNER_ROLE=acculedger_owner] scripts/test-sql.sh
# The superuser connection is needed only to SET ROLE between the migration owner and acculedger_app.
set -euo pipefail
: "${TEST_DATABASE_URL:?set TEST_DATABASE_URL (database name must end in _test)}"
[[ "$TEST_DATABASE_URL" =~ _test(\?|$) ]] || { echo "TEST_DATABASE_URL must point at a *_test database" >&2; exit 1; }
cd "$(dirname "$0")/.."
OWNER="${TEST_OWNER_ROLE:-}"
psql -X -q -v ON_ERROR_STOP=1 "$TEST_DATABASE_URL" -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public; GRANT ALL ON SCHEMA public TO PUBLIC;" ${OWNER:+-c "ALTER SCHEMA public OWNER TO $OWNER"}
for m in prisma/migrations/*/migration.sql; do
  # single transaction per migration, as Prisma and vitest.global-setup apply them
  psql -X -q -1 -v ON_ERROR_STOP=1 "$TEST_DATABASE_URL" ${OWNER:+-c "SET ROLE $OWNER"} -f "$m" >/dev/null
done
for t in prisma/tests/*.test.sql; do
  echo "── $t"
  sed "s/acculedger_owner/${OWNER:-$(psql -X -tA "$TEST_DATABASE_URL" -c 'select current_user')}/g" "$t" | psql -X -q -v ON_ERROR_STOP=1 "$TEST_DATABASE_URL" 2>&1 | sed 's/^psql:<stdin>:[0-9]*: //'
done
