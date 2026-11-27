import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { companies, contacts, events } from "@tendril/db";
import { getDb } from "../lib/db";

/**
 * Segment-compatible ingestion. Supports `identify`, `group`, `track` and `batch`,
 * so you can point an existing Segment/RudderStack destination (or our tiny SDK) at Tendril.
 *
 * - `group` (groupId = your account id) creates or updates a company.
 * - `identify` (userId = your user id) creates or updates a contact.
 * - `track` records a product event against the user's company.
 */

const traits = z.record(z.unknown()).default({});
const common = {
  messageId: z.string().max(200).optional(),
  timestamp: z.coerce.date().optional(),
  context: z
    .object({ groupId: z.union([z.string(), z.number()]).optional() })
    .passthrough()
    .optional(),
};
const id = z.union([z.string().min(1).max(200), z.number()]).transform(String);

export const identifySchema = z.object({ type: z.literal("identify").optional(), userId: id, traits, ...common });
export const groupSchema = z.object({
  type: z.literal("group").optional(),
  userId: id.optional(),
  groupId: id,
  traits,
  ...common,
});
export const trackSchema = z.object({
  type: z.literal("track").optional(),
  userId: id.optional(),
  anonymousId: z.string().optional(),
  event: z.string().min(1).max(200),
  properties: z.record(z.unknown()).default({}),
  ...common,
});

const messageSchema = z.discriminatedUnion("type", [
  identifySchema.extend({ type: z.literal("identify") }),
  groupSchema.extend({ type: z.literal("group") }),
  trackSchema.extend({ type: z.literal("track") }),
]);
export const batchSchema = z.object({ batch: z.array(z.unknown()).min(1).max(500) });

export type IngestResult = { ok: true } | { ok: false; reason: string };

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const int = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : undefined);

function domainOf(v: unknown): string | undefined {
  const s = str(v);
  if (!s) return undefined;
  return s.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "").toLowerCase();
}

async function companyByExternalId(groupId: string, createIfMissing: boolean) {
  const db = getDb();
  const [c] = await db.select().from(companies).where(eq(companies.externalId, groupId));
  if (c || !createIfMissing) return c ?? null;
  const [created] = await db
    .insert(companies)
    .values({ name: groupId, externalId: groupId, status: "active" })
    .onConflictDoNothing({ target: companies.externalId })
    .returning();
  if (created) return created;
  const [again] = await db.select().from(companies).where(eq(companies.externalId, groupId));
  return again ?? null;
}

async function companyByEmailDomain(email: string | undefined) {
  if (!email || !email.includes("@")) return null;
  const domain = email.split("@")[1].toLowerCase();
  const [c] = await getDb().select().from(companies).where(eq(companies.domain, domain)).limit(1);
  return c ?? null;
}

export async function handleGroup(raw: unknown): Promise<IngestResult> {
  const m = groupSchema.parse(raw);
  const db = getDb();
  const t = m.traits;
  const company = await companyByExternalId(m.groupId, true);
  if (!company) return { ok: false, reason: "could not create company" };
  const patch: Partial<typeof companies.$inferInsert> = {};
  const name = str(t.name);
  if (name) patch.name = name;
  const domain = domainOf(t.website) ?? domainOf(t.domain);
  if (domain) patch.domain = domain;
  const plan = str(t.plan);
  if (plan) patch.plan = plan;
  const seats = int(t.seats) ?? int(t.employees);
  if (seats !== undefined) patch.seats = seats;
  if (Object.keys(patch).length) await db.update(companies).set(patch).where(eq(companies.id, company.id));
  if (m.userId) {
    await db.update(contacts).set({ companyId: company.id }).where(eq(contacts.externalId, m.userId));
  }
  return { ok: true };
}

