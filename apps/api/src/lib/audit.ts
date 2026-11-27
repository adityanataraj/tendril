import { auditLog } from "@tendril/db";
import { getDb } from "./db";

export interface Actor {
  userId: string | null;
  /** "user", "api_key:tdl_ab12", "system", "integration:stripe" */
  label: string;
}

export const SYSTEM: Actor = { userId: null, label: "system" };

export async function audit(
  actor: Actor,
  action: string,
  entityType: string,
  entityId: string | null,
  changes?: Record<string, unknown>,
) {
  await getDb().insert(auditLog).values({
    userId: actor.userId,
    actor: actor.label,
    action,
    entityType,
    entityId,
    changes: changes ?? null,
  });
}

/** Keep only keys whose values changed, as { key: [before, after] }. */
export function diff(before: Record<string, unknown>, after: Record<string, unknown>) {
  const out: Record<string, [unknown, unknown]> = {};
  for (const key of Object.keys(after)) {
    if (key === "updatedAt") continue;
    const a = before[key];
    const b = after[key];
    if (JSON.stringify(a) !== JSON.stringify(b)) out[key] = [a ?? null, b ?? null];
  }
  return out;
}
