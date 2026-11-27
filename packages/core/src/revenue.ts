export type RevenueChangeType = "new" | "expansion" | "contraction" | "churn" | "reactivation";

export interface RevenueChangeLike {
  companyId: string;
  mrrBeforeCents: number;
  mrrAfterCents: number;
  occurredAt: Date;
}

/** Decide what kind of movement an MRR change is. Returns null for no change. */
export function classifyRevenueChange(
  beforeCents: number,
  afterCents: number,
  hadRevenueBefore: boolean,
): RevenueChangeType | null {
  if (beforeCents === afterCents) return null;
  if (beforeCents === 0 && afterCents > 0) return hadRevenueBefore ? "reactivation" : "new";
  if (afterCents === 0) return "churn";
  return afterCents > beforeCents ? "expansion" : "contraction";
}

export interface RetentionResult {
  /** MRR at period start of companies that were paying then. */
  startingMrrCents: number;
  /** MRR at period end of that same cohort. */
  endingCohortMrrCents: number;
  expansionCents: number;
  contractionCents: number;
  churnCents: number;
  /** MRR at period end from companies not paying at start (new + reactivated). */
  newMrrCents: number;
  churnedCompanies: number;
  /** Net revenue retention, e.g. 1.08 = 108%. Null if no starting cohort. */
  nrr: number | null;
  /** Gross revenue retention (excludes expansion), max 1. */
  grr: number | null;
}

function mrrAt(history: RevenueChangeLike[], at: Date): number {
  // history is sorted ascending by occurredAt
  let mrr = 0;
  for (const c of history) {
    if (c.occurredAt.getTime() <= at.getTime()) mrr = c.mrrAfterCents;
    else break;
  }
  return mrr;
}

/**
 * Cohort-based retention between two instants. Uses each company's MRR at
 * `start` and at `end`, so intra-period ups and downs net out.
 */
export function computeRetention(changes: RevenueChangeLike[], start: Date, end: Date): RetentionResult {
  const byCompany = new Map<string, RevenueChangeLike[]>();
  for (const c of changes) {
    const list = byCompany.get(c.companyId) ?? [];
    list.push(c);
    byCompany.set(c.companyId, list);
  }
  const r: RetentionResult = {
    startingMrrCents: 0,
    endingCohortMrrCents: 0,
    expansionCents: 0,
    contractionCents: 0,
    churnCents: 0,
    newMrrCents: 0,
    churnedCompanies: 0,
    nrr: null,
    grr: null,
  };
  let retainedCapped = 0;
  for (const history of byCompany.values()) {
    history.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
    const s = mrrAt(history, start);
    const e = mrrAt(history, end);
    if (s > 0) {
      r.startingMrrCents += s;
      r.endingCohortMrrCents += e;
      retainedCapped += Math.min(s, e);
      if (e === 0) {
        r.churnCents += s;
        r.churnedCompanies += 1;
      } else if (e < s) r.contractionCents += s - e;
      else if (e > s) r.expansionCents += e - s;
    } else if (e > 0) {
      r.newMrrCents += e;
    }
  }
  if (r.startingMrrCents > 0) {
    r.nrr = r.endingCohortMrrCents / r.startingMrrCents;
    r.grr = retainedCapped / r.startingMrrCents;
  }
  return r;
}

export interface MonthlyMovement {
  month: string; // YYYY-MM
  new: number;
  expansion: number;
  contraction: number;
  churn: number;
  reactivation: number;
  net: number;
}

/** Sum MRR movements (in cents) per calendar month, signed (churn/contraction negative). */
export function monthlyMovements(
  changes: (RevenueChangeLike & { type: RevenueChangeType })[],
  months: string[],
): MonthlyMovement[] {
  const rows = new Map<string, MonthlyMovement>(
    months.map((m) => [m, { month: m, new: 0, expansion: 0, contraction: 0, churn: 0, reactivation: 0, net: 0 }]),
  );
  for (const c of changes) {
    const m = c.occurredAt.toISOString().slice(0, 7);
    const row = rows.get(m);
    if (!row) continue;
    const delta = c.mrrAfterCents - c.mrrBeforeCents;
    row[c.type] += delta;
    row.net += delta;
  }
  return [...rows.values()];
}
