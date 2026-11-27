import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type {
  HealthComponents,
  PlaybookStep,
  PlaybookTrigger,
  SegmentFilter,
} from "@tendril/core";

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

// ---------- Enums ----------
export const roleEnum = pgEnum("role", ["admin", "csm", "viewer"]);
export const companyStatusEnum = pgEnum("company_status", ["trial", "active", "churned"]);
export const paymentStatusEnum = pgEnum("payment_status", ["ok", "overdue", "failed", "unknown"]);
export const healthBandEnum = pgEnum("health_band", ["green", "amber", "red"]);
export const activityTypeEnum = pgEnum("activity_type", ["note", "email", "meeting", "call", "system"]);
export const revenueChangeTypeEnum = pgEnum("revenue_change_type", [
  "new",
  "expansion",
  "contraction",
  "churn",
  "reactivation",
]);
export const taskStatusEnum = pgEnum("task_status", ["open", "done"]);
export const customFieldTypeEnum = pgEnum("custom_field_type", ["text", "number", "date", "boolean", "select"]);
export const customFieldEntityEnum = pgEnum("custom_field_entity", ["company", "contact"]);

// ---------- Users & auth ----------
export const users = pgTable("users", {
  id: id(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash"),
  oidcSubject: text("oidc_subject").unique(),
  role: roleEnum("role").notNull().default("csm"),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
});

export const sessions = pgTable(
  "sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const apiKeys = pgTable("api_keys", {
  id: id(),
  name: text("name").notNull(),
  prefix: text("prefix").notNull(),
  keyHash: text("key_hash").notNull().unique(),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: createdAt(),
});

// ---------- Customers ----------
export const companies = pgTable(
  "companies",
  {
    id: id(),
    name: text("name").notNull(),
    domain: text("domain"),
    /** Your product's account/workspace id, used by the tracking SDK (`group` calls). */
    externalId: text("external_id").unique(),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
    status: companyStatusEnum("status").notNull().default("active"),
    plan: text("plan"),
    seats: integer("seats"),
    /** Monthly recurring revenue in minor units (cents). ARR = MRR * 12. */
    mrrCents: integer("mrr_cents").notNull().default(0),
    currency: text("currency").notNull().default("USD"),
    startDate: date("start_date", { mode: "string" }),
    renewalDate: date("renewal_date", { mode: "string" }),
    /** Latest NPS response for the account, 0-10. */
    nps: integer("nps"),
    openTickets: integer("open_tickets"),
    paymentStatus: paymentStatusEnum("payment_status").notNull().default("unknown"),
    healthScore: integer("health_score"),
    healthBand: healthBandEnum("health_band"),
    healthUpdatedAt: timestamp("health_updated_at", { withTimezone: true }),
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }),
    custom: jsonb("custom").$type<Record<string, unknown>>().notNull().default({}),
    hubspotId: text("hubspot_id").unique(),
    stripeCustomerId: text("stripe_customer_id").unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("companies_owner_idx").on(t.ownerId),
    index("companies_renewal_idx").on(t.renewalDate),
    index("companies_domain_idx").on(t.domain),
  ],
);

