import { router } from "./trpc";
import { authRouter } from "./routers/auth";
import { companiesRouter } from "./routers/companies";
import { dashboardRouter, playbooksRouter, segmentsRouter, tasksRouter } from "./routers/work";
import { apiKeysRouter, integrationsRouter, settingsRouter, usersRouter, webhooksRouter } from "./routers/admin";

export const appRouter = router({
  auth: authRouter,
  companies: companiesRouter,
  tasks: tasksRouter,
  playbooks: playbooksRouter,
  segments: segmentsRouter,
  dashboard: dashboardRouter,
  users: usersRouter,
  apiKeys: apiKeysRouter,
  settings: settingsRouter,
  webhooks: webhooksRouter,
  integrations: integrationsRouter,
});

export type AppRouter = typeof appRouter;
