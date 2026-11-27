import { createDb, type Database } from "@tendril/db";
import { env } from "../env";

let instance: ReturnType<typeof createDb> | null = null;

export function getDb(): Database {
  if (!instance) instance = createDb(env.databaseUrl);
  return instance.db;
}

export async function closeDb() {
  if (instance) {
    await instance.client.end({ timeout: 5 });
    instance = null;
  }
}