export async function handleIdentify(raw: unknown): Promise<IngestResult> {
  const m = identifySchema.parse(raw);
  const db = getDb();
  const t = m.traits;
  const email = str(t.email)?.toLowerCase();
  const name =
    str(t.name) ?? ([str(t.firstName), str(t.lastName)].filter(Boolean).join(" ") || undefined) ?? email ?? m.userId;
  const nestedCompany = (t.company ?? {}) as Record<string, unknown>;
  const groupId = str(String(m.context?.groupId ?? "")) ?? str(String(nestedCompany.id ?? ""));

  const [existing] = await db.select().from(contacts).where(eq(contacts.externalId, m.userId));
  let company = groupId ? await companyByExternalId(groupId, true) : null;
  if (!company && !existing) company = await companyByEmailDomain(email);
  if (!company && !existing) {
    return { ok: false, reason: `unknown company for user ${m.userId}: send a group call or include context.groupId` };
  }
  const values = {
    name,
    email: email ?? existing?.email ?? null,
    title: str(t.title) ?? existing?.title ?? null,
    lastSeenAt: m.timestamp ?? new Date(),
    ...(company ? { companyId: company.id } : {}),
  };
  if (existing) await db.update(contacts).set(values).where(eq(contacts.id, existing.id));
  else await db.insert(contacts).values({ ...values, companyId: company!.id, externalId: m.userId });
  return { ok: true };
}

export async function handleTrack(raw: unknown): Promise<IngestResult> {
  const m = trackSchema.parse(raw);
  const db = getDb();
  const groupId = m.context?.groupId ?? m.properties.groupId;
  let contact = null;
  if (m.userId) [contact] = await db.select().from(contacts).where(eq(contacts.externalId, m.userId));
  let companyId = contact?.companyId ?? null;
  if (groupId !== undefined && groupId !== null && String(groupId)) {
    const c = await companyByExternalId(String(groupId), true);
    if (c) companyId = c.id;
  }
  if (!companyId) {
    return { ok: false, reason: "event has no known user or groupId" };
  }
  const occurredAt = m.timestamp ?? new Date();
  await db
    .insert(events)
    .values({
      companyId,
      contactId: contact?.id ?? null,
      name: m.event,
      properties: m.properties,
      occurredAt,
      messageId: m.messageId,
    })
    .onConflictDoNothing({ target: events.messageId });
  if (contact) {
    await db
      .update(contacts)
      .set({ lastSeenAt: sql`greatest(coalesce(${contacts.lastSeenAt}, 'epoch'::timestamptz), ${occurredAt.toISOString()}::timestamptz)` })
      .where(eq(contacts.id, contact.id));
  }
  return { ok: true };
}

export async function handleBatch(raw: unknown) {
  const { batch } = batchSchema.parse(raw);
  const results: { index: number; ok: boolean; reason?: string }[] = [];
  // Process groups first, then identifies, then tracks, so ordering inside a batch doesn't matter.
  const order = { group: 0, identify: 1, track: 2 } as const;
  const parsed = batch.map((m, index) => ({ index, msg: messageSchema.safeParse(m) }));
  parsed.sort((a, b) => {
    const ta = a.msg.success ? order[a.msg.data.type] : 3;
    const tb = b.msg.success ? order[b.msg.data.type] : 3;
    return ta - tb;
  });
  for (const { index, msg } of parsed) {
    if (!msg.success) {
      results.push({ index, ok: false, reason: msg.error.issues[0]?.message ?? "invalid message" });
      continue;
    }
    const handler = { group: handleGroup, identify: handleIdentify, track: handleTrack }[msg.data.type];
    const r = await handler(msg.data);
    results.push(r.ok ? { index, ok: true } : { index, ok: false, reason: r.reason });
  }
  results.sort((a, b) => a.index - b.index);
  return {
    accepted: results.filter((r) => r.ok).length,
    rejected: results.filter((r) => !r.ok),
  };
}

export async function usageSeries(companyId: string, days = 90, now = new Date()) {
  const since = new Date(now.getTime() - days * 86_400_000);
  const rows = await getDb().execute<{ day: string; events: number; users: number }>(sql`
    select to_char(date_trunc('day', occurred_at at time zone 'UTC'), 'YYYY-MM-DD') as day,
           count(*)::int as events,
           count(distinct contact_id)::int as users
    from events
    where company_id = ${companyId} and occurred_at > ${since.toISOString()}::timestamptz
    group by 1 order by 1
  `);
  const top = await getDb().execute<{ name: string; count: number; users: number }>(sql`
    select name, count(*)::int as count, count(distinct contact_id)::int as users
    from events
    where company_id = ${companyId} and occurred_at > ${new Date(now.getTime() - 30 * 86_400_000).toISOString()}::timestamptz
    group by name order by count desc limit 10
  `);
  return { daily: [...rows], topEvents: [...top] };
}
