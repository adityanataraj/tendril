import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import superjson from "superjson";
import type { Role } from "@tendril/core";
import { buildApp } from "../app";
import type { Actor } from "../lib/audit";
import { getDb } from "../lib/db";
import { createApiKey, createUser } from "../services/auth";
import { appRouter } from "../trpc/router";
import { jobHandlers } from "../jobs";
import { setInlineHandlers } from "../lib/queue";

// Run background jobs inline, but never call real third-party APIs from tests.
setInlineHandlers({ ...jobHandlers, "integrations.sync": async () => ({ skipped: true }), "slack.notify": async () => ({ skipped: true }) });

export async function resetDb() {
  await getDb().execute(sql`
    truncate users, sessions, api_keys, companies, contacts, activities, events, health_snapshots,
      revenue_changes, playbooks, playbook_runs, tasks, segments, custom_field_defs, settings,
      webhooks, audit_log restart identity cascade
  `);
}

let app: FastifyInstance | null = null;
export async function getApp() {
  app ??= await buildApp({ logger: false });
  return app;
}

export async function makeUser(role: Role = "admin", email = `${role}@test.dev`) {
  return createUser({ email, name: role, role, password: "correct horse battery" });
}

/** A tRPC caller acting as the given user, bypassing HTTP. */
export function callerFor(user: { id: string; email: string; name: string; role: Role; active: boolean }) {
  const cookies: Record<string, string> = {};
  const res = {
    setCookie: (k: string, v: string) => (cookies[k] = v),
    clearCookie: (k: string) => delete cookies[k],
  };
  return appRouter.createCaller({ req: {} as never, res: res as never, user, sessionToken: undefined });
}

export function actorFor(user: { id: string; email: string }): Actor {
  return { userId: user.id, label: `user:${user.email}` };
}

export async function apiKey() {
  return (await createApiKey("test", null)).secret;
}

/** Call a tRPC procedure over HTTP with superjson encoding. */
export async function trpcHttp(
  procedure: string,
  input: unknown,
  opts: { cookie?: string; method?: "query" | "mutation" } = {},
) {
  const a = await getApp();
  const payload = superjson.serialize(input);
  const res =
    opts.method === "query"
      ? await a.inject({
          method: "GET",
          url: `/trpc/${procedure}?input=${encodeURIComponent(JSON.stringify(payload))}`,
          headers: opts.cookie ? { cookie: opts.cookie } : {},
        })
      : await a.inject({
          method: "POST",
          url: `/trpc/${procedure}`,
          payload,
          headers: { "content-type": "application/json", ...(opts.cookie ? { cookie: opts.cookie } : {}) },
        });
  const body = res.json() as { result?: { data: { json: unknown } }; error?: { json: { message: string; data: { code: string } } } };
  return {
    status: res.statusCode,
    data: body.result ? superjson.deserialize(body.result.data as never) : undefined,
    error: body.error?.json,
    setCookie: res.headers["set-cookie"],
  };
}