export const contacts = pgTable(
  "contacts",
  {
    id: id(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    email: text("email"),
    title: text("title"),
    /** e.g. champion, decision_maker, user */
    role: text("role"),
    /** Your product's user id, used by the tracking SDK (`identify` calls). */
    externalId: text("external_id").unique(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    custom: jsonb("custom").$type<Record<string, unknown>>().notNull().default({}),
    hubspotId: text("hubspot_id").unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("contacts_company_idx").on(t.companyId), index("contacts_email_idx").on(t.email)],
);

export const activities = pgTable(
  "activities",
  {
    id: id(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    type: activityTypeEnum("type").notNull(),
    title: text("title").notNull(),
    body: text("body"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [index("activities_company_idx").on(t.companyId, t.occurredAt)],
);

// ---------- Product usage ----------
export const events = pgTable(
  "events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    properties: jsonb("properties").$type<Record<string, unknown>>().notNull().default({}),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    /** Client-supplied id for de-duplication (Segment messageId). */
    messageId: text("message_id"),
  },
  (t) => [
    index("events_company_time_idx").on(t.companyId, t.occurredAt),
    index("events_name_idx").on(t.companyId, t.name),
    uniqueIndex("events_message_id_idx").on(t.messageId),
  ],
);

// ---------- Health ----------
export const healthSnapshots = pgTable(
  "health_snapshots",
  {
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    score: integer("score").notNull(),
    band: healthBandEnum("band").notNull(),
    components: jsonb("components").$type<HealthComponents>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.companyId, t.day] })],
);

// ---------- Revenue ----------
export const revenueChanges = pgTable(
  "revenue_changes",
  {
    id: id(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    type: revenueChangeTypeEnum("type").notNull(),
    mrrBeforeCents: integer("mrr_before_cents").notNull(),
    mrrAfterCents: integer("mrr_after_cents").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    source: text("source").notNull().default("manual"),
    note: text("note"),
  },
  (t) => [index("revenue_company_time_idx").on(t.companyId, t.occurredAt)],
);

// ---------- Work ----------
export const playbooks = pgTable("playbooks", {
  id: id(),
  name: text("name").notNull(),
  description: text("description"),
  enabled: boolean("enabled").notNull().default(true),
  trigger: jsonb("trigger").$type<PlaybookTrigger>().notNull(),
  steps: jsonb("steps").$type<PlaybookStep[]>().notNull(),
  /** Don't re-run for the same company within this many days. */
  cooldownDays: integer("cooldown_days").notNull().default(30),
  notifySlack: boolean("notify_slack").notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const playbookRuns = pgTable(
  "playbook_runs",
  {
    id: id(),
    playbookId: uuid("playbook_id")
      .notNull()
      .references(() => playbooks.id, { onDelete: "cascade" }),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    reason: text("reason").notNull(),
    triggeredAt: timestamp("triggered_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("playbook_runs_lookup_idx").on(t.playbookId, t.companyId, t.triggeredAt)],
);

export const tasks = pgTable(
  "tasks",
  {
    id: id(),
    companyId: uuid("company_id").references(() => companies.id, { onDelete: "cascade" }),
    assigneeId: uuid("assignee_id").references(() => users.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    description: text("description"),
    dueDate: date("due_date", { mode: "string" }),
    status: taskStatusEnum("status").notNull().default("open"),
    playbookRunId: uuid("playbook_run_id").references(() => playbookRuns.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("tasks_assignee_idx").on(t.assigneeId, t.status),
    index("tasks_company_idx").on(t.companyId),
  ],
);

// ---------- Configuration ----------
export const segments = pgTable("segments", {
  id: id(),
  name: text("name").notNull(),
  filters: jsonb("filters").$type<SegmentFilter[]>().notNull(),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "cascade" }),
  shared: boolean("shared").notNull().default(true),
  createdAt: createdAt(),
});

export const customFieldDefs = pgTable(
  "custom_field_defs",
  {
    id: id(),
    entity: customFieldEntityEnum("entity").notNull().default("company"),
    key: text("key").notNull(),
    label: text("label").notNull(),
    type: customFieldTypeEnum("type").notNull(),
    options: jsonb("options").$type<string[]>(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("custom_field_key_idx").on(t.entity, t.key)],
);

/** Key/value settings: health weights, integration config (secrets encrypted), etc. */
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: updatedAt(),
});

export const webhooks = pgTable("webhooks", {
  id: id(),
  url: text("url").notNull(),
  secret: text("secret").notNull(),
  events: text("events").array().notNull().default(sql`'{}'::text[]`),
  enabled: boolean("enabled").notNull().default(true),
  lastStatus: integer("last_status"),
  lastDeliveredAt: timestamp("last_delivered_at", { withTimezone: true }),
  createdAt: createdAt(),
});

export const auditLog = pgTable(
  "audit_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    /** "user", "api_key:<prefix>", "system", "integration:hubspot" ... */
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    changes: jsonb("changes").$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index("audit_entity_idx").on(t.entityType, t.entityId), index("audit_time_idx").on(t.createdAt)],
);

export type User = typeof users.$inferSelect;
export type Company = typeof companies.$inferSelect;
export type NewCompany = typeof companies.$inferInsert;
export type Contact = typeof contacts.$inferSelect;
export type Activity = typeof activities.$inferSelect;
export type Task = typeof tasks.$inferSelect;
export type Playbook = typeof playbooks.$inferSelect;
export type RevenueChange = typeof revenueChanges.$inferSelect;
export type Webhook = typeof webhooks.$inferSelect;
