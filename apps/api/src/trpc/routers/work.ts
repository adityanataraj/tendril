import { TRPCError } from "@trpc/server";
import { and, desc, eq, or, sql } from "drizzle-orm";
import { z } from "zod";
import { playbookStepSchema, playbookTriggerSchema, segmentFilterSchema } from "@tendril/core";
import { companies, playbookRuns, playbooks, segments, tasks } from "@tendril/db";
import { audit } from "../../lib/audit";
import { getDb } from "../../lib/db";
import { createTask, deleteTask, listTasks, listTasksSchema, taskInputSchema, updateTask } from "../../services/crm";
import { healthDistribution } from "../../services/health";
import { evaluatePlaybooks, previewPlaybook } from "../../services/playbooks";
import { revenueOverview } from "../../services/revenue";
import { renewals } from "../../services/companies";
import { adminProcedure, authedProcedure, csmProcedure, router } from "../trpc";

const idInput = z.object({ id: z.string().uuid() });

export const tasksRouter = router({
  list: authedProcedure.input(listTasksSchema).query(({ input }) => listTasks(input)),
  create: csmProcedure.input(taskInputSchema).mutation(({ ctx, input }) => createTask(input, ctx.actor)),
  update: csmProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        patch: taskInputSchema.partial().extend({ status: z.enum(["open", "done"]).optional() }),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const t = await updateTask(input.id, input.patch, ctx.actor);
      if (!t) throw new TRPCError({ code: "NOT_FOUND" });
      return t;
    }),
  delete: csmProcedure.input(idInput).mutation(({ ctx, input }) => deleteTask(input.id, ctx.actor)),
});

const playbookInput = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).nullish(),
  enabled: z.boolean().default(true),
  trigger: playbookTriggerSchema,
  steps: z.array(playbookStepSchema).min(1).max(20),
  cooldownDays: z.number().int().min(1).max(365).default(30),
  notifySlack: z.boolean().default(false),
});

export const playbooksRouter = router({
  list: authedProcedure.query(async () => {
    const db = getDb();
    const list = await db.select().from(playbooks).orderBy(playbooks.name);
    const stats = await db
      .select({
        playbookId: playbookRuns.playbookId,
        runs: sql<number>`count(*)::int`,
        last: sql<Date | null>`max(${playbookRuns.triggeredAt})`,
      })
      .from(playbookRuns)
      .groupBy(playbookRuns.playbookId);
    const byId = new Map(stats.map((s) => [s.playbookId, s]));
    return list.map((p) => ({ ...p, runs: byId.get(p.id)?.runs ?? 0, lastRunAt: byId.get(p.id)?.last ?? null }));
  }),
  get: authedProcedure.input(idInput).query(async ({ input }) => {
    const db = getDb();
    const [p] = await db.select().from(playbooks).where(eq(playbooks.id, input.id));
    if (!p) throw new TRPCError({ code: "NOT_FOUND" });
    const runs = await db
      .select({ run: playbookRuns, companyName: companies.name })
      .from(playbookRuns)
      .innerJoin(companies, eq(companies.id, playbookRuns.companyId))
      .where(eq(playbookRuns.playbookId, input.id))
      .orderBy(desc(playbookRuns.triggeredAt))
      .limit(50);
    return { ...p, recentRuns: runs.map((r) => ({ ...r.run, companyName: r.companyName })) };
  }),
  create: adminProcedure.input(playbookInput).mutation(async ({ ctx, input }) => {
    const [p] = await getDb().insert(playbooks).values(input).returning();
    await audit(ctx.actor, "playbook.created", "playbook", p.id, { name: p.name });
    return p;
  }),
  update: adminProcedure
    .input(z.object({ id: z.string().uuid(), data: playbookInput.partial() }))
    .mutation(async ({ ctx, input }) => {
      const [p] = await getDb().update(playbooks).set(input.data).where(eq(playbooks.id, input.id)).returning();
      if (!p) throw new TRPCError({ code: "NOT_FOUND" });
      await audit(ctx.actor, "playbook.updated", "playbook", p.id, input.data);
      return p;
    }),
  delete: adminProcedure.input(idInput).mutation(async ({ ctx, input }) => {
    await getDb().delete(playbooks).where(eq(playbooks.id, input.id));
    await audit(ctx.actor, "playbook.deleted", "playbook", input.id);
    return { ok: true };
  }),
  preview: authedProcedure.input(z.object({ trigger: playbookTriggerSchema })).query(({ input }) => previewPlaybook(input.trigger)),
  runNow: adminProcedure.input(idInput).mutation(({ input }) => evaluatePlaybooks({ playbookId: input.id })),
});

export const segmentsRouter = router({
  list: authedProcedure.query(({ ctx }) =>
    getDb()
      .select()
      .from(segments)
      .where(or(eq(segments.shared, true), eq(segments.createdBy, ctx.user.id)))
      .orderBy(segments.name),
  ),
  create: csmProcedure
    .input(z.object({ name: z.string().trim().min(1).max(100), filters: z.array(segmentFilterSchema).max(20), shared: z.boolean().default(true) }))
    .mutation(async ({ ctx, input }) => {
      const [s] = await getDb().insert(segments).values({ ...input, createdBy: ctx.user.id }).returning();
      return s;
    }),
  delete: csmProcedure.input(idInput).mutation(async ({ ctx, input }) => {
    const db = getDb();
    const [s] = await db.select().from(segments).where(eq(segments.id, input.id));
    if (!s) return { ok: true };
    if (s.createdBy !== ctx.user.id && ctx.user.role !== "admin") {
      throw new TRPCError({ code: "FORBIDDEN", message: "Only the creator or an admin can delete this segment" });
    }
    await db.delete(segments).where(eq(segments.id, input.id));
    return { ok: true };
  }),
});

export const dashboardRouter = router({
  overview: authedProcedure.query(async ({ ctx }) => {
    const db = getDb();
    const [revenue, health, upcoming, myTasks] = await Promise.all([
      revenueOverview(),
      healthDistribution(),
      renewals(90),
      db
        .select({
          open: sql<number>`count(*)::int`,
          overdue: sql<number>`count(*) filter (where ${tasks.dueDate} < current_date)::int`,
        })
        .from(tasks)
        .where(and(eq(tasks.assigneeId, ctx.user.id), eq(tasks.status, "open"))),
    ]);
    const atRisk = health.find((h) => h.band === "red");
    return {
      revenue,
      health,
      atRiskMrrCents: atRisk?.mrrCents ?? 0,
      upcomingRenewals: upcoming.slice(0, 15),
      renewingMrrCents: upcoming.reduce((s, c) => s + c.mrrCents, 0),
      myTasks: myTasks[0] ?? { open: 0, overdue: 0 },
    };
  }),
});
