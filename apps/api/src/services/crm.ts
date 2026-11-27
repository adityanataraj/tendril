import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { activities, companies, contacts, tasks, users } from "@tendril/db";
import { audit, type Actor } from "../lib/audit";
import { getDb } from "../lib/db";
import { emitWebhook } from "./webhooks";

// ---------- Contacts ----------
export const contactInputSchema = z.object({
  companyId: z.string().uuid(),
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().email().max(320).nullish(),
  title: z.string().trim().max(200).nullish(),
  role: z.string().trim().max(50).nullish(),
  externalId: z.string().trim().max(200).nullish(),
  custom: z.record(z.unknown()).optional(),
});

export async function createContact(input: z.input<typeof contactInputSchema>, actor: Actor) {
  const data = contactInputSchema.parse(input);
  const [c] = await getDb()
    .insert(contacts)
    .values({ ...data, email: data.email?.toLowerCase(), custom: data.custom ?? {} })
    .returning();
  await audit(actor, "contact.created", "contact", c.id, { name: c.name, companyId: c.companyId });
  return c;
}

export async function updateContact(id: string, patch: Partial<z.input<typeof contactInputSchema>>, actor: Actor) {
  const data = contactInputSchema.partial().parse(patch);
  const [c] = await getDb()
    .update(contacts)
    .set({ ...data, email: data.email?.toLowerCase() })
    .where(eq(contacts.id, id))
    .returning();
  if (c) await audit(actor, "contact.updated", "contact", id, data);
  return c ?? null;
}

export async function deleteContact(id: string, actor: Actor) {
  const [c] = await getDb().delete(contacts).where(eq(contacts.id, id)).returning({ id: contacts.id });
  if (c) await audit(actor, "contact.deleted", "contact", id);
  return !!c;
}

export async function listContacts(companyId: string) {
  return getDb().select().from(contacts).where(eq(contacts.companyId, companyId)).orderBy(asc(contacts.name));
}

// ---------- Activities (timeline) ----------
export const activityInputSchema = z.object({
  companyId: z.string().uuid(),
  contactId: z.string().uuid().nullish(),
  type: z.enum(["note", "email", "meeting", "call"]),
  title: z.string().trim().min(1).max(300),
  body: z.string().max(20_000).nullish(),
  occurredAt: z.coerce.date().optional(),
});

export async function logActivity(input: z.input<typeof activityInputSchema>, actor: Actor) {
  const data = activityInputSchema.parse(input);
  const db = getDb();
  const occurredAt = data.occurredAt ?? new Date();
  const [a] = await db
    .insert(activities)
    .values({ ...data, occurredAt, userId: actor.userId })
    .returning();
  // Keep "last CSM activity" current (used by health and playbooks).
  await db
    .update(companies)
    .set({ lastActivityAt: sql`greatest(coalesce(${companies.lastActivityAt}, 'epoch'::timestamptz), ${occurredAt.toISOString()}::timestamptz)` })
    .where(eq(companies.id, data.companyId));
  return a;
}

export async function systemActivity(companyId: string, title: string, body?: string) {
  await getDb().insert(activities).values({ companyId, type: "system", title, body });
}

export async function timeline(companyId: string, limit = 100) {
  return getDb()
    .select({ activity: activities, userName: users.name, contactName: contacts.name })
    .from(activities)
    .leftJoin(users, eq(users.id, activities.userId))
    .leftJoin(contacts, eq(contacts.id, activities.contactId))
    .where(eq(activities.companyId, companyId))
    .orderBy(desc(activities.occurredAt))
    .limit(limit)
    .then((rows) => rows.map((r) => ({ ...r.activity, userName: r.userName, contactName: r.contactName })));
}

export async function deleteActivity(id: string, actor: Actor) {
  const [a] = await getDb().delete(activities).where(eq(activities.id, id)).returning({ id: activities.id });
  if (a) await audit(actor, "activity.deleted", "activity", id);
  return !!a;
}

// ---------- Tasks ----------
export const taskInputSchema = z.object({
  companyId: z.string().uuid().nullish(),
  assigneeId: z.string().uuid().nullish(),
  title: z.string().trim().min(1).max(300),
  description: z.string().max(5000).nullish(),
  dueDate: z.string().date().nullish(),
});

export async function createTask(input: z.input<typeof taskInputSchema>, actor: Actor) {
  const data = taskInputSchema.parse(input);
  const [t] = await getDb()
    .insert(tasks)
    .values({ ...data, createdBy: actor.userId })
    .returning();
  await audit(actor, "task.created", "task", t.id, { title: t.title });
  await emitWebhook("task.created", t);
  return t;
}

export async function updateTask(
  id: string,
  patch: Partial<z.input<typeof taskInputSchema>> & { status?: "open" | "done" },
  actor: Actor,
) {
  const { status, ...rest } = patch;
  const data = taskInputSchema.partial().parse(rest);
  const db = getDb();
  const [before] = await db.select().from(tasks).where(eq(tasks.id, id));
  if (!before) return null;
  const [t] = await db
    .update(tasks)
    .set({
      ...data,
      ...(status ? { status, completedAt: status === "done" ? new Date() : null } : {}),
    })
    .where(eq(tasks.id, id))
    .returning();
  if (status === "done" && before.status !== "done") {
    await audit(actor, "task.completed", "task", id, { title: t.title });
    await emitWebhook("task.completed", t);
  } else {
    await audit(actor, "task.updated", "task", id, { ...data, status });
  }
  return t;
}

export async function deleteTask(id: string, actor: Actor) {
  const [t] = await getDb().delete(tasks).where(eq(tasks.id, id)).returning({ id: tasks.id });
  if (t) await audit(actor, "task.deleted", "task", id);
  return !!t;
}

export const listTasksSchema = z.object({
  assigneeId: z.string().uuid().nullish(),
  companyId: z.string().uuid().optional(),
  status: z.enum(["open", "done", "all"]).default("open"),
  limit: z.number().int().min(1).max(500).default(200),
});

export async function listTasks(raw: z.input<typeof listTasksSchema>) {
  const input = listTasksSchema.parse(raw);
  const conds = [];
  if (input.assigneeId) conds.push(eq(tasks.assigneeId, input.assigneeId));
  if (input.assigneeId === null) conds.push(sql`${tasks.assigneeId} is null`);
  if (input.companyId) conds.push(eq(tasks.companyId, input.companyId));
  if (input.status !== "all") conds.push(eq(tasks.status, input.status));
  const rows = await getDb()
    .select({ task: tasks, companyName: companies.name, assigneeName: users.name })
    .from(tasks)
    .leftJoin(companies, eq(companies.id, tasks.companyId))
    .leftJoin(users, eq(users.id, tasks.assigneeId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(sql`${tasks.status} asc`, sql`${tasks.dueDate} asc nulls last`, desc(tasks.createdAt))
    .limit(input.limit);
  return rows.map((r) => ({ ...r.task, companyName: r.companyName, assigneeName: r.assigneeName }));
}
