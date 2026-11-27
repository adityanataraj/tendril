import { TRPCError } from "@trpc/server";
import { desc, eq, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { healthConfigSchema, ROLES, WEBHOOK_EVENTS } from "@tendril/core";
import { apiKeys, auditLog, customFieldDefs, sessions, users, webhooks } from "@tendril/db";
import { audit } from "../../lib/audit";
import { randomToken } from "../../lib/crypto";
import { getDb } from "../../lib/db";
import { enqueue } from "../../lib/queue";
import { getHealthConfig, getIntegration, saveIntegration, setSetting, type IntegrationProvider } from "../../lib/settings";
import { createApiKey, createUser, setPassword } from "../../services/auth";
import { recalculateHealth } from "../../services/health";
import { assertSafeWebhookUrl, deliverWebhook } from "../../services/webhooks";
import { notifySlack } from "../../integrations/slack";
import { syncHubSpot } from "../../integrations/hubspot";
import { syncStripe } from "../../integrations/stripe";
import { env } from "../../env";
import { adminProcedure, authedProcedure, router } from "../trpc";

const idInput = z.object({ id: z.string().uuid() });

export const usersRouter = router({
  /** Everyone can see the team (for owner/assignee pickers). */
  list: authedProcedure.query(() =>
    getDb()
      .select({ id: users.id, name: users.name, email: users.email, role: users.role, active: users.active, lastLoginAt: users.lastLoginAt })
      .from(users)
      .orderBy(users.name),
  ),
  create: adminProcedure
    .input(
      z.object({
        email: z.string().email(),
        name: z.string().trim().min(1).max(200),
        role: z.enum(ROLES),
        password: z.string().min(10).max(500).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [exists] = await getDb().select({ id: users.id }).from(users).where(eq(users.email, input.email.toLowerCase()));
      if (exists) throw new TRPCError({ code: "CONFLICT", message: "A user with that email already exists" });
      const u = await createUser(input);
      await audit(ctx.actor, "user.created", "user", u.id, { email: u.email, role: u.role });
      return u;
    }),
  update: adminProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        name: z.string().trim().min(1).max(200).optional(),
        role: z.enum(ROLES).optional(),
        active: z.boolean().optional(),
        password: z.string().min(10).max(500).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { id, password, ...rest } = input;
      if (id === ctx.user.id && (rest.role && rest.role !== "admin" || rest.active === false)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "You can't demote or deactivate yourself" });
      }
      const db = getDb();
      if (Object.keys(rest).length) await db.update(users).set(rest).where(eq(users.id, id));
      if (password) await setPassword(id, password);
      if (rest.active === false) await db.delete(sessions).where(eq(sessions.userId, id));
      await audit(ctx.actor, "user.updated", "user", id, { ...rest, password: password ? "changed" : undefined });
      return { ok: true };
    }),
});

export const apiKeysRouter = router({
  list: adminProcedure.query(() =>
    getDb()
      .select({
        id: apiKeys.id,
        name: apiKeys.name,
        prefix: apiKeys.prefix,
        lastUsedAt: apiKeys.lastUsedAt,
        createdAt: apiKeys.createdAt,
      })
      .from(apiKeys)
      .where(isNull(apiKeys.revokedAt))
      .orderBy(desc(apiKeys.createdAt)),
  ),
  /** The secret is returned once, here. */
  create: adminProcedure.input(z.object({ name: z.string().trim().min(1).max(100) })).mutation(async ({ ctx, input }) => {
    const k = await createApiKey(input.name, ctx.user.id);
    await audit(ctx.actor, "api_key.created", "api_key", k.id, { name: k.name, prefix: k.prefix });
    return k;
  }),
  revoke: adminProcedure.input(idInput).mutation(async ({ ctx, input }) => {
    await getDb().update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, input.id));
    await audit(ctx.actor, "api_key.revoked", "api_key", input.id);
    return { ok: true };
  }),
});

export const settingsRouter = router({
  health: authedProcedure.query(() => getHealthConfig()),
  updateHealth: adminProcedure.input(healthConfigSchema).mutation(async ({ ctx, input }) => {
    await setSetting("health", input);
    await audit(ctx.actor, "settings.health_updated", "settings", "health", input);
    await recalculateHealth({ config: input });
    return input;
  }),

  customFields: authedProcedure.query(() => getDb().select().from(customFieldDefs).orderBy(customFieldDefs.label)),
  createCustomField: adminProcedure
    .input(
      z.object({
        entity: z.enum(["company", "contact"]).default("company"),
        key: z.string().regex(/^[a-z0-9_]{1,64}$/, "Use lowercase letters, numbers and underscores"),
        label: z.string().trim().min(1).max(100),
        type: z.enum(["text", "number", "date", "boolean", "select"]),
        options: z.array(z.string().trim().min(1)).max(100).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const [f] = await getDb().insert(customFieldDefs).values(input).returning();
        await audit(ctx.actor, "custom_field.created", "custom_field", f.id, input);
        return f;
      } catch {
        throw new TRPCError({ code: "CONFLICT", message: `A field with key "${input.key}" already exists` });
      }
    }),
  deleteCustomField: adminProcedure.input(idInput).mutation(async ({ ctx, input }) => {
    await getDb().delete(customFieldDefs).where(eq(customFieldDefs.id, input.id));
    await audit(ctx.actor, "custom_field.deleted", "custom_field", input.id);
    return { ok: true };
  }),

  audit: adminProcedure
    .input(z.object({ entityType: z.string().optional(), entityId: z.string().optional(), before: z.number().int().optional(), limit: z.number().int().min(1).max(200).default(50) }))
    .query(async ({ input }) => {
      const conds = [];
      if (input.entityType) conds.push(eq(auditLog.entityType, input.entityType));
      if (input.entityId) conds.push(eq(auditLog.entityId, input.entityId));
      if (input.before) conds.push(lt(auditLog.id, input.before));
      return getDb()
        .select({ entry: auditLog, userName: users.name })
        .from(auditLog)
        .leftJoin(users, eq(users.id, auditLog.userId))
        .where(conds.length ? sql.join(conds, sql` and `) : undefined)
        .orderBy(desc(auditLog.id))
        .limit(input.limit)
        .then((rows) => rows.map((r) => ({ ...r.entry, userName: r.userName })));
    }),
});

