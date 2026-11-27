import { and, asc, desc, eq, ilike, ne, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { parseCompaniesCsv, segmentFilterSchema, toCsv, type CompanyImportRow } from "@tendril/core";
import { companies, customFieldDefs, users, type Company } from "@tendril/db";
import { audit, diff, type Actor } from "../lib/audit";
import { getDb } from "../lib/db";
import { enqueue } from "../lib/queue";
import { compileFilters } from "./filters";
import { recordMrrChange } from "./revenue";
import { emitWebhook } from "./webhooks";

export const companyInputSchema = z.object({
  name: z.string().trim().min(1).max(200),
  domain: z
    .string()
    .trim()
    .max(255)
    .transform((d) => d.replace(/^https?:\/\//, "").replace(/\/.*$/, "").toLowerCase())
    .nullish(),
  externalId: z.string().trim().max(200).nullish(),
  ownerId: z.string().uuid().nullish(),
  status: z.enum(["trial", "active", "churned"]).optional(),
  plan: z.string().trim().max(100).nullish(),
  seats: z.number().int().min(0).nullish(),
  mrrCents: z.number().int().min(0).optional(),
  currency: z.string().length(3).optional(),
  startDate: z.string().date().nullish(),
  renewalDate: z.string().date().nullish(),
  nps: z.number().int().min(0).max(10).nullish(),
  openTickets: z.number().int().min(0).nullish(),
  paymentStatus: z.enum(["ok", "overdue", "failed", "unknown"]).optional(),
  custom: z.record(z.unknown()).optional(),
});
export type CompanyInput = z.infer<typeof companyInputSchema>;

export const SORTABLE = [
  "name",
  "mrrCents",
  "healthScore",
  "renewalDate",
  "lastActivityAt",
  "createdAt",
  "seats",
] as const;

export const listCompaniesSchema = z.object({
  q: z.string().max(200).optional(),
  filters: z.array(segmentFilterSchema).max(20).default([]),
  sort: z.enum(SORTABLE).default("name"),
  dir: z.enum(["asc", "desc"]).default("asc"),
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(500).default(50),
});
export type ListCompaniesInput = z.input<typeof listCompaniesSchema>;

function whereFor(input: z.output<typeof listCompaniesSchema>): SQL | undefined {
  const parts: (SQL | undefined)[] = [compileFilters(input.filters)];
  if (input.q?.trim()) {
    const q = `%${input.q.trim().replace(/[\\%_]/g, (m) => "\\" + m)}%`;
    parts.push(or(ilike(companies.name, q), ilike(companies.domain, q), ilike(companies.externalId, q)));
  }
  const defined = parts.filter((p): p is SQL => !!p);
  return defined.length ? and(...defined) : undefined;
}

export async function listCompanies(raw: ListCompaniesInput) {
  const input = listCompaniesSchema.parse(raw);
  const db = getDb();
  const where = whereFor(input);
  const col = companies[input.sort];
  const order = input.dir === "asc" ? sql`${col} asc nulls last` : sql`${col} desc nulls last`;
  const rows = await db
    .select({ company: companies, ownerName: users.name })
    .from(companies)
    .leftJoin(users, eq(users.id, companies.ownerId))
    .where(where)
    .orderBy(order, asc(companies.id))
    .limit(input.pageSize)
    .offset((input.page - 1) * input.pageSize);
  const [count] = await db
    .select({ n: sql<number>`count(*)::int`, mrr: sql<number>`coalesce(sum(${companies.mrrCents}),0)::bigint` })
    .from(companies)
    .where(where);
  return {
    rows: rows.map((r) => ({ ...r.company, ownerName: r.ownerName })),
    total: count?.n ?? 0,
    totalMrrCents: Number(count?.mrr ?? 0),
    page: input.page,
    pageSize: input.pageSize,
  };
}

export async function getCompany(id: string) {
  const [row] = await getDb()
    .select({ company: companies, ownerName: users.name, ownerEmail: users.email })
    .from(companies)
    .leftJoin(users, eq(users.id, companies.ownerId))
    .where(eq(companies.id, id));
  return row ? { ...row.company, ownerName: row.ownerName, ownerEmail: row.ownerEmail } : null;
}

const HEALTH_INPUT_FIELDS = ["nps", "openTickets", "paymentStatus", "seats", "status"] as const;

export async function createCompany(input: CompanyInput, actor: Actor, source = "manual") {
  const data = companyInputSchema.parse(input);
  const db = getDb();
  const [created] = await db
    .insert(companies)
    .values({ ...data, custom: data.custom ?? {} })
    .returning();
  if (created.mrrCents > 0) await recordMrrChange(created.id, 0, created.mrrCents, source);
  await audit(actor, "company.created", "company", created.id, { name: created.name });
  await emitWebhook("company.created", created);
  await enqueue("health.recalculate", { companyId: created.id });
  return created;
}

export async function updateCompany(id: string, patch: Partial<CompanyInput>, actor: Actor, source = "manual") {
  const data = companyInputSchema.partial().parse(patch);
  const db = getDb();
  const [before] = await db.select().from(companies).where(eq(companies.id, id));
  if (!before) return null;
  const values: Partial<Company> = { ...data } as Partial<Company>;
  if (data.custom) values.custom = { ...before.custom, ...data.custom };
  if (Object.keys(values).length === 0) return before;
  const [after] = await db.update(companies).set(values).where(eq(companies.id, id)).returning();
  if (data.mrrCents !== undefined && data.mrrCents !== before.mrrCents) {
    await recordMrrChange(id, before.mrrCents, data.mrrCents, source);
  }
  // Churning a company zeroes its MRR.
  if (data.status === "churned" && before.status !== "churned" && after.mrrCents > 0 && data.mrrCents === undefined) {
    await db.update(companies).set({ mrrCents: 0 }).where(eq(companies.id, id));
    await recordMrrChange(id, after.mrrCents, 0, source);
    after.mrrCents = 0;
  }
  const changes = diff(before as unknown as Record<string, unknown>, after as unknown as Record<string, unknown>);
  if (Object.keys(changes).length > 0) {
    await audit(actor, "company.updated", "company", id, changes);
    await emitWebhook("company.updated", { company: after, changes });
  }
  if (HEALTH_INPUT_FIELDS.some((f) => f in changes)) await enqueue("health.recalculate", { companyId: id });
  return after;
}

export async function deleteCompany(id: string, actor: Actor) {
  const [deleted] = await getDb().delete(companies).where(eq(companies.id, id)).returning({ id: companies.id, name: companies.name });
  if (deleted) await audit(actor, "company.deleted", "company", id, { name: deleted.name });
  return !!deleted;
}

// ---------- CSV ----------
export interface ImportSummary {
  created: number;
  updated: number;
  skipped: number;
  errors: { line: number; message: string }[];
  warnings: string[];
  columns: { header: string; field: string }[];
  dryRun: boolean;
}

async function findExisting(row: CompanyImportRow): Promise<Company | undefined> {
  const db = getDb();
  if (row.externalId) {
    const [c] = await db.select().from(companies).where(eq(companies.externalId, row.externalId));
    if (c) return c;
  }
  if (row.domain) {
    const [c] = await db.select().from(companies).where(eq(companies.domain, row.domain));
    if (c) return c;
  }
  const [c] = await db
    .select()
    .from(companies)
    .where(sql`lower(${companies.name}) = ${row.name.toLowerCase()}`);
  return c;
}

/** Upsert companies from a CSV. Matches by external id, then domain, then name (case-insensitive). */
export async function importCompaniesCsv(csv: string, actor: Actor, dryRun = false): Promise<ImportSummary> {
  const db = getDb();
  const defs = await db.select().from(customFieldDefs).where(eq(customFieldDefs.entity, "company"));
  const parsed = parseCompaniesCsv(csv, defs.map((d) => d.key));
  const summary: ImportSummary = {
    created: 0,
    updated: 0,
    skipped: 0,
    errors: [...parsed.errors],
    warnings: [],
    columns: parsed.columns,
    dryRun,
  };
  const owners = new Map((await db.select({ id: users.id, email: users.email }).from(users)).map((u) => [u.email.toLowerCase(), u.id]));

  for (const row of parsed.rows) {
    const { ownerEmail, custom, ...rest } = row;
    const input: Partial<CompanyInput> = Object.fromEntries(
      Object.entries(rest).filter(([, v]) => v !== undefined && v !== null),
    );
    if (ownerEmail) {
      const ownerId = owners.get(ownerEmail.toLowerCase());
      if (ownerId) input.ownerId = ownerId;
      else summary.warnings.push(`No user with email ${ownerEmail}, so the owner of ${row.name} was left unchanged`);
    }
    if (Object.keys(custom).length) input.custom = custom;
    const existing = await findExisting(row);
    if (dryRun) {
      existing ? summary.updated++ : summary.created++;
      continue;
    }
    if (existing) {
      await updateCompany(existing.id, input, actor, "csv_import");
      summary.updated++;
    } else {
      await createCompany({ ...input, name: row.name } as CompanyInput, actor, "csv_import");
      summary.created++;
    }
  }
  summary.skipped = new Set(parsed.errors.filter((e) => e.line > 1).map((e) => e.line)).size;
  if (!dryRun) await audit(actor, "company.imported", "company", null, { created: summary.created, updated: summary.updated });
  return summary;
}

export async function exportCompaniesCsv(input: ListCompaniesInput) {
  const db = getDb();
  const defs = await db.select().from(customFieldDefs).where(eq(customFieldDefs.entity, "company"));
  const headers = [
    "name",
    "domain",
    "external_id",
    "status",
    "plan",
    "owner_email",
    "seats",
    "mrr",
    "arr",
    "currency",
    "health_score",
    "health_band",
    "renewal_date",
    "start_date",
    "nps",
    "open_tickets",
    "payment_status",
    "last_activity_at",
    ...defs.map((d) => `custom.${d.key}`),
  ];
  const emails = new Map((await db.select({ id: users.id, email: users.email }).from(users)).map((u) => [u.id, u.email]));
  const rows: unknown[][] = [];
  let page = 1;
  for (;;) {
    const res = await listCompanies({ ...input, page, pageSize: 500 });
    for (const c of res.rows) {
      rows.push([
        c.name,
        c.domain,
        c.externalId,
        c.status,
        c.plan,
        c.ownerId ? emails.get(c.ownerId) : "",
        c.seats,
        (c.mrrCents / 100).toFixed(2),
        ((c.mrrCents * 12) / 100).toFixed(2),
        c.currency,
        c.healthScore,
        c.healthBand,
        c.renewalDate,
        c.startDate,
        c.nps,
        c.openTickets,
        c.paymentStatus,
        c.lastActivityAt?.toISOString() ?? "",
        ...defs.map((d) => c.custom?.[d.key] ?? ""),
      ]);
    }
    if (res.rows.length < 500) break;
    page++;
  }
  return toCsv(headers, rows);
}

export async function renewals(days: number, now = new Date()) {
  const until = new Date(now.getTime() + days * 86_400_000).toISOString().slice(0, 10);
  const today = now.toISOString().slice(0, 10);
  const rows = await getDb()
    .select({ company: companies, ownerName: users.name })
    .from(companies)
    .leftJoin(users, eq(users.id, companies.ownerId))
    .where(
      and(
        ne(companies.status, "churned"),
        sql`${companies.renewalDate} between ${today}::date and ${until}::date`,
      ),
    )
    .orderBy(asc(companies.renewalDate), desc(companies.mrrCents));
  return rows.map((r) => ({ ...r.company, ownerName: r.ownerName }));
}
