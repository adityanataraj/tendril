import { eq, sql } from "drizzle-orm";
import { companies } from "@tendril/db";
import type { Actor } from "../lib/audit";
import { hmacSha256, safeEqual } from "../lib/crypto";
import { getDb } from "../lib/db";
import { getIntegrationSecret, saveIntegration } from "../lib/settings";
import { updateCompany } from "../services/companies";

const BASE = "https://api.stripe.com/v1";
const ACTOR: Actor = { userId: null, label: "integration:stripe" };

interface StripePrice {
  unit_amount: number | null;
  currency: string;
  recurring: { interval: "day" | "week" | "month" | "year"; interval_count: number } | null;
}
interface StripeSubscription {
  id: string;
  status: string;
  customer: string | { id: string; email?: string | null; metadata?: Record<string, string> };
  items: { data: { quantity?: number; price: StripePrice }[] };
}

/** Normalise a subscription item to monthly minor units. */
export function itemMrrCents(price: StripePrice, quantity = 1): number {
  if (!price.recurring || price.unit_amount === null) return 0;
  const amount = price.unit_amount * quantity;
  const n = price.recurring.interval_count || 1;
  switch (price.recurring.interval) {
    case "day":
      return Math.round((amount * 365) / 12 / n);
    case "week":
      return Math.round((amount * 52) / 12 / n);
    case "month":
      return Math.round(amount / n);
    case "year":
      return Math.round(amount / 12 / n);
  }
}

const COUNTS_TOWARDS_MRR = new Set(["active", "past_due", "trialing", "unpaid"]);

export interface CustomerRollup {
  customerId: string;
  email: string | null;
  metadata: Record<string, string>;
  mrrCents: number;
  currency: string | null;
  paymentStatus: "ok" | "overdue" | "failed";
}

export function rollupSubscriptions(subs: StripeSubscription[]): Map<string, CustomerRollup> {
  const out = new Map<string, CustomerRollup>();
  for (const s of subs) {
    const cust = typeof s.customer === "string" ? { id: s.customer } : s.customer;
    const r = out.get(cust.id) ?? {
      customerId: cust.id,
      email: ("email" in cust ? cust.email : null) ?? null,
      metadata: ("metadata" in cust ? cust.metadata : {}) ?? {},
      mrrCents: 0,
      currency: null,
      paymentStatus: "ok" as const,
    };
    if (COUNTS_TOWARDS_MRR.has(s.status) && s.status !== "trialing") {
      for (const item of s.items.data) {
        r.mrrCents += itemMrrCents(item.price, item.quantity ?? 1);
        r.currency ??= item.price.currency.toUpperCase();
      }
    }
    if (s.status === "unpaid") r.paymentStatus = "failed";
    else if (s.status === "past_due" && r.paymentStatus !== "failed") r.paymentStatus = "overdue";
    out.set(cust.id, r);
  }
  return out;
}

async function stripeGet<T>(path: string, key: string, fetchImpl: typeof fetch): Promise<T> {
  const res = await fetchImpl(`${BASE}${path}`, {
    headers: { authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status === 401) throw new Error("Stripe rejected the secret key (401)");
  if (!res.ok) throw new Error(`Stripe ${path} responded ${res.status}`);
  return (await res.json()) as T;
}

async function fetchSubscriptions(key: string, fetchImpl: typeof fetch, customerId?: string) {
  const all: StripeSubscription[] = [];
  let startingAfter: string | undefined;
  for (let page = 0; page < 500; page++) {
    const qs = new URLSearchParams({ status: "all", limit: "100", "expand[]": "data.customer" });
    if (customerId) qs.set("customer", customerId);
    if (startingAfter) qs.set("starting_after", startingAfter);
    const body = await stripeGet<{ data: StripeSubscription[]; has_more: boolean }>(`/subscriptions?${qs}`, key, fetchImpl);
    all.push(...body.data);
    if (!body.has_more || body.data.length === 0) break;
    startingAfter = body.data[body.data.length - 1].id;
  }
  return all;
}

/** Find the company for a Stripe customer: linked id, then metadata.tendril_account_id, then email domain. */
async function matchCompany(r: CustomerRollup) {
  const db = getDb();
  let [c] = await db.select().from(companies).where(eq(companies.stripeCustomerId, r.customerId));
  if (c) return c;
  const ext = r.metadata.tendril_account_id ?? r.metadata.account_id;
  if (ext) [c] = await db.select().from(companies).where(eq(companies.externalId, ext));
  if (!c && r.email?.includes("@")) {
    const domain = r.email.split("@")[1].toLowerCase();
    [c] = await db
      .select()
      .from(companies)
      .where(sql`${companies.domain} = ${domain} and ${companies.stripeCustomerId} is null`);
  }
  if (c) await db.update(companies).set({ stripeCustomerId: r.customerId }).where(eq(companies.id, c.id));
  return c ?? null;
}

/**
 * Pull subscriptions and set each matched company's MRR and payment status.
 * Pass a customer id to sync just that customer (used by the webhook).
 */
export async function syncStripe(opts: { customerId?: string; fetchImpl?: typeof fetch } = {}) {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const key = await getIntegrationSecret("stripe", "secretKey");
  if (!key) throw new Error("Stripe is not connected");
  const result = { customers: 0, matched: 0, unmatched: [] as string[] };
  try {
    const subs = await fetchSubscriptions(key, fetchImpl, opts.customerId);
    const rollups = rollupSubscriptions(subs);
    for (const r of rollups.values()) {
      result.customers++;
      const company = await matchCompany(r);
      if (!company) {
        result.unmatched.push(r.email ?? r.customerId);
        continue;
      }
      result.matched++;
      await updateCompany(
        company.id,
        {
          mrrCents: r.mrrCents,
          paymentStatus: r.paymentStatus,
          ...(r.currency ? { currency: r.currency } : {}),
        },
        ACTOR,
        "stripe",
      );
    }
    if (!opts.customerId) {
      const summary = `${result.matched} of ${result.customers} customers matched` +
        (result.unmatched.length ? ` (${result.unmatched.length} unmatched)` : "");
      await saveIntegration("stripe", { lastSyncAt: new Date().toISOString(), lastError: null, lastResult: summary });
    }
    return result;
  } catch (err) {
    await saveIntegration("stripe", { lastSyncAt: new Date().toISOString(), lastError: (err as Error).message });
    throw err;
  }
}

/** Verify a `Stripe-Signature` header against the raw body (v1 scheme, 5 minute tolerance). */
export function verifyStripeSignature(rawBody: string, header: string | undefined, secret: string, now = Date.now()) {
  if (!header) return false;
  const parts = Object.fromEntries(
    header.split(",").map((kv) => {
      const i = kv.indexOf("=");
      return [kv.slice(0, i), kv.slice(i + 1)];
    }),
  );
  const t = Number(parts.t);
  if (!t || Math.abs(now / 1000 - t) > 300) return false;
  const expected = hmacSha256(secret, `${t}.${rawBody}`);
  return header
    .split(",")
    .filter((kv) => kv.startsWith("v1="))
    .some((kv) => safeEqual(kv.slice(3), expected));
}

export const STRIPE_WEBHOOK_EVENTS = [
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.payment_failed",
  "invoice.paid",
];
