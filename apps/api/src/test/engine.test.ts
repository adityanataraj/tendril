import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { addDays } from "@tendril/core";
import { companies, contacts, events, healthSnapshots, playbooks, tasks, webhooks } from "@tendril/db";
import { hmacSha256 } from "../lib/crypto";
import { closeDb, getDb } from "../lib/db";
import { getIntegrationSecret, saveIntegration } from "../lib/settings";
import { recalculateHealth } from "../services/health";
import { evaluatePlaybooks } from "../services/playbooks";
import { emitWebhook } from "../services/webhooks";
import { itemMrrCents, rollupSubscriptions, syncStripe, verifyStripeSignature } from "../integrations/stripe";
import { syncHubSpot } from "../integrations/hubspot";
import { callerFor, getApp, makeUser, resetDb } from "./helpers";

beforeEach(resetDb);
afterAll(async () => {
  await (await getApp()).close();
  await closeDb();
});

async function companyWithUsage(name: string, opts: { active: number; seats: number; lastActivityDaysAgo: number | null }) {
  const db = getDb();
  const now = new Date();
  const [c] = await db
    .insert(companies)
    .values({
      name,
      seats: opts.seats,
      paymentStatus: "ok",
      nps: 9,
      openTickets: 0,
      lastActivityAt: opts.lastActivityDaysAgo === null ? null : addDays(now, -opts.lastActivityDaysAgo),
    })
    .returning();
  const people = await db
    .insert(contacts)
    .values(Array.from({ length: opts.seats }, (_, i) => ({ companyId: c.id, name: `P${i}` })))
    .returning();
  const rows = [];
  for (let d = 1; d < 60; d++) {
    for (const p of people.slice(0, opts.active)) rows.push({ companyId: c.id, contactId: p.id, name: "x", occurredAt: addDays(now, -d) });
  }
  if (rows.length) await db.insert(events).values(rows);
  return c;
}

describe("health engine", () => {
  it("scores companies, stores a daily snapshot and fires a webhook when the band changes", async () => {
    const good = await companyWithUsage("Good", { active: 9, seats: 10, lastActivityDaysAgo: 3 });
    const bad = await companyWithUsage("Bad", { active: 0, seats: 10, lastActivityDaysAgo: 90 });
    await getDb().update(companies).set({ nps: 2, openTickets: 5, paymentStatus: "failed" }).where(eq(companies.id, bad.id));
    // give "bad" some history so it has usage data
    await getDb().insert(events).values({ companyId: bad.id, name: "x", occurredAt: addDays(new Date(), -100) });

    const r = await recalculateHealth();
    expect(r.companies).toBe(2);
    const [g] = await getDb().select().from(companies).where(eq(companies.id, good.id));
    const [b] = await getDb().select().from(companies).where(eq(companies.id, bad.id));
    expect(g.healthBand).toBe("green");
    expect(b.healthBand).toBe("red");
    const snaps = await getDb().select().from(healthSnapshots).where(eq(healthSnapshots.companyId, good.id));
    expect(snaps).toHaveLength(1);
    // 90% adoption * 0.7 + a roughly flat trend * 0.3
    expect(snaps[0].components.usage).toBeGreaterThan(70);

    // Changing an input through the API recalculates (inline queue in tests)
    const csm = callerFor(await makeUser("csm"));
    await csm.companies.update({ id: good.id, patch: { paymentStatus: "failed", openTickets: 6, nps: 1 } });
    const [g2] = await getDb().select().from(companies).where(eq(companies.id, good.id));
    expect(g2.healthScore!).toBeLessThan(g.healthScore!);
  });

  it("lets admins change weights and rescoring follows", async () => {
    const c = await companyWithUsage("W", { active: 1, seats: 10, lastActivityDaysAgo: 1 });
    const admin = callerFor(await makeUser("admin"));
    await recalculateHealth();
    const before = (await admin.companies.get({ id: c.id })).healthScore!;
    await admin.settings.updateHealth({
      weights: { usage: 100, engagement: 0, nps: 0, support: 0, payment: 0 },
      thresholds: { green: 70, amber: 40 },
      engagementWindowDays: 60,
    });
    const after = (await admin.companies.get({ id: c.id })).healthScore!;
    expect(after).toBeLessThan(before);
    await expect(
      admin.settings.updateHealth({
        weights: { usage: 1, engagement: 0, nps: 0, support: 0, payment: 0 },
        thresholds: { green: 30, amber: 40 },
        engagementWindowDays: 60,
      }),
    ).rejects.toThrow();
  });
});

