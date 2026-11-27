import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { eq } from "drizzle-orm";
import type { WebhookEvent } from "@tendril/core";
import { webhooks } from "@tendril/db";
import { env } from "../env";
import { hmacSha256 } from "../lib/crypto";
import { getDb } from "../lib/db";
import { enqueue } from "../lib/queue";

/** Fan an event out to every enabled webhook subscribed to it. */
export async function emitWebhook(event: WebhookEvent, data: unknown) {
  const hooks = await getDb().select().from(webhooks).where(eq(webhooks.enabled, true));
  const body = JSON.stringify({ event, createdAt: new Date().toISOString(), data });
  for (const h of hooks) {
    if (h.events.length > 0 && !h.events.includes(event)) continue;
    await enqueue(
      "webhook.deliver",
      { webhookId: h.id, event, body },
      { attempts: 6, backoff: { type: "exponential", delay: 10_000 } },
    );
  }
}

function isPrivateAddress(ip: string): boolean {
  if (ip.includes(":")) {
    const v = ip.toLowerCase();
    if (v.startsWith("::ffff:")) return isPrivateAddress(v.slice(7));
    return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80");
  }
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

/** Reject non-http(s) URLs and, unless allowed, URLs that resolve to private networks (SSRF guard). */
export async function assertSafeWebhookUrl(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Not a valid URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Webhook URLs must use http or https");
  if (env.allowPrivateWebhooks) return;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
  if (addresses.some(isPrivateAddress)) {
    throw new Error("Webhook URL points to a private network address (set ALLOW_PRIVATE_WEBHOOKS=true to allow)");
  }
}

export function signWebhook(secret: string, timestamp: number, body: string) {
  return `t=${timestamp},v1=${hmacSha256(secret, `${timestamp}.${body}`)}`;
}

export async function deliverWebhook(
  webhookId: string,
  event: string,
  body: string,
  fetchImpl: typeof fetch = fetch,
) {
  const db = getDb();
  const [hook] = await db.select().from(webhooks).where(eq(webhooks.id, webhookId));
  if (!hook || !hook.enabled) return { skipped: true };
  await assertSafeWebhookUrl(hook.url);
  const ts = Math.floor(Date.now() / 1000);
  let status = 0;
  try {
    const res = await fetchImpl(hook.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "Tendril-Webhooks/1.0",
        "x-tendril-event": event,
        "x-tendril-signature": signWebhook(hook.secret, ts, body),
      },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    status = res.status;
  } finally {
    await db
      .update(webhooks)
      .set({ lastStatus: status, lastDeliveredAt: new Date() })
      .where(eq(webhooks.id, webhookId));
  }
  if (status < 200 || status >= 300) throw new Error(`Webhook responded ${status}`);
  return { status };
}
