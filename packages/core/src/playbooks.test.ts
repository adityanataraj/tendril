import { describe, expect, it } from "vitest";
import { buildTaskDrafts, evaluateTrigger, isInCooldown, playbookTriggerSchema, type CompanyState } from "./playbooks";

const now = new Date("2026-06-15T09:00:00Z");
const company: CompanyState = {
  id: "c1",
  name: "Acme",
  ownerId: "u1",
  status: "active",
  healthScore: 45,
  healthHistory: [
    { day: "2026-06-01", score: 80 },
    { day: "2026-06-10", score: 60 },
    { day: "2026-06-15", score: 45 },
  ],
  renewalDate: "2026-08-01",
  startDate: "2024-01-01",
  daysSinceLastActivity: 40,
  eventsLast30d: 100,
  eventsPrev30d: 400,
  paymentStatus: "ok",
};

describe("evaluateTrigger", () => {
  it("health_below", () => {
    expect(evaluateTrigger({ type: "health_below", threshold: 50 }, company, now).fired).toBe(true);
    expect(evaluateTrigger({ type: "health_below", threshold: 40 }, company, now).fired).toBe(false);
  });

  it("health_dropped uses the peak inside the window", () => {
    const r = evaluateTrigger({ type: "health_dropped", points: 30, withinDays: 14 }, company, now);
    expect(r.fired).toBe(true);
    expect(r.reason).toContain("35 points");
    expect(evaluateTrigger({ type: "health_dropped", points: 30, withinDays: 7 }, company, now).fired).toBe(false);
  });

  it("renewal_within", () => {
    expect(evaluateTrigger({ type: "renewal_within", days: 60 }, company, now).fired).toBe(true);
    expect(evaluateTrigger({ type: "renewal_within", days: 30 }, company, now).fired).toBe(false);
    // Past renewals don't fire
    expect(
      evaluateTrigger({ type: "renewal_within", days: 60 }, { ...company, renewalDate: "2026-06-01" }, now).fired,
    ).toBe(false);
  });

  it("no_activity", () => {
    expect(evaluateTrigger({ type: "no_activity", days: 30 }, company, now).fired).toBe(true);
    expect(evaluateTrigger({ type: "no_activity", days: 30 }, { ...company, daysSinceLastActivity: null }, now).fired).toBe(
      true,
    );
    expect(evaluateTrigger({ type: "no_activity", days: 45 }, company, now).fired).toBe(false);
  });

  it("usage_drop needs enough history", () => {
    expect(evaluateTrigger({ type: "usage_drop", percent: 50 }, company, now).fired).toBe(true);
    expect(
      evaluateTrigger({ type: "usage_drop", percent: 50 }, { ...company, eventsPrev30d: 5, eventsLast30d: 0 }, now).fired,
    ).toBe(false);
  });

  it("new_customer and payment_issue", () => {
    expect(evaluateTrigger({ type: "new_customer", withinDays: 7 }, { ...company, startDate: "2026-06-12" }, now).fired).toBe(
      true,
    );
    expect(evaluateTrigger({ type: "payment_issue" }, { ...company, paymentStatus: "overdue" }, now).fired).toBe(true);
    expect(evaluateTrigger({ type: "payment_issue" }, company, now).fired).toBe(false);
  });

  it("never fires for churned companies", () => {
    expect(evaluateTrigger({ type: "health_below", threshold: 90 }, { ...company, status: "churned" }, now).fired).toBe(false);
  });
});

describe("cooldown and tasks", () => {
  it("respects cooldown", () => {
    expect(isInCooldown(null, 30, now)).toBe(false);
    expect(isInCooldown(new Date("2026-06-01T00:00:00Z"), 30, now)).toBe(true);
    expect(isInCooldown(new Date("2026-04-01T00:00:00Z"), 30, now)).toBe(false);
  });

  it("builds tasks with templated text, due dates and owners", () => {
    const tasks = buildTaskDrafts(
      [
        { title: "Call {{company}}", dueInDays: 2, assignee: "owner" },
        {
          title: "Exec review",
          description: "Prep deck for {{ company }}",
          dueInDays: 0,
          assignee: "4f1c2a0e-6b8d-4a59-9f3e-0c1d2e3f4a5b",
        },
      ],
      company,
      now,
    );
    expect(tasks[0]).toEqual({ title: "Call Acme", description: null, dueDate: "2026-06-17", assigneeId: "u1" });
    expect(tasks[1].description).toBe("Prep deck for Acme");
    expect(tasks[1].assigneeId).toBe("4f1c2a0e-6b8d-4a59-9f3e-0c1d2e3f4a5b");
  });

  it("validates trigger config", () => {
    expect(playbookTriggerSchema.safeParse({ type: "health_below", threshold: 0 }).success).toBe(false);
    expect(playbookTriggerSchema.safeParse({ type: "nope" }).success).toBe(false);
  });
});
