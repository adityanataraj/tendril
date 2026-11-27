import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { Role } from "@tendril/core";
import { apiKeys, sessions, users, type User } from "@tendril/db";
import { env } from "../env";
import { hashPassword, randomToken, sha256, verifyPassword } from "../lib/crypto";
import { getDb } from "../lib/db";

export const SESSION_COOKIE = "tendril_session";
const SESSION_DAYS = 30;

export type SafeUser = Pick<User, "id" | "email" | "name" | "role" | "active">;

export function toSafeUser(u: User): SafeUser {
  return { id: u.id, email: u.email, name: u.name, role: u.role, active: u.active };
}

export async function createSession(userId: string) {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  const db = getDb();
  await db.insert(sessions).values({ tokenHash: sha256(token), userId, expiresAt });
  await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, userId));
  return { token, expiresAt };
}

export async function userForSession(token: string | undefined): Promise<SafeUser | null> {
  if (!token) return null;
  const [row] = await getDb()
    .select({ user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, sha256(token)), gt(sessions.expiresAt, new Date())));
  if (!row || !row.user.active) return null;
  return toSafeUser(row.user);
}

export async function destroySession(token: string | undefined) {
  if (!token) return;
  await getDb().delete(sessions).where(eq(sessions.tokenHash, sha256(token)));
}

export async function loginWithPassword(email: string, password: string): Promise<SafeUser | null> {
  const [u] = await getDb()
    .select()
    .from(users)
    .where(sql`lower(${users.email}) = ${email.trim().toLowerCase()}`);
  // Always run a hash comparison to keep timing similar for unknown emails.
  const ok = await verifyPassword(password, u?.passwordHash ?? "scrypt$AAAAAAAAAAAAAAAAAAAAAA==$AAAA");
  if (!u || !ok || !u.active) return null;
  return toSafeUser(u);
}

export async function createUser(input: { email: string; name: string; role: Role; password?: string }) {
  const [u] = await getDb()
    .insert(users)
    .values({
      email: input.email.trim().toLowerCase(),
      name: input.name.trim(),
      role: input.role,
      passwordHash: input.password ? await hashPassword(input.password) : null,
    })
    .returning();
  return toSafeUser(u);
}

export async function setPassword(userId: string, password: string) {
  await getDb().update(users).set({ passwordHash: await hashPassword(password) }).where(eq(users.id, userId));
  // Sign out other sessions after a password change.
  await getDb().delete(sessions).where(eq(sessions.userId, userId));
}

/** On first boot, create the admin from ADMIN_EMAIL / ADMIN_PASSWORD if there are no users. */
export async function ensureBootstrapAdmin(log: (msg: string) => void = console.log) {
  const [{ n }] = await getDb().select({ n: sql<number>`count(*)::int` }).from(users);
  if (n > 0) return;
  const email = env.adminEmail;
  const password = env.adminPassword;
  if (!email || !password) {
    log("No users exist. Set ADMIN_EMAIL and ADMIN_PASSWORD to create the first admin.");
    return;
  }
  await createUser({ email, name: "Admin", role: "admin", password });
  log(`Created admin user ${email}`);
}

/** Find or create the user for an OIDC login. */
export async function userForOidc(claims: { sub: string; email?: string; name?: string }): Promise<SafeUser | null> {
  const db = getDb();
  const [bySub] = await db.select().from(users).where(eq(users.oidcSubject, claims.sub));
  if (bySub) return bySub.active ? toSafeUser(bySub) : null;
  if (!claims.email) return null;
  const email = claims.email.toLowerCase();
  const [byEmail] = await db.select().from(users).where(eq(users.email, email));
  if (byEmail) {
    if (!byEmail.active) return null;
    await db.update(users).set({ oidcSubject: claims.sub }).where(eq(users.id, byEmail.id));
    return toSafeUser(byEmail);
  }
  const [created] = await db
    .insert(users)
    .values({ email, name: claims.name ?? email, oidcSubject: claims.sub, role: env.oidc?.defaultRole ?? "csm" })
    .returning();
  return toSafeUser(created);
}

// ---------- API keys ----------
export async function createApiKey(name: string, createdBy: string | null) {
  const secret = `tdl_${randomToken(24)}`;
  const prefix = secret.slice(0, 8);
  const [k] = await getDb()
    .insert(apiKeys)
    .values({ name, prefix, keyHash: sha256(secret), createdBy })
    .returning({ id: apiKeys.id, name: apiKeys.name, prefix: apiKeys.prefix, createdAt: apiKeys.createdAt });
  return { ...k, secret };
}

export async function verifyApiKey(secret: string | undefined) {
  if (!secret || !secret.startsWith("tdl_")) return null;
  const db = getDb();
  const [k] = await db
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.keyHash, sha256(secret)), isNull(apiKeys.revokedAt)));
  if (!k) return null;
  // Avoid a write on every event: only bump last-used once a minute.
  if (!k.lastUsedAt || Date.now() - k.lastUsedAt.getTime() > 60_000) {
    await db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, k.id));
  }
  return k;
}

/** Accepts `Authorization: Bearer <key>` or Segment-style `Basic base64(<key>:)`. */
export function apiKeyFromHeader(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const [scheme, value] = header.split(" ");
  if (!value) return undefined;
  if (scheme.toLowerCase() === "bearer") return value.trim();
  if (scheme.toLowerCase() === "basic") {
    const decoded = Buffer.from(value, "base64").toString("utf8");
    return decoded.split(":")[0];
  }
  return undefined;
}