export const webhooksRouter = router({
  list: adminProcedure.query(() => getDb().select().from(webhooks).orderBy(desc(webhooks.createdAt))),
  create: adminProcedure
    .input(z.object({ url: z.string().url().max(2000), events: z.array(z.enum(WEBHOOK_EVENTS)).default([]) }))
    .mutation(async ({ ctx, input }) => {
      try {
        await assertSafeWebhookUrl(input.url);
      } catch (e) {
        throw new TRPCError({ code: "BAD_REQUEST", message: (e as Error).message });
      }
      const [w] = await getDb()
        .insert(webhooks)
        .values({ ...input, secret: `whsec_${randomToken(24)}` })
        .returning();
      await audit(ctx.actor, "webhook.created", "webhook", w.id, { url: w.url });
      return w;
    }),
  update: adminProcedure
    .input(z.object({ id: z.string().uuid(), enabled: z.boolean().optional(), events: z.array(z.enum(WEBHOOK_EVENTS)).optional() }))
    .mutation(async ({ ctx, input }) => {
      const { id, ...rest } = input;
      await getDb().update(webhooks).set(rest).where(eq(webhooks.id, id));
      await audit(ctx.actor, "webhook.updated", "webhook", id, rest);
      return { ok: true };
    }),
  delete: adminProcedure.input(idInput).mutation(async ({ ctx, input }) => {
    await getDb().delete(webhooks).where(eq(webhooks.id, input.id));
    await audit(ctx.actor, "webhook.deleted", "webhook", input.id);
    return { ok: true };
  }),
  test: adminProcedure.input(idInput).mutation(async ({ input }) => {
    try {
      const body = JSON.stringify({ event: "test", createdAt: new Date().toISOString(), data: { hello: "from Tendril" } });
      return await deliverWebhook(input.id, "test", body);
    } catch (e) {
      throw new TRPCError({ code: "BAD_REQUEST", message: (e as Error).message });
    }
  }),
});

const PROVIDERS = ["hubspot", "stripe", "slack"] as const;

function publicView(provider: IntegrationProvider, rec: Awaited<ReturnType<typeof getIntegration>>) {
  return {
    provider,
    enabled: rec?.enabled ?? false,
    connected: Object.keys(rec?.secrets ?? {}).length > 0,
    configuredSecrets: Object.keys(rec?.secrets ?? {}),
    options: rec?.options ?? {},
    lastSyncAt: rec?.lastSyncAt ?? null,
    lastError: rec?.lastError ?? null,
    lastResult: rec?.lastResult ?? null,
  };
}

export const integrationsRouter = router({
  list: adminProcedure.query(async () => {
    const out = [];
    for (const p of PROVIDERS) out.push(publicView(p, await getIntegration(p)));
    return {
      integrations: out,
      stripeWebhookUrl: `${env.appUrl}/v1/integrations/stripe/webhook`,
    };
  }),
  save: adminProcedure
    .input(
      z.object({
        provider: z.enum(PROVIDERS),
        enabled: z.boolean(),
        // Empty string = keep existing; null = remove.
        secrets: z.record(z.string().max(2000).nullable()).default({}),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.provider === "slack" && input.secrets.webhookUrl && !input.secrets.webhookUrl.startsWith("https://hooks.slack.com/")) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Slack webhook URLs start with https://hooks.slack.com/" });
      }
      const rec = await saveIntegration(input.provider, { enabled: input.enabled, secrets: input.secrets });
      await audit(ctx.actor, "integration.updated", "integration", input.provider, {
        enabled: input.enabled,
        secretsChanged: Object.keys(input.secrets).filter((k) => input.secrets[k] !== ""),
      });
      return publicView(input.provider, rec);
    }),
  syncNow: adminProcedure.input(z.object({ provider: z.enum(["hubspot", "stripe"]) })).mutation(async ({ input }) => {
    try {
      const result = input.provider === "hubspot" ? await syncHubSpot() : await syncStripe();
      await enqueue("health.recalculate", {});
      return result;
    } catch (e) {
      throw new TRPCError({ code: "BAD_REQUEST", message: (e as Error).message });
    }
  }),
  testSlack: adminProcedure.mutation(async () => {
    try {
      const r = await notifySlack(":seedling: Tendril is connected to this channel.");
      if ("skipped" in r) throw new Error("Slack is not enabled or has no webhook URL");
      return r;
    } catch (e) {
      throw new TRPCError({ code: "BAD_REQUEST", message: (e as Error).message });
    }
  }),
});
