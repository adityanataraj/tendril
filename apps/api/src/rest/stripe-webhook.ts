import type { FastifyInstance } from "fastify";
import { STRIPE_WEBHOOK_EVENTS, verifyStripeSignature } from "../integrations/stripe";
import { enqueue } from "../lib/queue";
import { getIntegration, getIntegrationSecret } from "../lib/settings";

export async function stripeWebhookRoutes(app: FastifyInstance) {
  // Stripe signs the exact raw body, so parse JSON ourselves in this scope only.
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => done(null, body));

  app.post("/v1/integrations/stripe/webhook", async (req, reply) => {
    const rec = await getIntegration("stripe");
    const secret = await getIntegrationSecret("stripe", "webhookSecret");
    if (!rec?.enabled || !secret) return reply.code(404).send({ error: "Stripe webhooks are not configured" });
    const raw = req.body as string;
    if (!verifyStripeSignature(raw, req.headers["stripe-signature"] as string | undefined, secret)) {
      return reply.code(400).send({ error: "Invalid signature" });
    }
    const event = JSON.parse(raw) as { type: string; data: { object: { customer?: string | { id: string } } } };
    if (STRIPE_WEBHOOK_EVENTS.includes(event.type)) {
      const c = event.data.object.customer;
      const customerId = typeof c === "string" ? c : c?.id;
      if (customerId) {
        await enqueue("integrations.sync", { provider: "stripe", stripeCustomerId: customerId }, { jobId: `stripe-${customerId}-${Date.now()}` });
      }
    }
    return reply.send({ received: true });
  });
}
