import { and, asc, eq, gt, gte, lte, ne, sql } from "drizzle-orm";
import {
  addMonthsUTC,
  classifyRevenueChange,
  computeRetention,
  monthlyMovements,
  startOfMonthUTC,
  toISODate,
} from "@tendril/core";
import { companies, revenueChanges } from "@tendril/db";
import { getDb } from "../lib/db";

/**
 * Record an MRR change for a company. Call this whenever MRR changes so that
 * retention metrics stay correct. Returns the movement type, or null if unchanged.
 */
export async function recordMrrChange(
  companyId: string,
  beforeCents: number,
  afterCents: number,
  source: string,
  occurredAt = new Date(),
  note?: string,
) {
  const db = getDb();
  const [prior] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(revenueChanges)
    .where(and(eq(revenueChanges.companyId, companyId), gt(revenueChanges.mrrAfterCents, 0)));
  const type = classifyRevenueChange(beforeCents, afterCents, (prior?.n ?? 0) > 0);
  if (!type) return null;
  await db.insert(revenueChanges).values({
    companyId,
    type,
    mrrBeforeCents: beforeCents,
    mrrAfterCents: afterCents,
    source,
    occurredAt,
    note,
  });
  return type;
}

export async function revenueOverview(now = new Date()) {
  const db = getDb();
  const yearAgo = new Date(now.getTime() - 365 * 86_400_000);
  const changes = await db
    .select({
      companyId: revenueChanges.companyId,
      type: revenueChanges.type,
      mrrBeforeCents: revenueChanges.mrrBeforeCents,
      mrrAfterCents: revenueChanges.mrrAfterCents,
      occurredAt: revenueChanges.occurredAt,
    })
    .from(revenueChanges)
    .where(lte(revenueChanges.occurredAt, now))
    .orderBy(asc(revenueChanges.occurredAt));

  const retention = computeRetention(changes, yearAgo, now);

  const firstMonth = startOfMonthUTC(addMonthsUTC(now, -11));
  const months = Array.from({ length: 12 }, (_, i) => toISODate(addMonthsUTC(firstMonth, i)).slice(0, 7));
  const movements = monthlyMovements(
    changes.filter((c) => c.occurredAt >= firstMonth),
    months,
  );

  const [totals] = await db
    .select({
      mrrCents: sql<number>`coalesce(sum(${companies.mrrCents}), 0)::bigint`,
      customers: sql<number>`count(*) filter (where ${companies.mrrCents} > 0)::int`,
    })
    .from(companies)
    .where(ne(companies.status, "churned"));

  return {
    mrrCents: Number(totals?.mrrCents ?? 0),
    arrCents: Number(totals?.mrrCents ?? 0) * 12,
    payingCustomers: totals?.customers ?? 0,
    retention,
    movements,
  };
}

export async function companyRevenueHistory(companyId: string) {
  return getDb()
    .select()
    .from(revenueChanges)
    .where(eq(revenueChanges.companyId, companyId))
    .orderBy(asc(revenueChanges.occurredAt));
}
