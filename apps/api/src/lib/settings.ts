import { eq } from "drizzle-orm";
import { DEFAULT_HEALTH_CONFIG, healthConfigSchema, type HealthConfig } from "@tendril/core";
import { settings } from "@tendril/db";
import { getDb } from "./db";
import { decrypt, encrypt } from "./crypto";

export async function getSetting<T>(key: string): Promise<T | null> {
  const [row] = await getDb().select().from(settings).where(eq(settings.key, key));
  return (row?.value as T) ?? null;
}

export async function setSetting(key: string, value: unknown) {
  await getDb()
    .insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
}

export async function getHealthConfig(): Promise<HealthConfig> {
  const raw = await getSetting<unknown>("health");
  const parsed = healthConfigSchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_HEALTH_CONFIG;
}

// ---------- Integrations ----------
export type IntegrationProvider = "hubspot" | "stripe" | "slack";

export interface IntegrationRecord {
  enabled: boolean;
  /** Encrypted secrets, keyed by name. Never returned to clients. */
  secrets: Record<string, string>;
  options: Record<string, unknown>;
  lastSyncAt?: string;
  lastError?: string | null;
  lastResult?: string | null;
}

export async function getIntegration(provider: IntegrationProvider): Promise<IntegrationRecord | null> {
  return getSetting<IntegrationRecord>(`integration:${provider}`);
}

export async function getIntegrationSecret(provider: IntegrationProvider, name: string): Promise<string | null> {
  const rec = await getIntegration(provider);
  const enc = rec?.secrets?.[name];
  return enc ? decrypt(enc) : null;
}

export async function saveIntegration(
  provider: IntegrationProvider,
  patch: {
    enabled?: boolean;
    secrets?: Record<string, string | null | undefined>;
    options?: Record<string, unknown>;
    lastSyncAt?: string;
    lastError?: string | null;
    lastResult?: string | null;
  },
) {
  const current: IntegrationRecord = (await getIntegration(provider)) ?? { enabled: false, secrets: {}, options: {} };
  const secrets = { ...current.secrets };
  for (const [k, v] of Object.entries(patch.secrets ?? {})) {
    if (v === null) delete secrets[k];
    else if (v) secrets[k] = encrypt(v);
  }
  const next: IntegrationRecord = {
    ...current,
    ...patch,
    secrets,
    options: { ...current.options, ...(patch.options ?? {}) },
  };
  await setSetting(`integration:${provider}`, next);
  return next;
}
