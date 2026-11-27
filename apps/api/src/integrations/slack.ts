import { getIntegration, getIntegrationSecret } from "../lib/settings";

/** Post a message to the configured Slack incoming webhook. No-op if Slack isn't set up. */
export async function notifySlack(text: string, fetchImpl: typeof fetch = fetch) {
  const rec = await getIntegration("slack");
  if (!rec?.enabled) return { skipped: true };
  const url = await getIntegrationSecret("slack", "webhookUrl");
  if (!url) return { skipped: true };
  if (!url.startsWith("https://hooks.slack.com/")) throw new Error("Slack webhook URL must start with https://hooks.slack.com/");
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Slack responded ${res.status}`);
  return { ok: true };
}
