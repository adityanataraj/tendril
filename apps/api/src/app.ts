import cookie from "@fastify/cookie";
import { fastifyTRPCPlugin, type FastifyTRPCPluginOptions } from "@trpc/server/adapters/fastify";
import Fastify from "fastify";
import { ZodError } from "zod";
import { env } from "./env";
import { restRoutes } from "./rest/api";
import { oidcRoutes } from "./rest/oidc";
import { stripeWebhookRoutes } from "./rest/stripe-webhook";
import { appRouter, type AppRouter } from "./trpc/router";
import { createContext } from "./trpc/trpc";
import { FilterError } from "./services/filters";
import { getDb } from "./lib/db";
import { sql } from "drizzle-orm";

export async function buildApp(opts: { logger?: boolean } = {}) {
  const app = Fastify({
    logger: opts.logger ?? env.nodeEnv !== "test",
    bodyLimit: 12 * 1024 * 1024, // CSV imports
    trustProxy: true,
  });

  await app.register(cookie, { secret: env.secretKey });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({ error: "Invalid request", issues: err.issues });
    }
    if (err instanceof FilterError) return reply.code(400).send({ error: err.message });
    if (err instanceof SyntaxError) return reply.code(400).send({ error: "Malformed JSON" });
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    return reply.code(status).send({ error: status >= 500 ? "Internal error" : (err as Error).message });
  });

  app.get("/healthz", async () => {
    await getDb().execute(sql`select 1`);
    return { ok: true };
  });

  await app.register(fastifyTRPCPlugin, {
    prefix: "/trpc",
    trpcOptions: {
      router: appRouter,
      createContext,
      onError({ error, path }) {
        if (error.code === "INTERNAL_SERVER_ERROR") app.log.error({ err: error, path }, "tRPC error");
      },
    } satisfies FastifyTRPCPluginOptions<AppRouter>["trpcOptions"],
  });

  await app.register(restRoutes);
  await app.register(oidcRoutes);
  await app.register(stripeWebhookRoutes);
  return app;
}
