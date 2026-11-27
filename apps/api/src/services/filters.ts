import { and, sql, type SQL } from "drizzle-orm";
import { COMPANY_FIELDS, toISODate, type SegmentFilter } from "@tendril/core";
import { companies } from "@tendril/db";

const columns = {
  name: companies.name,
  domain: companies.domain,
  status: companies.status,
  plan: companies.plan,
  ownerId: companies.ownerId,
  mrrCents: companies.mrrCents,
  seats: companies.seats,
  healthScore: companies.healthScore,
  healthBand: companies.healthBand,
  renewalDate: companies.renewalDate,
  startDate: companies.startDate,
  lastActivityAt: companies.lastActivityAt,
  nps: companies.nps,
  openTickets: companies.openTickets,
  paymentStatus: companies.paymentStatus,
} as const;

export class FilterError extends Error {}

const CUSTOM_KEY = /^[a-z0-9_]{1,64}$/;

/** Compile a segment filter into a SQL condition on `companies`. All values are parameterised. */
export function compileFilter(f: SegmentFilter, now = new Date()): SQL {
  let target: SQL;
  let type: string;
  if (f.field.startsWith("custom.")) {
    const key = f.field.slice(7);
    if (!CUSTOM_KEY.test(key)) throw new FilterError(`Invalid custom field "${key}"`);
    target = sql`(${companies.custom} ->> ${key})`;
    type = "custom";
  } else {
    const def = COMPANY_FIELDS.find((d) => d.key === f.field);
    if (!def) throw new FilterError(`Unknown field "${f.field}"`);
    target = sql`${columns[def.key as keyof typeof columns]}`;
    type = def.type;
  }

  const v = f.value;
  const num = () => {
    const n = Number(v);
    if (!Number.isFinite(n)) throw new FilterError(`"${String(v)}" is not a number`);
    // Money is entered in whole currency units in the UI; stored as cents.
    return type === "money" ? Math.round(n * 100) : n;
  };
  const numericTarget = type === "custom" ? sql`nullif(${target}, '')::numeric` : target;
  const days = () => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) throw new FilterError("Days must be a whole number");
    return n;
  };

  switch (f.op) {
    case "eq":
      return type === "number" || type === "money" ? sql`${numericTarget} = ${num()}` : sql`${target}::text = ${String(v)}`;
    case "neq":
      return type === "number" || type === "money"
        ? sql`${numericTarget} is distinct from ${num()}`
        : sql`${target}::text is distinct from ${String(v)}`;
    case "gt":
      return sql`${numericTarget} > ${num()}`;
    case "gte":
      return sql`${numericTarget} >= ${num()}`;
    case "lt":
      return sql`${numericTarget} < ${num()}`;
    case "lte":
      return sql`${numericTarget} <= ${num()}`;
    case "contains":
      return sql`${target}::text ilike ${"%" + String(v ?? "").replace(/[\\%_]/g, (m) => "\\" + m) + "%"}`;
    case "in": {
      const list = Array.isArray(v) ? v : String(v ?? "").split(",").map((s) => s.trim());
      if (list.length === 0) return sql`false`;
      return sql`${target}::text in (${sql.join(
        list.map((x) => sql`${x}`),
        sql`, `,
      )})`;
    }
    case "is_empty":
      return sql`(${target} is null or ${target}::text = '')`;
    case "not_empty":
      return sql`(${target} is not null and ${target}::text <> '')`;
    case "within_next_days": {
      const today = toISODate(now);
      const until = toISODate(new Date(now.getTime() + days() * 86_400_000));
      return sql`(${target})::date between ${today}::date and ${until}::date`;
    }
    case "within_last_days": {
      const from = toISODate(new Date(now.getTime() - days() * 86_400_000));
      return sql`(${target})::date between ${from}::date and ${toISODate(now)}::date`;
    }
    case "older_than_days": {
      const before = toISODate(new Date(now.getTime() - days() * 86_400_000));
      return sql`(${target})::date < ${before}::date`;
    }
  }
}

export function compileFilters(filters: SegmentFilter[], now = new Date()): SQL | undefined {
  if (filters.length === 0) return undefined;
  return and(...filters.map((f) => compileFilter(f, now)));
}
