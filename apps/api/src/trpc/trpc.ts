import type {} from "@fastify/cookie"; // brings in req.cookies / reply.setCookie types
import { initTRPC, TRPCError } from "@trpc/server";
import type { CreateFastifyContextOptions } from "@trpc/server/adapters/fastify";
import superjson from "superjson";
import { ZodError } from "zod";
import type { Role } from "@tendril/core";
import type { Actor } from "../lib/audit";
import { SESSION_COOKIE, userForSession, type SafeUser } from "../services/auth";
import { FilterError } from "../services/filters";

export async function createContext({ req, res }: CreateFastifyContextOptions) {
  const token = req.cookies?.[SESSION_COOKIE];
  const user = await userForSession(token);
  return { req, res, user, sessionToken: token };
}
export type Context = Awaited<ReturnType<typeof createContext>>;

const t = initTRPC.context<Context>().create({
  transformer: superjson,
  errorFormatter({ shape, error }) {
    return {
      ...shape,
      data: {
        ...shape.data,
        zodError: error.cause instanceof ZodError ? error.cause.flatten() : null,
      },
    };
  },
});

export const router = t.router;
export const publicProcedure = t.procedure;

const RANK: Record<Role, number> = { viewer: 0, csm: 1, admin: 2 };

function requireRole(min: Role) {
  return t.middleware(async ({ ctx, next }) => {
    if (!ctx.user) throw new TRPCError({ code: "UNAUTHORIZED", message: "Please sign in" });
    if (RANK[ctx.user.role] < RANK[min]) {
      throw new TRPCError({ code: "FORBIDDEN", message: `This needs the ${min} role` });
    }
    const actor: Actor = { userId: ctx.user.id, label: `user:${ctx.user.email}` };
    try {
      return await next({ ctx: { ...ctx, user: ctx.user as SafeUser, actor } });
    } catch (err) {
      if (err instanceof FilterError) throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
      throw err;
    }
  });
}

/** Any signed-in user (viewers can read). */
export const authedProcedure = t.procedure.use(requireRole("viewer"));
/** CSMs and admins: can change customer data. */
export const csmProcedure = t.procedure.use(requireRole("csm"));
/** Admins only: settings, users, integrations, playbooks. */
export const adminProcedure = t.procedure.use(requireRole("admin"));
