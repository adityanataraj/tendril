import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Actor } from "../lib/audit";
import { apiKeyFromHeader, SESSION_COOKIE, userForSession, verifyApiKey } from "../services/auth";
import {
  companyInputSchema,
  createCompany,
  exportCompaniesCsv,
  getCompany,
  listCompanies,
  updateCompany,
} from "../services/companies";
import { activityInputSchema, contactInputSchema, createContact, createTask, listTasks, logActivity, taskInputSchema } from "../services/crm";
import { handleBatch, handleGroup, handleIdentify, handleTrack } from "../services/ingest";
import { segmentFilterSchema } from "@tendril/core";
import { getDb } from "../lib/db";
import { companies } from "@tendril/db";
import { eq } from "drizzle-orm";

declare module "fastify" {
  interface FastifyRequest {
    actor?: Actor;
  }
}

async function requireApiKey(req: FastifyRequest, reply: FastifyReply) {
  const key = await verifyApiKey(apiKeyFromHeader(req.headers.authorization));
  if (!key) {
    return reply.code(401).send({ error: "Missing or invalid API key. Send `Authorization: Bearer tdl_...`." });
  }
  req.actor = { userId: null, label: `api_key:${key.prefix}` };
}

async function requireSessionCsm(req: FastifyRequest, reply: FastifyReply) {
  const user = await userForSession(req.cookies?.[SESSION_COOKIE]);
  if (!user) return reply.code(401).send({ error: "Please sign in" });
  req.actor = { userId: user.id, label: `user:${user.email}` };
}

function ingestReply(reply: FastifyReply, r: { ok: true } | { ok: false; reason: string }) {
  return r.ok ? reply.send({ success: true }) : reply.code(202).send({ success: false, reason: r.reason });
}

export async function restRoutes(app: FastifyInstance) {
  // ---------- Segment-compatible ingestion ----------
  app.register(async (ingest) => {
    ingest.addHook("preHandler", requireApiKey);
    ingest.post("/v1/identify", async (req, reply) => ingestReply(reply, await handleIdentify(req.body)));
    ingest.post("/v1/group", async (req, reply) => ingestReply(reply, await handleGroup(req.body)));
    ingest.post("/v1/track", async (req, reply) => ingestReply(reply, await handleTrack(req.body)));
    ingest.post("/v1/batch", async (req, reply) => {
      const r = await handleBatch(req.body);
      return reply.send({ success: r.rejected.length === 0, ...r });
    });
  });

  // ---------- REST API (API key) ----------
  app.register(async (api) => {
    api.addHook("preHandler", requireApiKey);

    api.get("/v1/companies", async (req) => {
      const q = z
        .object({
          q: z.string().optional(),
          page: z.coerce.number().int().min(1).default(1),
          limit: z.coerce.number().int().min(1).max(500).default(100),
          externalId: z.string().optional(),
        })
        .parse(req.query);
      if (q.externalId) {
        const rows = await getDb().select().from(companies).where(eq(companies.externalId, q.externalId));
        return { data: rows, total: rows.length };
      }
      const r = await listCompanies({ q: q.q, page: q.page, pageSize: q.limit });
      return { data: r.rows, total: r.total, page: r.page };
    });

    api.get<{ Params: { id: string } }>("/v1/companies/:id", async (req, reply) => {
      const id = z.string().uuid().safeParse(req.params.id);
      const c = id.success ? await getCompany(id.data) : null;
      return c ? { data: c } : reply.code(404).send({ error: "Company not found" });
    });

    /** Create, or update when `externalId` matches an existing company. */
    api.post("/v1/companies", async (req, reply) => {
      const input = companyInputSchema.parse(req.body);
      if (input.externalId) {
        const [existing] = await getDb().select().from(companies).where(eq(companies.externalId, input.externalId));
        if (existing) return { data: await updateCompany(existing.id, input, req.actor!, "api") };
      }
      return reply.code(201).send({ data: await createCompany(input, req.actor!, "api") });
    });

    api.patch<{ Params: { id: string } }>("/v1/companies/:id", async (req, reply) => {
      const id = z.string().uuid().parse(req.params.id);
      const c = await updateCompany(id, companyInputSchema.partial().parse(req.body), req.actor!, "api");
      return c ? { data: c } : reply.code(404).send({ error: "Company not found" });
    });

    api.post("/v1/contacts", async (req, reply) =>
      reply.code(201).send({ data: await createContact(contactInputSchema.parse(req.body), req.actor!) }),
    );
    api.post("/v1/activities", async (req, reply) =>
      reply.code(201).send({ data: await logActivity(activityInputSchema.parse(req.body), req.actor!) }),
    );
    api.get("/v1/tasks", async (req) => {
      const q = z
        .object({ companyId: z.string().uuid().optional(), status: z.enum(["open", "done", "all"]).default("open") })
        .parse(req.query);
      return { data: await listTasks(q) };
    });
    api.post("/v1/tasks", async (req, reply) =>
      reply.code(201).send({ data: await createTask(taskInputSchema.parse(req.body), req.actor!) }),
    );
  });

  // ---------- CSV export (signed-in users, downloaded by the browser) ----------
  app.register(async (exp) => {
    exp.addHook("preHandler", requireSessionCsm);
    exp.get("/v1/export/companies.csv", async (req, reply) => {
      const q = z.object({ q: z.string().optional(), filters: z.string().optional() }).parse(req.query);
      const filters = q.filters ? z.array(segmentFilterSchema).parse(JSON.parse(q.filters)) : [];
      const csv = await exportCompaniesCsv({ q: q.q, filters });
      const stamp = new Date().toISOString().slice(0, 10);
      return reply
        .header("content-type", "text/csv; charset=utf-8")
        .header("content-disposition", `attachment; filename="tendril-companies-${stamp}.csv"`)
        .send(csv);
    });
  });
}
