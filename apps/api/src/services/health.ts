import { and, asc, eq, gte, ne, sql } from "drizzle-orm";
import { computeHealth, daysBetween, toISODate, type HealthConfig, type HealthInputs } from "@tendril/core";
import { companies, healthSnapshots } from "@tendril/db";
import { getDb } from "../lib/db";
import { getHealthConfig } from "../lib/settings";
import { enqueue } from "../lib/queue";
import { emitWebhook } from "./webhooks";

interface InputRow {
  id: string;
  name: string;
  seats: number | null;
  nps: number | null;
  open_tickets: number | null;
  payment_status: HealthInputs["paymentStatus"];
  last_activity_at: Date | string | null;
  health_band: "green" | "amber" | "red" | null;
  health_score: number | null;
  contact_count: number;
  active_users: number;
  ev_last: number;
  ev_prev: number;
  has_usage: boolean;
}

/** Load health inputs for one or all non-churned companies in a single query. */
export async function loadHealthInputs(now: Date, companyId?: string) {
  const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;
  const d30 = ts(new Date(now.getTime() - 30 * 86_400_000));
  const d60 = ts(new Date(now.getTime() - 60 * 86_400_000));
  const nowTs = ts(now);
  const rows = await getDb().execute<InputRow & Record<string, unknown>>(sql`
    select c.id, c.name, c.seats, c.nps, c.open_tickets, c.payment_status, c.last_activity_at,
           c.health_band, c.health_score,
           (select count(*)::int from contacts ct where ct.company_id = c.id) as contact_count,
           coalesce(e.active_users, 0)::int as active_users,
           coalesce(e.ev_last, 0)::int as ev_last,
           coalesce(e.ev_prev, 0)::int as ev_prev,
           exists (select 1 from events x where x.company_id = c.id and x.occurred_at <= ${nowTs}) as has_usage
    from companies c
    left join lateral (
      select count(distinct ev.contact_id) filter (where ev.occurred_at > ${d30}) as active_users,
             count(*) filter (where ev.occurred_at > ${d30}) as ev_last,
             count(*) filter (where ev.occurred_at <= ${d30}) as ev_prev
      from events ev
      where ev.company_id = c.id and ev.occurred_at > ${d60} and ev.occurred_at <= ${nowTs}
    ) e on true
    where c.status <> 'churned' ${companyId ? sql`and c.id = ${companyId}` : sql``}
  `);
  return rows.map((r) => {
    const last = r.last_activity_at ? new Date(r.last_activity_at) : null;
    const inputs: HealthInputs = {
      seats: r.seats,
      contactCount: r.contact_count,
      activeUsers30d: r.active_users,
      eventsLast30d: r.ev_last,
      eventsPrev30d: r.ev_prev,
      hasUsageData: r.has_usage,
      daysSinceLastActivity: last ? Math.max(0, daysBetween(last, now)) : null,
      nps: r.nps,
      openTickets: r.open_tickets,
      paymentStatus: r.payment_status,
    };
    return { id: r.id, name: r.name, previousBand: r.health_band, previousScore: r.health_score, inputs };
  });
}

export async function recalculateHealth(opts: { companyId?: string; now?: Date; config?: HealthConfig } = {}) {
  const now = opts.now ?? new Date();
  const config = opts.config ?? (await getHealthConfig());
  const db = getDb();
  const day = toISODate(now);
  const items = await loadHealthInputs(now, opts.companyId);
  let changedBands = 0;
  for (const item of items) {
    const result = computeHealth(item.inputs, config);
    await db
      .update(companies)
      .set({ healthScore: result.score, healthBand: result.band, healthUpdatedAt: now })
      .where(eq(companies.id, item.id));
    if (result.score !== null && result.band) {
      await db
        .insert(healthSnapshots)
        .values({ companyId: item.id, day, score: result.score, band: result.band, components: result.components })
        .onConflictDoUpdate({
          target: [healthSnapshots.companyId, healthSnapshots.day],
          set: { score: result.score, band: result.band, components: result.components },
        });
    }
    if (item.previousBand && result.band && item.previousBand !== result.band) {
      changedBands++;
      await emitWebhook("company.health_changed", {
        companyId: item.id,
        name: item.name,
        from: { score: item.previousScore, band: item.previousBand },
        to: { score: result.score, band: result.band },
        components: result.components,
      });
      if (result.band === "red") {
        await enqueue("slack.notify", {
          text: `:red_circle: *${item.name}* moved to red health (${item.previousScore ?? "?"} → ${result.score}).`,
        });
      }
    }
  }
  return { companies: items.length, changedBands };
}

export async function healthHistory(companyId: string, days = 180, now = new Date()) {
  const since = toISODate(new Date(now.getTime() - days * 86_400_000));
  return getDb()
    .select()
    .from(healthSnapshots)
    .where(and(eq(healthSnapshots.companyId, companyId), gte(healthSnapshots.day, since)))
    .orderBy(asc(healthSnapshots.day));
}

export async function healthDistribution() {
  const rows = await getDb()
    .select({
      band: companies.healthBand,
      n: sql<number>`count(*)::int`,
      mrr: sql<number>`coalesce(sum(${companies.mrrCents}),0)::bigint`,
    })
    .from(companies)
    .where(ne(companies.status, "churned"))
    .groupBy(companies.healthBand);
  return rows.map((r) => ({ band: r.band ?? "unscored", count: r.n, mrrCents: Number(r.mrr) }));
}
