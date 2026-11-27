import { Queue, type JobsOptions } from "bullmq";
import { Redis } from "ioredis";
import { env } from "../env";

export const QUEUE_NAME = "tendril";

export type JobMap = {
  "health.recalculate": { companyId?: string };
  "playbooks.evaluate": { playbookId?: string };
  "integrations.sync": { provider: "hubspot" | "stripe"; stripeCustomerId?: string };
  "webhook.deliver": { webhookId: string; event: string; body: string };
  "slack.notify": { text: string };
};
export type JobName = keyof JobMap;
export type JobHandlers = { [K in JobName]: (data: JobMap[K]) => Promise<unknown> };

let connection: Redis | null = null;
let queue: Queue | null = null;
let inlineHandlers: Partial<JobHandlers> | null = null;
const inlineLog: { name: JobName; data: unknown }[] = [];

export function redisConnection(): Redis {
  if (!connection) connection = new Redis(env.redisUrl, { maxRetriesPerRequest: null });
  return connection;
}

export function getQueue(): Queue {
  if (!queue) queue = new Queue(QUEUE_NAME, { connection: redisConnection() });
  return queue;
}

/** In inline mode (tests), jobs run immediately in-process with these handlers. */
export function setInlineHandlers(handlers: Partial<JobHandlers>) {
  inlineHandlers = handlers;
}

export function inlineJobLog() {
  return inlineLog;
}

export async function enqueue<K extends JobName>(name: K, data: JobMap[K], opts?: JobsOptions): Promise<void> {
  if (env.queueMode === "inline") {
    inlineLog.push({ name, data });
    const handler = inlineHandlers?.[name] as ((d: JobMap[K]) => Promise<unknown>) | undefined;
    if (handler) {
      try {
        await handler(data);
      } catch (err) {
        // Mirror BullMQ: a failing job doesn't fail the caller.
        console.error(`[inline job ${name}]`, err);
      }
    }
    return;
  }
  try {
    await getQueue().add(name, data, { removeOnComplete: 1000, removeOnFail: 5000, ...opts });
  } catch (err) {
    console.error(`Failed to enqueue ${name}`, err);
  }
}

export async function closeQueue() {
  await queue?.close();
  queue = null;
  await connection?.quit().catch(() => {});
  connection = null;
}
