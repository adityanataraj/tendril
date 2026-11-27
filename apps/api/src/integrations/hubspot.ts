import { eq } from "drizzle-orm";
import { companies, contacts, users } from "@tendril/db";
import type { Actor } from "../lib/audit";
import { getDb } from "../lib/db";
import { getIntegrationSecret, saveIntegration } from "../lib/settings";
import { createCompany, updateCompany } from "../services/companies";

const BASE = "https://api.hubapi.com";
const ACTOR: Actor = { userId: null, label: "integration:hubspot" };

interface HubSpotObject {
  id: string;
  properties: Record<string, string | null>;
}

async function* paginate(
  path: string,
  token: string,
  fetchImpl: typeof fetch,
  params: Record<string, string>,
): AsyncGenerator<HubSpotObject> {
  let after: string | undefined;
  for (let page = 0; page < 1000; page++) {
    const qs = new URLSearchParams({ limit: "100", ...params, ...(after ? { after } : {}) });
    const res = await fetchImpl(`${BASE}${path}?${qs}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 401) throw new Error("HubSpot rejected the access token (401)");
    if (!res.ok) throw new Error(`HubSpot ${path} responded ${res.status}`);
    const body = (await res.json()) as { results: HubSpotObject[]; paging?: { next?: { after: string } } };
    for (const r of body.results) yield r;
    after = body.paging?.next?.after;
    if (!after) return;
  }
}

/**
 * Pull companies and contacts from HubSpot (private app token with crm.objects.companies.read,
 * crm.objects.contacts.read and crm.objects.owners.read scopes). HubSpot is treated as the source
 * of truth for name, domain and owner; Tendril-only fields are left alone.
 */
export async function syncHubSpot(fetchImpl: typeof fetch = fetch) {
  const token = await getIntegrationSecret("hubspot", "accessToken");
  if (!token) throw new Error("HubSpot is not connected");
  const db = getDb();
  const result = { companiesCreated: 0, companiesUpdated: 0, contactsUpserted: 0, contactsSkipped: 0 };
  try {
    // Owners: map HubSpot owner id -> Tendril user by email
    const userByEmail = new Map(
      (await db.select({ id: users.id, email: users.email }).from(users)).map((u) => [u.email.toLowerCase(), u.id]),
    );
    const ownerMap = new Map<string, string>();
    for await (const o of paginate("/crm/v3/owners", token, fetchImpl, {})) {
      const email = (o as unknown as { email?: string }).email?.toLowerCase();
      const uid = email ? userByEmail.get(email) : undefined;
      if (uid) ownerMap.set(String(o.id), uid);
    }

    const hsToLocal = new Map<string, string>();
    for await (const c of paginate("/crm/v3/objects/companies", token, fetchImpl, {
      properties: "name,domain,hubspot_owner_id",
    })) {
      const p = c.properties;
      const hsName = p.name?.trim() || null;
      const domain = p.domain?.trim().toLowerCase() || null;
      const ownerId = p.hubspot_owner_id ? ownerMap.get(p.hubspot_owner_id) : undefined;
      let [existing] = await db.select().from(companies).where(eq(companies.hubspotId, c.id));
      if (!existing && domain) [existing] = await db.select().from(companies).where(eq(companies.domain, domain));
      if (existing) {
        await updateCompany(
          existing.id,
          // Only overwrite with values HubSpot actually has, so a blank HubSpot field
          // never wipes a name or domain set in Tendril (CSV, API or by hand).
          { ...(hsName ? { name: hsName } : {}), ...(domain ? { domain } : {}), ...(ownerId ? { ownerId } : {}) },
          ACTOR,
          "hubspot",
        );
        if (existing.hubspotId !== c.id) await db.update(companies).set({ hubspotId: c.id }).where(eq(companies.id, existing.id));
        hsToLocal.set(c.id, existing.id);
        result.companiesUpdated++;
      } else {
        const name = hsName ?? domain ?? `HubSpot company ${c.id}`;
        const created = await createCompany({ name, domain, ownerId: ownerId ?? null }, ACTOR, "hubspot");
        await db.update(companies).set({ hubspotId: c.id }).where(eq(companies.id, created.id));
        hsToLocal.set(c.id, created.id);
        result.companiesCreated++;
      }
    }

    for await (const ct of paginate("/crm/v3/objects/contacts", token, fetchImpl, {
      properties: "email,firstname,lastname,jobtitle,associatedcompanyid",
    })) {
      const p = ct.properties;
      const companyId = p.associatedcompanyid ? hsToLocal.get(p.associatedcompanyid) : undefined;
      if (!companyId) {
        result.contactsSkipped++;
        continue;
      }
      const email = p.email?.toLowerCase() || null;
      const name = [p.firstname, p.lastname].filter(Boolean).join(" ") || email || `HubSpot contact ${ct.id}`;
      const values = { companyId, name, email, title: p.jobtitle || null, hubspotId: ct.id };
      await db
        .insert(contacts)
        .values(values)
        .onConflictDoUpdate({ target: contacts.hubspotId, set: { companyId, name, email, title: values.title } });
      result.contactsUpserted++;
    }

    const summary = `${result.companiesCreated} companies created, ${result.companiesUpdated} updated, ${result.contactsUpserted} contacts synced`;
    await saveIntegration("hubspot", { lastSyncAt: new Date().toISOString(), lastError: null, lastResult: summary });
    return result;
  } catch (err) {
    await saveIntegration("hubspot", { lastSyncAt: new Date().toISOString(), lastError: (err as Error).message });
    throw err;
  }
}
