import { describe, expect, it } from "vitest";
import { classifyRevenueChange, computeRetention, monthlyMovements } from "./revenue";

const d = (s: string) => new Date(`${s}T12:00:00Z`);

describe("classifyRevenueChange", () => {
  it("classifies movements", () => {
    expect(classifyRevenueChange(0, 100, false)).toBe("new");
    expect(classifyRevenueChange(0, 100, true)).toBe("reactivation");
    expect(classifyRevenueChange(100, 150, true)).toBe("expansion");
    expect(classifyRevenueChange(150, 100, true)).toBe("contraction");
    expect(classifyRevenueChange(100, 0, true)).toBe("churn");
    expect(classifyRevenueChange(100, 100, true)).toBeNull();
  });
});

describe("computeRetention", () => {
  const changes = [
    // A: 1000 -> expands to 1500 in period
    { companyId: "A", mrrBeforeCents: 0, mrrAfterCents: 1000, occurredAt: d("2025-06-01") },
    { companyId: "A", mrrBeforeCents: 1000, mrrAfterCents: 1500, occurredAt: d("2026-03-01") },
    // B: 2000 -> churns in period
    { companyId: "B", mrrBeforeCents: 0, mrrAfterCents: 2000, occurredAt: d("2025-01-01") },
    { companyId: "B", mrrBeforeCents: 2000, mrrAfterCents: 0, occurredAt: d("2026-02-01") },
    // C: 1000 -> contracts to 500
    { companyId: "C", mrrBeforeCents: 0, mrrAfterCents: 1000, occurredAt: d("2025-03-01") },
    { companyId: "C", mrrBeforeCents: 1000, mrrAfterCents: 500, occurredAt: d("2026-04-01") },
    // D: new in period, excluded from cohort
    { companyId: "D", mrrBeforeCents: 0, mrrAfterCents: 3000, occurredAt: d("2026-05-01") },
    // E: goes up then back down within the period -> nets to zero
    { companyId: "E", mrrBeforeCents: 0, mrrAfterCents: 1000, occurredAt: d("2025-01-01") },
    { companyId: "E", mrrBeforeCents: 1000, mrrAfterCents: 2000, occurredAt: d("2026-02-01") },
    { companyId: "E", mrrBeforeCents: 2000, mrrAfterCents: 1000, occurredAt: d("2026-05-01") },
  ];
  const r = computeRetention(changes, d("2026-01-01"), d("2026-12-31"));

  it("builds the starting cohort", () => {
    expect(r.startingMrrCents).toBe(5000); // A1000 + B2000 + C1000 + E1000
    expect(r.endingCohortMrrCents).toBe(3000); // A1500 + B0 + C500 + E1000
  });

  it("splits movements", () => {
    expect(r.expansionCents).toBe(500);
    expect(r.contractionCents).toBe(500);
    expect(r.churnCents).toBe(2000);
    expect(r.churnedCompanies).toBe(1);
    expect(r.newMrrCents).toBe(3000);
  });

  it("computes NRR and GRR", () => {
    expect(r.nrr).toBeCloseTo(0.6);
    expect(r.grr).toBeCloseTo(2500 / 5000); // A1000 + C500 + E1000
  });

  it("returns null ratios for an empty cohort", () => {
    const empty = computeRetention([], d("2026-01-01"), d("2026-02-01"));
    expect(empty.nrr).toBeNull();
    expect(empty.grr).toBeNull();
  });
});

describe("monthlyMovements", () => {
  it("buckets signed deltas by month", () => {
    const rows = monthlyMovements(
      [
        { companyId: "A", type: "new", mrrBeforeCents: 0, mrrAfterCents: 100, occurredAt: d("2026-01-10") },
        { companyId: "B", type: "churn", mrrBeforeCents: 300, mrrAfterCents: 0, occurredAt: d("2026-01-20") },
        { companyId: "A", type: "expansion", mrrBeforeCents: 100, mrrAfterCents: 150, occurredAt: d("2026-02-02") },
        { companyId: "A", type: "expansion", mrrBeforeCents: 150, mrrAfterCents: 200, occurredAt: d("2027-02-02") },
      ],
      ["2026-01", "2026-02"],
    );
    expect(rows[0]).toMatchObject({ month: "2026-01", new: 100, churn: -300, net: -200 });
    expect(rows[1]).toMatchObject({ month: "2026-02", expansion: 50, net: 50 });
  });
});
