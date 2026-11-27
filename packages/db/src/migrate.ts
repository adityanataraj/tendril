import { fileURLToPath } from "node:url";
import path from "node:path";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { createDb } from "./index";

export async function runMigrations(url = process.env.DATABASE_URL) {
  const { db, client } = createDb(url, { max: 1 });
  const here = path.dirname(fileURLToPath(import.meta.url));
  const migrationsFolder = process.env.MIGRATIONS_DIR ?? path.resolve(here, "../migrations");
  await migrate(db, { migrationsFolder });
  await client.end();
}
