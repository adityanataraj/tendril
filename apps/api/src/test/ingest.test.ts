import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { companies, contacts, events } from "@tendril/db";
import { closeDb, getDb } from "../lib/db";
import { apiKey, getApp, resetDb } from "./helpers";

beforeEach(resetDb);
afterAll(async () => {
  await (await getApp()).close();
  await closeDb();
});

async function post(path: string, body: unknown, auth?: string) {
  const app = await getApp();
  return app.inject({
    method: "POST",
    url: path,
    payload: body as object,
    headers: auth ? { authorization: auth } : {},
  });
}

describe("Segment-compatible ingestion", () => {
  it("requires an API key", async () => {
    expect((await post("/v1/track", { userId: "u1", event: "x" })).statusCode).toBe(401);
    expect((await post("/v1/track", { userId: "u1", event: "x" }, "Bearer tdl_nope")).statusCode).toBe(401);
  });

  it("creates companies, contacts and events from group/identify/track", async () => {
    const key = `Bearer ${await apiKey()}`;
    expect(
      (await post("/v1/group", { groupId: "acct_1", traits: { name: "Acme", website: "https://www.acme.io/x", plan: "Growth", seats: 20 } }, key)).json(),
    ).toEqual({ success: true });
    await post("/v1/identify", { userId: "u1", traits: { email: "Ana@Acme.io", firstName: "Ana", lastName: "Patel" }, context: { groupId: "acct_1" } }, key);
    const t = await post("/v1/track", { userId: "u1", event: "report_created", properties: { size: 3 }, messageId: "m1" }, key);
    expect(t.json()).toEqual({ success: true });
    // duplicate messageId is ignored
    await post("/v1/track", { userId: "u1", event: "report_created", messageId: "m1" }, key);

    const db = getDb();
    const [c] = await db.select().from(companies).where(eq(companies.externalId, "acct_1"));
    expect(c).toMatchObject({ name: "Acme", domain: "acme.io", plan: "Growth", seats: 20 });
    const [p] = await db.select().from(contacts).where(eq(contacts.externalId, "u1"));
    expect(p).toMatchObject({ name: "Ana Patel", email: "ana@acme.io", companyId: c.id });
    expect(p.lastSeenAt).not.toBeNull();
    const ev = await db.select().from(events).where(eq(events.companyId, c.id));
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ name: "report_created", contactId: p.id, properties: { size: 3 } });
  });

  it("matches identify to a company by email domain", async () => {
    const key = `Bearer ${await apiKey()}`;
    await getDb().insert(companies).values({ name: "Beta", domain: "beta.com" });
    const r = await post("/v1/identify", { userId: "u9", traits: { email: "x@beta.com" } }, key);
    expect(r.json()).toEqual({ success: true });
    const orphan = await post("/v1/identify", { userId: "u10", traits: { email: "x@unknown.com" } }, key);
    expect(orphan.statusCode).toBe(202);
    expect(orphan.json().reason).toMatch(/unknown company/);
  });

  it("accepts Segment Basic auth and processes a batch in dependency order", async () => {
    const secret = await apiKey();
    const basic = `Basic ${Buffer.from(`${secret}:`).toString("base64")}`;
    const r = await post(
      "/v1/batch",
      {
        batch: [
          { type: "track", userId: "u2", event: "login" },
          { type: "identify", userId: "u2", traits: { name: "Ben" }, context: { groupId: "acct_2" } },
          { type: "group", groupId: "acct_2", traits: { name: "Gamma" } },
          { type: "track", event: "no_owner" },
          { type: "page", name: "nope" },
        ],
      },
      basic,
    );
    const body = r.json();
    expect(body.accepted).toBe(3);
    expect(body.rejected.map((x: { index: number }) => x.index)).toEqual([3, 4]);
    const [c] = await getDb().select().from(companies).where(eq(companies.externalId, "acct_2"));
    expect(c.name).toBe("Gamma");
  });

  it("validates payloads", async () => {
    const key = `Bearer ${await apiKey()}`;
    const r = await post("/v1/track", { userId: "u1" }, key);
    expect(r.statusCode).toBe(400);
  });
});

describe("REST API", () => {
  it("creates, upserts by externalId, reads and patches companies", async () => {
    const app = await getApp();
    const auth = { authorization: `Bearer ${await apiKey()}` };
    const created = await app.inject({ method: "POST", url: "/v1/companies", headers: auth, payload: { name: "Delta", externalId: "d1", mrrCents: 50000 } });
    expect(created.statusCode).toBe(201);
    const id = created.json().data.id;
    const upsert = await app.inject({ method: "POST", url: "/v1/companies", headers: auth, payload: { name: "Delta Inc", externalId: "d1" } });
    expect(upsert.json().data.id).toBe(id);
    const got = await app.inject({ method: "GET", url: `/v1/companies/${id}`, headers: auth });
    expect(got.json().data.name).toBe("Delta Inc");
    const patched = await app.inject({ method: "PATCH", url: `/v1/companies/${id}`, headers: auth, payload: { plan: "Pro" } });
    expect(patched.json().data.plan).toBe("Pro");
    const list = await app.inject({ method: "GET", url: "/v1/companies?externalId=d1", headers: auth });
    expect(list.json().total).toBe(1);
    expect((await app.inject({ method: "GET", url: "/v1/companies/not-a-uuid", headers: auth })).statusCode).toBe(404);
  });
});
