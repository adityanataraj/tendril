import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  companyInputSchema,
  createCompany,
  deleteCompany,
  getCompany,
  importCompaniesCsv,
  listCompanies,
  listCompaniesSchema,
  renewals,
  updateCompany,
} from "../../services/companies";
import {
  activityInputSchema,
  contactInputSchema,
  createContact,
  deleteActivity,
  deleteContact,
  listContacts,
  logActivity,
  timeline,
  updateContact,
} from "../../services/crm";
import { healthHistory, recalculateHealth } from "../../services/health";
import { usageSeries } from "../../services/ingest";
import { companyRevenueHistory } from "../../services/revenue";
import { authedProcedure, csmProcedure, router } from "../trpc";

const idInput = z.object({ id: z.string().uuid() });

export const companiesRouter = router({
  list: authedProcedure.input(listCompaniesSchema).query(({ input }) => listCompanies(input)),

  get: authedProcedure.input(idInput).query(async ({ input }) => {
    const c = await getCompany(input.id);
    if (!c) throw new TRPCError({ code: "NOT_FOUND", message: "Company not found" });
    return c;
  }),

  /** Everything the Customer 360 page needs besides the company itself. */
  details: authedProcedure.input(idInput).query(async ({ input }) => {
    const [contacts, health, usage, revenue, activity] = await Promise.all([
      listContacts(input.id),
      healthHistory(input.id),
      usageSeries(input.id),
      companyRevenueHistory(input.id),
      timeline(input.id),
    ]);
    return { contacts, health, usage, revenue, timeline: activity };
  }),

  create: csmProcedure.input(companyInputSchema).mutation(({ ctx, input }) => createCompany(input, ctx.actor)),

  update: csmProcedure
    .input(z.object({ id: z.string().uuid(), patch: companyInputSchema.partial() }))
    .mutation(async ({ ctx, input }) => {
      const c = await updateCompany(input.id, input.patch, ctx.actor);
      if (!c) throw new TRPCError({ code: "NOT_FOUND" });
      return c;
    }),

  delete: csmProcedure.input(idInput).mutation(({ ctx, input }) => deleteCompany(input.id, ctx.actor)),

  recalculateHealth: csmProcedure.input(idInput).mutation(async ({ input }) => {
    await recalculateHealth({ companyId: input.id });
    return getCompany(input.id);
  }),

  import: csmProcedure
    .input(z.object({ csv: z.string().min(1).max(10_000_000), dryRun: z.boolean().default(false) }))
    .mutation(({ ctx, input }) => importCompaniesCsv(input.csv, ctx.actor, input.dryRun)),

  renewals: authedProcedure
    .input(z.object({ days: z.number().int().min(1).max(730).default(120) }))
    .query(({ input }) => renewals(input.days)),

  // Contacts
  addContact: csmProcedure.input(contactInputSchema).mutation(({ ctx, input }) => createContact(input, ctx.actor)),
  updateContact: csmProcedure
    .input(z.object({ id: z.string().uuid(), patch: contactInputSchema.partial() }))
    .mutation(({ ctx, input }) => updateContact(input.id, input.patch, ctx.actor)),
  deleteContact: csmProcedure.input(idInput).mutation(({ ctx, input }) => deleteContact(input.id, ctx.actor)),

  // Timeline
  logActivity: csmProcedure.input(activityInputSchema).mutation(({ ctx, input }) => logActivity(input, ctx.actor)),
  deleteActivity: csmProcedure.input(idInput).mutation(({ ctx, input }) => deleteActivity(input.id, ctx.actor)),
});
