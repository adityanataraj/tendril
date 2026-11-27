import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { addDays, parseCsv, toISODate } from "@tendril/core";
import { companies, revenueChanges } from "@tendril/db";
import { closeDb, getDb } from "../lib/db";
import { exportCompaniesCsv, listCompanies } from "../services/companies";
import { revenueOverview } from "../services/revenue";
import { callerFor, getApp, makeUser, resetDb } from "./helpers";

beforeEach(resetDb);
afterAll(async () => {
  await (await getApp()).close();
  await closeDb();
});

describe("companies", () => {
  it("records revenue movements when MRR changes and when a company churns", async () => {
    const csm = callerFor(await makeUser("csm"));
    const c = await csm.companies.create({ name: "Acme", mrrCents: 100_000 });
    await csm.companies.update({ id: c.id, patch: { mrrCents: 150_000 } });
    await csm.companies.update({ id: c.id, patch: { mrrCents: 120_000 } });
    await csm.companies.update({ id: c.id, patch: { status: "churned" } });
    const changes = await getDb().select().from(revenueChanges).where(eq(revenueChanges.companyId, c.id)).orderBy(revenueChanges.occurredAt);
    expect(changes.map((x) => x.type)).toEqual(["new", "expansion", "contraction", "churn"]);
    const [after] = await getDb().select().from(companies).where(eq(companies.id, c.id));
    expect(after.mrrCents).toBe(0);
    await csm.companies.update({ id: c.id, patch: { status: "active", mrrCents: 90_000 } });
    const [last] = await getDb().select().from(revenueChanges).where(eq(revenueChanges.companyId, c.id)).orderBy(revenueChanges.occurredAt).limit(1).offset(4);
    expect(last.type).toBe("reactivation");
  });

  it("computes ARR and retention for the dashboard", async () => {
    const db = getDb();
    const [a, b] = await db.insert(companies).values([{ name: "A", mrrCents: 2000 }, { name: "B", mrrCents: 0, status: "churned" }]).returning();
    const longAgo = addDays(new Date(), -500);
    await db.insert(revenueChanges).values([
      { companyId: a.id, type: "new", mrrBeforeCents: 0, mrrAfterCents: 1000, occurredAt: longAgo },
      { companyId: a.id, type: "expansion", mrrBeforeCents: 1000, mrrAfterCents: 2000, occurredAt: addDays(new Date(), -30) },
      { companyId: b.id, type: "new", mrrBeforeCents: 0, mrrAfterCents: 1000, occurredAt: longAgo },
      { companyId: b.id, type: "churn", mrrBeforeCents: 1000, mrrAfterCents: 0, occurredAt: addDays(new Date(), -10) },
    ]);
    const r = await revenueOverview();
    expect(r.arrCents).toBe(24_000);
    expect(r.retention.nrr).toBeCloseTo(1.0); // 2000 retained of 2000 starting
    expect(r.retention.grr).toBeCloseTo(0.5);
    expect(r.movements).toHaveLength(12);
    expect(r.movements.reduce((s, m) => s + m.churn, 0)).toBe(-1000);
  });

  it("filters with segment filters, including money, dates and custom fields", async () => {
    const db = getDb();
    const today = new Date();
    await db.insert(companies).values([
      { name: "Big Soon", mrrCents: 500_000, renewalDate: toISODate(addDays(today, 20)), healthBand: "red", custom: { region: "EMEA" } },
      { name: "Small Later", mrrCents: 10_000, renewalDate: toISODate(addDays(today, 200)), healthBand: "green", custom: { region: "NA" } },
      { name: "Unscored", mrrCents: 0, custom: {} },
    ]);
    const names = async (filters: Parameters<typeof listCompanies>[0]["filters"], q?: string) =>
      (await listCompanies({ filters, q })).rows.map((r) => r.name).sort();

    expect(await names([{ field: "mrrCents", op: "gt", value: 1000 }])).toEqual(["Big Soon"]);
    expect(await names([{ field: "renewalDate", op: "within_next_days", value: 30 }])).toEqual(["Big Soon"]);
    expect(await names([{ field: "healthBand", op: "in", value: ["red", "green"] }])).toEqual(["Big Soon", "Small Later"]);
    expect(await names([{ field: "healthBand", op: "is_empty" }])).toEqual(["Unscored"]);
    expect(await names([{ field: "custom.region", op: "eq", value: "NA" }])).toEqual(["Small Later"]);
    expect(await names([{ field: "name", op: "contains", value: "100%_" }])).toEqual([]);
    expect(await names([], "later")).toEqual(["Small Later"]);
    await expect(listCompanies({ filters: [{ field: "custom.x; drop table", op: "eq", value: 1 }] })).rejects.toThrow(/Invalid custom field/);
    await expect(listCompanies({ filters: [{ field: "password", op: "eq", value: 1 }] })).rejects.toThrow(/Unknown field/);
  });

  it("sorts and paginates", async () => {
    await getDb().insert(companies).values(Array.from({ length: 7 }, (_, i) => ({ name: `C${i}`, mrrCents: i * 100 })));
    const p1 = await listCompanies({ sort: "mrrCents", dir: "desc", pageSize: 3 });
    expect(p1.total).toBe(7);
    expect(p1.totalMrrCents).toBe(2100);
    expect(p1.rows.map((r) => r.name)).toEqual(["C6", "C5", "C4"]);
    const p3 = await listCompanies({ sort: "mrrCents", dir: "desc", pageSize: 3, page: 3 });
    expect(p3.rows.map((r) => r.name)).toEqual(["C0"]);
  });

  it("imports a CSV (dry run, then for real, then as an update) and exports it again", async () => {
    const admin = await makeUser("admin", "owner@test.dev");
    const caller = callerFor(admin);
    await caller.settings.createCustomField({ key: "industry", label: "Industry", type: "text" });
    const csv = [
      "Company,Domain,ARR,Renewal Date,Owner,Industry",
      "Acme,acme.com,\"$120,000\",2027-03-01,owner@test.dev,SaaS",
      "Beta,beta.com,24000,2027-06-01,nobody@test.dev,Retail",
      ",broken.com,1,2027-01-01,,",
    ].join("\n");

    const dry = await caller.companies.import({ csv, dryRun: true });
    expect(dry).toMatchObject({ created: 2, updated: 0, skipped: 1, dryRun: true });
    expect((await listCompanies({})).total).toBe(0);

    const real = await caller.companies.import({ csv });
    expect(real).toMatchObject({ created: 2, updated: 0, skipped: 1 });
    expect(real.warnings[0]).toMatch(/nobody@test.dev/);
    const acme = (await listCompanies({ q: "acme" })).rows[0];
    expect(acme).toMatchObject({ mrrCents: 1_000_000, ownerId: admin.id, renewalDate: "2027-03-01", custom: { industry: "SaaS" } });

    const again = await caller.companies.import({ csv: "name,domain,mrr\nAcme Corp,acme.com,11000" });
    expect(again).toMatchObject({ created: 0, updated: 1 });
    const acme2 = (await listCompanies({ q: "acme" })).rows[0];
    expect(acme2).toMatchObject({ name: "Acme Corp", mrrCents: 1_100_000, custom: { industry: "SaaS" } });

    const out = parseCsv(await exportCompaniesCsv({ sort: "name" }));
    expect(out[0]).toContain("custom.industry");
    expect(out[1][0]).toBe("Acme Corp");
    expect(out[1][out[0].indexOf("arr")]).toBe("132000.00");
    expect(out[1][out[0].indexOf("owner_email")]).toBe("owner@test.dev");
  });

  it("serves CSV export over HTTP only to signed-in users", async () => {
    const app = await getApp();
    const res = await app.inject({ method: "GET", url: "/v1/export/companies.csv" });
    expect(res.statusCode).toBe(401);
  });

  it("logs activities and keeps last activity current", async () => {
    const csm = callerFor(await makeUser("csm"));
    const c = await csm.companies.create({ name: "Acme" });
    const older = addDays(new Date(), -40);
    await csm.companies.logActivity({ companyId: c.id, type: "meeting", title: "QBR" });
    await csm.companies.logActivity({ companyId: c.id, type: "note", title: "Old note", occurredAt: older });
    const fresh = await csm.companies.get({ id: c.id });
    expect(Date.now() - fresh.lastActivityAt!.getTime()).toBeLessThan(60_000);
    const d = await csm.companies.details({ id: c.id });
    expect(d.timeline.map((t) => t.title)).toEqual(["QBR", "Old note"]);
    expect(d.timeline[0].userName).toBe("csm");
  });
});
