import { buildApp } from "./app";
import { env } from "./env";
import { closeDb } from "./lib/db";
import { closeQueue } from "./lib/queue";
import { ensureBootstrapAdmin } from "./services/auth";
import { runMigrations } from "@tendril/db/migrate";

async function main() {
  if (process.env.SKIP_MIGRATIONS !== "true") await runMigrations(env.databaseUrl);
  const app = await buildApp();
  await ensureBootstrapAdmin((m) => app.log.info(m));
  await app.listen({ port: env.port, host: env.host });

  const shutdown = async () => {
    await app.close();
    await closeQueue();
    await closeDb();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
