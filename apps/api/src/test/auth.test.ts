import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb } from "../lib/db";
import { ensureBootstrapAdmin } from "../services/auth";
import { callerFor, getApp, makeUser, resetDb, trpcHttp } from "./helpers";

beforeEach(resetDb);
afterAll(async () => {
  await (await getApp()).close();
  await closeDb();
});

function cookieFrom(setCookie: string | string[] | undefined) {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return list.map((c) => c.split(";")[0]).join("; ");
}

describe("auth", () => {
  it("bootstraps the first admin from env only when there are no users", async () => {
    process.env.ADMIN_EMAIL = "boot@test.dev";
    process.env.ADMIN_PASSWORD = "bootstrap-password";
    await ensureBootstrapAdmin(() => {});
    await ensureBootstrapAdmin(() => {});
    const login = await trpcHttp("auth.login", { email: "BOOT@test.dev", password: "bootstrap-password" });
    expect(login.status).toBe(200);
    expect((login.data as { role: string }).role).toBe("admin");
    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD;
  });

  it("logs in with a session cookie, reads me, and logs out", async () => {
    await makeUser("csm", "maya@test.dev");
    const bad = await trpcHttp("auth.login", { email: "maya@test.dev", password: "wrong" });
    expect(bad.error?.data.code).toBe("UNAUTHORIZED");

    const ok = await trpcHttp("auth.login", { email: "maya@test.dev", password: "correct horse battery" });
    const cookie = cookieFrom(ok.setCookie);
    expect(cookie).toMatch(/^tendril_session=/);
    expect(String(ok.setCookie)).toMatch(/HttpOnly/i);

    const me = await trpcHttp("auth.me", undefined, { cookie, method: "query" });
    expect((me.data as { email: string }).email).toBe("maya@test.dev");

    await trpcHttp("auth.logout", undefined, { cookie });
    const after = await trpcHttp("auth.me", undefined, { cookie, method: "query" });
    expect(after.data).toBeNull();
  });

  it("locks out after repeated failures", async () => {
    await makeUser("csm", "lock@test.dev");
    for (let i = 0; i < 5; i++) await trpcHttp("auth.login", { email: "lock@test.dev", password: "nope" });
    const r = await trpcHttp("auth.login", { email: "lock@test.dev", password: "correct horse battery" });
    expect(r.error?.data.code).toBe("TOO_MANY_REQUESTS");
  });

  it("rejects anonymous access to data", async () => {
    const r = await trpcHttp("companies.list", {}, { method: "query" });
    expect(r.error?.data.code).toBe("UNAUTHORIZED");
  });

  it("enforces roles: viewers read, CSMs write customers, admins manage settings", async () => {
    const viewer = callerFor(await makeUser("viewer"));
    const csm = callerFor(await makeUser("csm"));
    const admin = callerFor(await makeUser("admin"));

    await expect(viewer.companies.create({ name: "Nope" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const c = await csm.companies.create({ name: "Acme" });
    expect((await viewer.companies.list({})).total).toBe(1);

    await expect(csm.apiKeys.create({ name: "x" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      csm.playbooks.create({
        name: "x",
        trigger: { type: "payment_issue" },
        steps: [{ title: "t", dueInDays: 1, assignee: "owner" }],
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const key = await admin.apiKeys.create({ name: "ingest" });
    expect(key.secret).toMatch(/^tdl_/);

    const log = await admin.settings.audit({});
    expect(log.map((l) => l.action)).toEqual(expect.arrayContaining(["company.created", "api_key.created"]));
    expect(log.find((l) => l.action === "company.created")?.entityId).toBe(c.id);
  });

  it("prevents admins from demoting themselves", async () => {
    const u = await makeUser("admin");
    await expect(callerFor(u).users.update({ id: u.id, role: "csm" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
