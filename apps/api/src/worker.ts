import { Worker } from "bullmq";
import { env } from "./env";
import { jobHandlers } from "./jobs";
import { closeDb } from "./lib/db";
import { closeQueue, getQueue, QUEUE_NAME, redisConnection, type JobName } from "./lib/queue";

/**
 * Background worker: recalculates health, evaluates playbooks, syncs integrations
 * and delivers webhooks. Run one or more of these next to the API.
 */
async function main() {
  const queue = getQueue();

  // Recurring schedules (idempotent: safe to run on every boot / from several workers).
  await queue.upsertJobScheduler("health-hourly", { pattern: "5 * * * *" }, { name: "health.recalculate", data: {} });
  await queue.upsertJobScheduler("playbooks-hourly", { pattern: "15 * * * *" }, { name: "playbooks.evaluate", data: {} });
  await queue.upsertJobScheduler(
    "hubspot-sync",
    { pattern: "0 */6 * * *" },
    { name: "integrations.sync", data: { provider: "hubspot" } },
  );
  await queue.upsertJobScheduler(
    "stripe-sync",
    { pattern: "30 */6 * * *" },
    { name: "integrations.sync", data: { provider: "stripe" } },
  );

  const worker = new Worker(
    QUEUE_NAME,
    async (job) => {
      const handler = jobHandlers[job.name as JobName] as ((d: unknown) => Promise<unknown>) | undefined;
      if (!handler) throw new Error(`No handler for job ${job.name}`);
      return handler(job.data);
    },
    { connection: redisConnection(), concurrency: Number(process.env.WORKER_CONCURRENCY ?? 4) },
  );

  worker.on("completed", (job, result) => {
    if (env.nodeEnv !== "test") console.log(`[worker] ${job.name} done`, result ? JSON.stringify(result).slice(0, 200) : "");
  });
  worker.on("failed", (job, err) => console.error(`[worker] ${job?.name} failed (attempt ${job?.attemptsMade}):`, err.message));

  console.log(`[worker] listening on queue "${QUEUE_NAME}"`);

  const shutdown = async () => {
    console.log("[worker] shutting down");
    await worker.close();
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
