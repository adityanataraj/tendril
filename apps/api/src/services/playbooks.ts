import { and, desc, eq, gte, sql } from "drizzle-orm";
import {
  buildTaskDrafts,
  describeTrigger,
  evaluateTrigger,
  isInCooldown,
  toISODate,
  type CompanyState,
} from "@tendril/core";
import { companies, healthSnapshots, playbookRuns, playbooks, tasks, type Playbook } from "@tendril/db";
import { audit, SYSTEM } from "../lib/audit";
import { getDb } from "../lib/db";
import { enqueue } from "../lib/queue";
import { loadHealthInputs } from "./health";
import { emitWebhook } from "./webhooks";

async function loadStates(now: Date): Promise<CompanyState[]> {
  const db = getDb();
  const inputs = new Map((await loadHealthInputs(now)).map((i) => [i.id, i.inputs]));
  const list = await db.select().from(companies).where(sql`${companies.status} <> 'churned'`);
  const since = toISODate(new Date(now.getTime() - 90 * 86_400_000));
  const snaps = await db
    .select({ companyId: healthSnapshots.companyId, day: healthSnapshots.day, score: healthSnapshots.score })
    .from(healthSnapshots)
    .where(gte(healthSnapshots.day, since));
  const history = new Map<string, { day: string; score: number }[]>();
  for (const s of snaps) {
    const arr = history.get(s.companyId) ?? [];
    arr.push({ day: s.day, score: s.score });
    history.set(s.companyId, arr);
  }
  return list.map((c) => {
    const i = inputs.get(c.id);
    return {
      id: c.id,
      name: c.name,
      ownerId: c.ownerId,
      status: c.status,
      healthScore: c.healthScore,
      healthHistory: history.get(c.id) ?? [],
      renewalDate: c.renewalDate,
      startDate: c.startDate,
      daysSinceLastActivity: i?.daysSinceLastActivity ?? null,
      eventsLast30d: i?.eventsLast30d ?? 0,
      eventsPrev30d: i?.eventsPrev30d ?? 0,
      paymentStatus: c.paymentStatus,
    };
  });
}

async function lastRun(playbookId: string, companyId: string) {
  const [run] = await getDb()
    .select({ at: playbookRuns.triggeredAt })
    .from(playbookRuns)
    .where(and(eq(playbookRuns.playbookId, playbookId), eq(playbookRuns.companyId, companyId)))
    .orderBy(desc(playbookRuns.triggeredAt))
    .limit(1);
  return run?.at ?? null;
}

export async function runPlaybook(pb: Playbook, state: CompanyState, reason: string, now: Date) {
  const db = getDb();
  const result = await db.transaction(async (tx) => {
    const [run] = await tx.insert(playbookRuns).values({ playbookId: pb.id, companyId: state.id, reason, triggeredAt: now }).returning();
    const drafts = buildTaskDrafts(pb.steps, state, now);
    const created = drafts.length
      ? await tx
          .insert(tasks)
          .values(drafts.map((d) => ({ ...d, companyId: state.id, playbookRunId: run.id })))
          .returning()
      : [];
    return { run, created };
  });
  await audit(SYSTEM, "playbook.triggered", "company", state.id, { playbook: pb.name, reason, tasks: result.created.length });
  await emitWebhook("playbook.triggered", { playbookId: pb.id, playbook: pb.name, companyId: state.id, company: state.name, reason });
  for (const t of result.created) await emitWebhook("task.created", t);
  if (pb.notifySlack) {
    await enqueue("slack.notify", {
      text: `:seedling: Playbook *${pb.name}* started for *${state.name}*: ${reason}. ${result.created.length} task(s) created.`,
    });
  }
  return result;
}

/** Evaluate enabled playbooks against all active companies and start any that fire. */
export async function evaluatePlaybooks(opts: { playbookId?: string; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const db = getDb();
  const list = await db
    .select()
    .from(playbooks)
    .where(opts.playbookId ? eq(playbooks.id, opts.playbookId) : eq(playbooks.enabled, true));
  if (list.length === 0) return { evaluated: 0, started: 0 };
  const states = await loadStates(now);
  let started = 0;
  for (const pb of list) {
    if (!pb.enabled) continue;
    for (const state of states) {
      const r = evaluateTrigger(pb.trigger, state, now);
      if (!r.fired) continue;
      if (isInCooldown(await lastRun(pb.id, state.id), pb.cooldownDays, now)) continue;
      await runPlaybook(pb, state, r.reason, now);
      started++;
    }
  }
  return { evaluated: list.length * states.length, started };
}

/** Which companies would this trigger match right now? Used for the editor preview. */
export async function previewPlaybook(trigger: Playbook["trigger"], now = new Date()) {
  const states = await loadStates(now);
  return states
    .map((s) => ({ id: s.id, name: s.name, ...evaluateTrigger(trigger, s, now) }))
    .filter((r) => r.fired)
    .map(({ id, name, reason }) => ({ id, name, reason }));
}

export { describeTrigger };