describe("playbooks", () => {
  it("creates tasks for matching companies, assigns the owner, and respects cooldown", async () => {
    const owner = await makeUser("csm");
    const db = getDb();
    const [c] = await db.insert(companies).values({ name: "Acme", ownerId: owner.id, paymentStatus: "overdue" }).returning();
    await db.insert(companies).values({ name: "Fine", paymentStatus: "ok" });
    await db.insert(playbooks).values({
      name: "Dunning",
      trigger: { type: "payment_issue" },
      steps: [
        { title: "Call {{company}} about billing", dueInDays: 1, assignee: "owner" },
        { title: "Escalate", dueInDays: 5, assignee: "owner" },
      ],
      cooldownDays: 30,
    });
    const r1 = await evaluatePlaybooks();
    expect(r1.started).toBe(1);
    const created = await db.select().from(tasks).where(eq(tasks.companyId, c.id));
    expect(created.map((t) => t.title).sort()).toEqual(["Call Acme about billing", "Escalate"]);
    expect(created.every((t) => t.assigneeId === owner.id)).toBe(true);
    expect((await evaluatePlaybooks()).started).toBe(0); // cooldown
    expect((await evaluatePlaybooks({ now: addDays(new Date(), 31) })).started).toBe(1);

    const caller = callerFor(owner);
    const preview = await caller.playbooks.preview({ trigger: { type: "payment_issue" } });
    expect(preview.map((p) => p.name)).toEqual(["Acme"]);
    const mine = await caller.tasks.list({ assigneeId: owner.id });
    expect(mine.length).toBe(4);
    await caller.tasks.update({ id: mine[0].id, patch: { status: "done" } });
    expect((await caller.tasks.list({ assigneeId: owner.id })).length).toBe(3);
  });
});

