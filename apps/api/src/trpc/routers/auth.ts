import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { env } from "../../env";
import { audit } from "../../lib/audit";
import { createSession, destroySession, loginWithPassword, SESSION_COOKIE, setPassword } from "../../services/auth";
import { verifyPassword } from "../../lib/crypto";
import { getDb } from "../../lib/db";
import { users } from "@tendril/db";
import { eq } from "drizzle-orm";
import { authedProcedure, publicProcedure, router } from "../trpc";

// Simple in-memory brute-force guard per email (per API process).
const failures = new Map<string, { count: number; until: number }>();

export const authRouter = router({
  config: publicProcedure.query(() => ({
    passwordLogin: !(env.oidc?.only ?? false),
    sso: env.oidc ? { loginUrl: "/auth/oidc/login" } : null,
  })),

  me: publicProcedure.query(({ ctx }) => ctx.user),

  login: publicProcedure
    .input(z.object({ email: z.string().email(), password: z.string().min(1).max(500) }))
    .mutation(async ({ ctx, input }) => {
      if (env.oidc?.only) throw new TRPCError({ code: "FORBIDDEN", message: "Password login is disabled; use SSO" });
      const key = input.email.toLowerCase();
      const f = failures.get(key);
      if (f && f.until > Date.now()) {
        throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Too many attempts. Try again in a few minutes." });
      }
      const user = await loginWithPassword(input.email, input.password);
      if (!user) {
        const count = (f?.count ?? 0) + 1;
        failures.set(key, { count, until: count >= 5 ? Date.now() + 5 * 60_000 : 0 });
        throw new TRPCError({ code: "UNAUTHORIZED", message: "Wrong email or password" });
      }
      failures.delete(key);
      const { token, expiresAt } = await createSession(user.id);
      ctx.res.setCookie(SESSION_COOKIE, token, {
        httpOnly: true,
        sameSite: "lax",
        secure: env.secureCookies,
        path: "/",
        expires: expiresAt,
      });
      await audit({ userId: user.id, label: `user:${user.email}` }, "auth.login", "user", user.id);
      return user;
    }),

  logout: publicProcedure.mutation(async ({ ctx }) => {
    await destroySession(ctx.sessionToken);
    ctx.res.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  }),

  changePassword: authedProcedure
    .input(z.object({ current: z.string().max(500), next: z.string().min(10).max(500) }))
    .mutation(async ({ ctx, input }) => {
      const [u] = await getDb().select().from(users).where(eq(users.id, ctx.user.id));
      if (u.passwordHash && !(await verifyPassword(input.current, u.passwordHash))) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Current password is wrong" });
      }
      await setPassword(ctx.user.id, input.next);
      const { token, expiresAt } = await createSession(ctx.user.id);
      ctx.res.setCookie(SESSION_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: env.secureCookies, path: "/", expires: expiresAt });
      await audit(ctx.actor, "auth.password_changed", "user", ctx.user.id);
      return { ok: true };
    }),
});
