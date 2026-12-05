import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";

/** Rebuilds the *_test database from prisma/migrations so integration tests run against the real SQL (RLS included). */
export default async function setup() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    console.warn("[tests] TEST_DATABASE_URL not set: database integration tests will be SKIPPED");
    return;
  }
  if (!/\/[^/?]*_test(\?|$)/.test(url))
    throw new Error("TEST_DATABASE_URL must point at a database whose name ends in _test");
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    await c.query(
      "DROP SCHEMA public CASCADE; CREATE SCHEMA public; GRANT ALL ON SCHEMA public TO PUBLIC;",
    );
    const root = path.resolve("prisma/migrations");
    for (const d of readdirSync(root)
      .filter((x) => statSync(path.join(root, x)).isDirectory())
      .sort())
      await c.query(readFileSync(path.join(root, d, "migration.sql"), "utf8"));
  } finally {
    await c.end();
  }
}
