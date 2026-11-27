import postgres from "postgres";
import { runMigrations } from "@tendril/db/migrate";

/** Recreate the test database's schema once per test run. */
export default async function setup() {
  const url = process.env.TEST_DATABASE_URL ?? "postgres://tendril:tendril@localhost:5432/tendril_test";
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  await sql.unsafe("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;");
  await sql.end();
  await runMigrations(url);
}
