-- Local dev only: creates the RLS-subject runtime role with a login. Use a secret manager password in real environments.
CREATE ROLE acculedger_app LOGIN PASSWORD 'acculedger_app' NOBYPASSRLS;
CREATE DATABASE acculedger_test OWNER acculedger;
