import { z } from "zod";
import { addDays, daysBetween, parseISODate, toISODate } from "./dates";

export const playbookTriggerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("health_below"), threshold: z.number().int().min(1).max(100) }),
  z.object({
    type: z.literal("health_dropped"),
    points: z.number().int().min(1).max(100),
    withinDays: z.number().int().min(1).max(90),
  }),
  z.object({ type: z.literal("renewal_within"), days: z.number().int().min(1).max(365) }),
  z.object({ type: z.literal("no_activity"), days: z.number().int().min(1).max(365) }),
  z.object({ type: z.literal("usage_drop"), percent: z.number().int().min(1).max(100) }),
  z.object({ type: z.literal("new_customer"), withinDays: z.number().int().min(1).max(30) }),
  z.object({ type: z.literal("payment_issue") }),
]);
export type PlaybookTrigger = z.infer<typeof playbookTriggerSchema>;
export type PlaybookTriggerType = PlaybookTrigger["type"];

export const playbookStepSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  dueInDays: z.number().int().min(0).max(365),
  /** "owner" = the company's owner, otherwise a user id. */
  assignee: z.union([z.literal("owner"), z.string().uuid()]),
});
export type PlaybookStep = z.infer<typeof playbookStepSchema>;

export const TRIGGER_LABELS: Record<PlaybookTriggerType, string> = {
  health_below: "Health score falls below",
  health_dropped: "Health score drops by",
  renewal_within: "Renewal is coming up within",
  no_activity: "No CSM activity for",
  usage_drop: "Product usage drops by",
  new_customer: "New customer starts",
  payment_issue: "Payment is overdue or failed",
};

export function describeTrigger(t: PlaybookTrigger): string {
  switch (t.type) {
    case "health_below":
      return `Health score falls below ${t.threshold}`;
    case "health_dropped":
      return `Health score drops ${t.points}+ points within ${t.withinDays} days`;
    case "renewal_within":
      return `Renewal within ${t.days} days`;
    case "no_activity":
      return `No CSM activity for ${t.days} days`;
    case "usage_drop":
      return `Product usage down ${t.percent}%+ vs previous 30 days`;
    case "new_customer":
      return `Customer started within the last ${t.withinDays} days`;
    case "payment_issue":
      return "Payment is overdue or failed";
  }
}

export interface CompanyState {
  id: string;
  name: string;
  ownerId: string | null;
  status: "trial" | "active" | "churned";
  healthScore: number | null;
  /** Daily snapshots, any order. */
  healthHistory: { day: string; score: number }[];
  renewalDate: string | null;
  startDate: string | null;
  daysSinceLastActivity: number | null;
  eventsLast30d: number;
  eventsPrev30d: number;
  paymentStatus: "ok" | "overdue" | "failed" | "unknown";
}

export interface TriggerResult {
  fired: boolean;
  reason: string;
}

const no = (reason = ""): TriggerResult => ({ fired: false, reason });
const yes = (reason: string): TriggerResult => ({ fired: true, reason });

export function evaluateTrigger(trigger: PlaybookTrigger, c: CompanyState, now: Date): TriggerResult {
  if (c.status === "churned") return no("churned");
  switch (trigger.type) {
    case "health_below":
      if (c.healthScore === null) return no();
      return c.healthScore < trigger.threshold
        ? yes(`Health is ${c.healthScore}, below ${trigger.threshold}`)
        : no();
    case "health_dropped": {
      if (c.healthScore === null) return no();
      const since = toISODate(addDays(now, -trigger.withinDays));
      const recent = c.healthHistory.filter((h) => h.day >= since);
      if (recent.length === 0) return no();
      const peak = Math.max(...recent.map((h) => h.score));
      const drop = peak - c.healthScore;
      return drop >= trigger.points
        ? yes(`Health dropped ${drop} points (from ${peak} to ${c.healthScore}) in ${trigger.withinDays} days`)
        : no();
    }
    case "renewal_within": {
      if (!c.renewalDate) return no();
      const days = daysBetween(now, parseISODate(c.renewalDate));
      return days >= 0 && days <= trigger.days ? yes(`Renews in ${days} days (${c.renewalDate})`) : no();
    }
    case "no_activity":
      if (c.daysSinceLastActivity === null) return yes("No CSM activity has ever been logged");
      return c.daysSinceLastActivity >= trigger.days
        ? yes(`No CSM activity for ${c.daysSinceLastActivity} days`)
        : no();
    case "usage_drop": {
      if (c.eventsPrev30d < 10) return no("not enough usage history");
      const change = (c.eventsLast30d - c.eventsPrev30d) / c.eventsPrev30d;
      return change <= -trigger.percent / 100
        ? yes(`Usage down ${Math.round(-change * 100)}% (${c.eventsPrev30d} → ${c.eventsLast30d} events)`)
        : no();
    }
    case "new_customer": {
      if (!c.startDate) return no();
      const days = daysBetween(parseISODate(c.startDate), now);
      return days >= 0 && days <= trigger.withinDays ? yes(`Started ${c.startDate}`) : no();
    }
    case "payment_issue":
      return c.paymentStatus === "overdue" || c.paymentStatus === "failed"
        ? yes(`Payment status is ${c.paymentStatus}`)
        : no();
  }
}

export function isInCooldown(lastRunAt: Date | null, cooldownDays: number, now: Date): boolean {
  if (!lastRunAt) return false;
  return now.getTime() - lastRunAt.getTime() < cooldownDays * 86_400_000;
}

export interface TaskDraft {
  title: string;
  description: string | null;
  dueDate: string;
  assigneeId: string | null;
}

/** Replace {{company}} in step text with the company name. */
export function renderTemplate(text: string, c: Pick<CompanyState, "name">): string {
  return text.replace(/\{\{\s*company\s*\}\}/g, c.name);
}

export function buildTaskDrafts(steps: PlaybookStep[], c: CompanyState, now: Date): TaskDraft[] {
  return steps.map((s) => ({
    title: renderTemplate(s.title, c),
    description: s.description ? renderTemplate(s.description, c) : null,
    dueDate: toISODate(addDays(now, s.dueInDays)),
    assigneeId: s.assignee === "owner" ? c.ownerId : s.assignee,
  }));
}