describe("outbound webhooks", () => {
  it("delivers signed payloads to subscribers only", async () => {
    const received: { headers: IncomingMessage["headers"]; body: string }[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        received.push({ headers: req.headers, body });
        res.writeHead(200).end("ok");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
    const admin = callerFor(await makeUser("admin"));
    const hook = await admin.webhooks.create({ url, events: ["task.created"] });
    await admin.webhooks.create({ url: `${url}?other`, events: ["company.created"] });

    await emitWebhook("task.created", { id: "t1" });
    expect(received).toHaveLength(1);
    const { headers, body } = received[0];
    expect(headers["x-tendril-event"]).toBe("task.created");
    const sig = String(headers["x-tendril-signature"]);
    const [, t, v1] = sig.match(/^t=(\d+),v1=([a-f0-9]+)$/)!;
    expect(v1).toBe(hmacSha256(hook.secret, `${t}.${body}`));
    expect(JSON.parse(body)).toMatchObject({ event: "task.created", data: { id: "t1" } });
    const [stored] = await getDb().select().from(webhooks).where(eq(webhooks.id, hook.id));
    expect(stored.lastStatus).toBe(200);
    server.close();
  });

  it("rejects non-http URLs", async () => {
    const admin = callerFor(await makeUser("admin"));
    await expect(admin.webhooks.create({ url: "file:///etc/passwd" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

function fakeFetch(routes: Record<string, unknown>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    const key = Object.keys(routes).find((k) => url.includes(k));
    if (!key) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(routes[key]), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

describe("Stripe", () => {
  it("normalises prices to monthly", () => {
    expect(itemMrrCents({ unit_amount: 120_000, currency: "usd", recurring: { interval: "year", interval_count: 1 } })).toBe(10_000);
    expect(itemMrrCents({ unit_amount: 5_000, currency: "usd", recurring: { interval: "month", interval_count: 3 } }, 3)).toBe(5_000);
    expect(itemMrrCents({ unit_amount: 1_000, currency: "usd", recurring: null })).toBe(0);
  });

  it("rolls up subscriptions per customer with payment status", () => {
    const price = { unit_amount: 10_000, currency: "usd", recurring: { interval: "month" as const, interval_count: 1 } };
    const r = rollupSubscriptions([
      { id: "s1", status: "active", customer: "cus_1", items: { data: [{ quantity: 2, price }] } },
      { id: "s2", status: "past_due", customer: "cus_1", items: { data: [{ price }] } },
      { id: "s3", status: "canceled", customer: "cus_2", items: { data: [{ price }] } },
    ]);
    expect(r.get("cus_1")).toMatchObject({ mrrCents: 30_000, paymentStatus: "overdue", currency: "USD" });
    expect(r.get("cus_2")).toMatchObject({ mrrCents: 0, paymentStatus: "ok" });
  });

  it("verifies webhook signatures", () => {
    const now = Date.now();
    const t = Math.floor(now / 1000);
    const body = '{"type":"invoice.paid"}';
    const header = `t=${t},v1=${hmacSha256("whsec_x", `${t}.${body}`)}`;
    expect(verifyStripeSignature(body, header, "whsec_x", now)).toBe(true);
    expect(verifyStripeSignature(body + " ", header, "whsec_x", now)).toBe(false);
    expect(verifyStripeSignature(body, header, "whsec_x", now + 10 * 60_000)).toBe(false);
  });

  it("syncs MRR and payment status onto matched companies (by email domain)", async () => {
    await saveIntegration("stripe", { enabled: true, secrets: { secretKey: "sk_test_123" } });
    expect(await getIntegrationSecret("stripe", "secretKey")).toBe("sk_test_123");
    const [c] = await getDb().insert(companies).values({ name: "Acme", domain: "acme.com" }).returning();
    const price = { unit_amount: 240_000, currency: "eur", recurring: { interval: "year", interval_count: 1 } };
    const r = await syncStripe({
      fetchImpl: fakeFetch({
        "/v1/subscriptions": {
          has_more: false,
          data: [
            { id: "s1", status: "past_due", customer: { id: "cus_A", email: "billing@acme.com", metadata: {} }, items: { data: [{ quantity: 1, price }] } },
            { id: "s2", status: "active", customer: { id: "cus_B", email: "x@nomatch.com", metadata: {} }, items: { data: [{ price }] } },
          ],
        },
      }),
    });
    expect(r).toMatchObject({ customers: 2, matched: 1, unmatched: ["x@nomatch.com"] });
    const [after] = await getDb().select().from(companies).where(eq(companies.id, c.id));
    expect(after).toMatchObject({ mrrCents: 20_000, currency: "EUR", paymentStatus: "overdue", stripeCustomerId: "cus_A" });
  });

  it("accepts signed webhooks over HTTP", async () => {
    await saveIntegration("stripe", { enabled: true, secrets: { secretKey: "sk", webhookSecret: "whsec_test" } });
    const app = await getApp();
    const body = JSON.stringify({ type: "invoice.paid", data: { object: { customer: "cus_Z" } } });
    const t = Math.floor(Date.now() / 1000);
    const bad = await app.inject({ method: "POST", url: "/v1/integrations/stripe/webhook", payload: body, headers: { "content-type": "application/json", "stripe-signature": `t=${t},v1=deadbeef` } });
    expect(bad.statusCode).toBe(400);
    const ok = await app.inject({
      method: "POST",
      url: "/v1/integrations/stripe/webhook",
      payload: body,
      headers: { "content-type": "application/json", "stripe-signature": `t=${t},v1=${hmacSha256("whsec_test", `${t}.${body}`)}` },
    });
    expect(ok.statusCode).toBe(200);
  });
});

describe("HubSpot", () => {
  it("syncs companies, owners and contacts", async () => {
    const owner = await makeUser("csm", "rep@test.dev");
    await saveIntegration("hubspot", { enabled: true, secrets: { accessToken: "pat-123" } });
    const [existing] = await getDb().insert(companies).values({ name: "Old name", domain: "acme.com", mrrCents: 500 }).returning();
    const [named] = await getDb().insert(companies).values({ name: "Beta Corp (set in Tendril)", domain: "beta.com" }).returning();
    const r = await syncHubSpot(
      fakeFetch({
        "/crm/v3/owners": { results: [{ id: "77", email: "REP@test.dev" }] },
        "/crm/v3/objects/companies": {
          results: [
            { id: "h1", properties: { name: "Acme", domain: "acme.com", hubspot_owner_id: "77" } },
            { id: "h2", properties: { name: "NewCo", domain: "newco.com", hubspot_owner_id: null } },
            { id: "h3", properties: { name: "", domain: "beta.com", hubspot_owner_id: null } },
            { id: "h4", properties: { name: null, domain: "noname.com", hubspot_owner_id: null } },
          ],
        },
        "/crm/v3/objects/contacts": {
          results: [
            { id: "p1", properties: { email: "Ana@acme.com", firstname: "Ana", lastname: "P", jobtitle: "CTO", associatedcompanyid: "h1" } },
            { id: "p2", properties: { email: "x@nowhere.com", firstname: "X", associatedcompanyid: "h9" } },
          ],
        },
      }),
    );
    expect(r).toEqual({ companiesCreated: 2, companiesUpdated: 2, contactsUpserted: 1, contactsSkipped: 1 });
    // A blank HubSpot name never overwrites a real one; new nameless companies fall back to the domain
    const [beta] = await getDb().select().from(companies).where(eq(companies.id, named.id));
    expect(beta).toMatchObject({ name: "Beta Corp (set in Tendril)", hubspotId: "h3" });
    const [noname] = await getDb().select().from(companies).where(eq(companies.hubspotId, "h4"));
    expect(noname.name).toBe("noname.com");
    const [acme] = await getDb().select().from(companies).where(eq(companies.id, existing.id));
    expect(acme).toMatchObject({ name: "Acme", hubspotId: "h1", ownerId: owner.id, mrrCents: 500 });
    const people = await getDb().select().from(contacts).where(eq(contacts.companyId, existing.id));
    expect(people[0]).toMatchObject({ name: "Ana P", email: "ana@acme.com", title: "CTO" });
  });
});
