import type { JobHandlers } from "./lib/queue";
import { recalculateHealth } from "./services/health";
import { evaluatePlaybooks } from "./services/playbooks";
import { deliverWebhook } from "./services/webhooks";
import { notifySlack } from "./integrations/slack";
import { syncHubSpot } from "./integrations/hubspot";
import { syncStripe } from "./integrations/stripe";
import { getIntegration } from "./lib/settings";

export const jobHandlers: JobHandlers = {
  "health.recalculate": (d) => recalculateHealth({ companyId: d.companyId }),
  "playbooks.evaluate": (d) => evaluatePlaybooks({ playbookId: d.playbookId }),
  "integrations.sync": async (d) => {
    const rec = await getIntegration(d.provider);
    if (!rec?.enabled) return { skipped: true };
    return d.provider === "hubspot" ? syncHubSpot() : syncStripe({ customerId: d.stripeCustomerId });
  },
  "webhook.deliver": (d) => deliverWebhook(d.webhookId, d.event, d.body),
  "slack.notify": (d) => notifySlack(d.text),
};
