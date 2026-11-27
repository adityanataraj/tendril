import { describe, expect, it } from "vitest";
import { computeHealth, DEFAULT_HEALTH_CONFIG, scoreEngagement, scoreNps, scoreUsage, type HealthInputs } from "./health";

const base: HealthInputs = {
  seats: 10,
  contactCount: 10,
  activeUsers30d: 8,
  eventsLast30d: 500,
  eventsPrev30d: 500,
  hasUsageData: true,
  daysSinceLastActivity: 5,
  nps: 9,
  openTickets: 0,
  paymentStatus: "ok",
};

describe("health score", () => {
  it("scores a thriving account green", () => {
    const r = computeHealth(base);
    expect(r.band).toBe("green");
    expect(r.score).toBeGreaterThanOrEqual(85);
    expect(r.components).toMatchObject({ engagement: 100, nps: 100, support: 100, payment: 100 });
  });

  it("scores a struggling account red", () => {
    const r = computeHealth({
      ...base,
      activeUsers30d: 1,
      eventsLast30d: 20,
      eventsPrev30d: 400,
      daysSinceLastActivity: 90,
      nps: 2,
      openTickets: 6,
      paymentStatus: "failed",
    });
    expect(r.band).toBe("red");
    expect(r.score).toBeLessThan(20);
  });

  it("redistributes weight when data is missing instead of penalising", () => {
    const withAll = computeHealth(base);
    const noNps = computeHealth({ ...base, nps: null, openTickets: null, paymentStatus: "unknown" });
    expect(noNps.components.nps).toBeUndefined();
    expect(noNps.score).not.toBeNull();
    // Usage is 71 (80% adoption, flat trend) and engagement 100: (71*40 + 100*15) / 55 = 79
    expect(noNps.score).toBe(79);
    expect(Math.abs(noNps.score! - withAll.score!)).toBeLessThan(15);
  });

  it("treats no usage data as unknown, not zero", () => {
    expect(scoreUsage({ ...base, hasUsageData: false })).toBeUndefined();
  });

  it("returns null when nothing is known", () => {
    const r = computeHealth(base, {
      ...DEFAULT_HEALTH_CONFIG,
      weights: { usage: 0, engagement: 0, nps: 0, support: 0, payment: 0 },
    });
    expect(r.score).toBeNull();
    expect(r.band).toBeNull();
  });

  it("leaves a brand-new company with no data unscored instead of red", () => {
    const r = computeHealth({
      seats: null,
      contactCount: 3,
      activeUsers30d: 0,
      eventsLast30d: 0,
      eventsPrev30d: 0,
      hasUsageData: false,
      daysSinceLastActivity: null,
      nps: null,
      openTickets: null,
      paymentStatus: "unknown",
    });
    expect(r).toEqual({ score: null, band: null, components: {} });
  });

  it("respects custom thresholds", () => {
    const cfg = { ...DEFAULT_HEALTH_CONFIG, thresholds: { green: 99, amber: 50 } };
    expect(computeHealth(base, cfg).band).toBe("amber");
  });

  it("decays engagement linearly", () => {
    expect(scoreEngagement({ ...base, daysSinceLastActivity: 14 }, 60)).toBe(100);
    expect(scoreEngagement({ ...base, daysSinceLastActivity: 37 }, 60)).toBe(50);
    expect(scoreEngagement({ ...base, daysSinceLastActivity: 60 }, 60)).toBe(0);
    expect(scoreEngagement({ ...base, daysSinceLastActivity: null }, 60)).toBeUndefined();
  });

  it("maps NPS buckets", () => {
    expect(scoreNps(10)).toBe(100);
    expect(scoreNps(7)).toBe(65);
    expect(scoreNps(0)).toBe(0);
    expect(scoreNps(null)).toBeUndefined();
  });

  it("caps adoption above 100% of seats", () => {
    expect(scoreUsage({ ...base, activeUsers30d: 50 })).toBe(85); // 100*0.7 + 50*0.3
  });
});
