import { z } from "zod";

export const HEALTH_COMPONENTS = ["usage", "engagement", "nps", "support", "payment"] as const;
export type HealthComponentKey = (typeof HEALTH_COMPONENTS)[number];
/** Each component is scored 0-100. Missing components had no data. */
export type HealthComponents = Partial<Record<HealthComponentKey, number>>;
export type HealthBand = "green" | "amber" | "red";

export const HEALTH_COMPONENT_LABELS: Record<HealthComponentKey, string> = {
  usage: "Product usage",
  engagement: "CSM engagement",
  nps: "NPS",
  support: "Support tickets",
  payment: "Payments",
};

const weight = z.number().min(0).max(100);

export const healthConfigSchema = z.object({
  weights: z.object({
    usage: weight,
    engagement: weight,
    nps: weight,
    support: weight,
    payment: weight,
  }),
  thresholds: z
    .object({
      green: z.number().min(0).max(100),
      amber: z.number().min(0).max(100),
    })
    .refine((t) => t.green > t.amber, { message: "Green threshold must be above amber" }),
  /** Days of silence after which engagement scores 0. */
  engagementWindowDays: z.number().int().min(7).max(365),
});
export type HealthConfig = z.infer<typeof healthConfigSchema>;

export const DEFAULT_HEALTH_CONFIG: HealthConfig = {
  weights: { usage: 40, engagement: 15, nps: 15, support: 15, payment: 15 },
  thresholds: { green: 70, amber: 40 },
  engagementWindowDays: 60,
};

export interface HealthInputs {
  /** Paid seats, if known. Falls back to number of contacts. */
  seats: number | null;
  contactCount: number;
  /** Distinct contacts with at least one event in the last 30 days. */
  activeUsers30d: number;
  eventsLast30d: number;
  eventsPrev30d: number;
  /** Has this company ever sent product events? If not, usage is unknown, not zero. */
  hasUsageData: boolean;
  /** Days since the last logged CSM touchpoint (note/email/meeting/call). Null = never. */
  daysSinceLastActivity: number | null;
  nps: number | null;
  openTickets: number | null;
  paymentStatus: "ok" | "overdue" | "failed" | "unknown";
}

export interface HealthResult {
  score: number | null;
  band: HealthBand | null;
  components: HealthComponents;
}

const clamp = (n: number, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, n));

export function scoreUsage(i: HealthInputs): number | undefined {
  if (!i.hasUsageData) return undefined;
  const base = i.seats && i.seats > 0 ? i.seats : Math.max(i.contactCount, 1);
  const adoption = clamp((i.activeUsers30d / base) * 100);
  let trend: number;
  if (i.eventsPrev30d === 0) trend = i.eventsLast30d > 0 ? 100 : 0;
  else trend = clamp(50 + 50 * ((i.eventsLast30d - i.eventsPrev30d) / i.eventsPrev30d));
  return Math.round(adoption * 0.7 + trend * 0.3);
}

export function scoreEngagement(i: HealthInputs, windowDays: number): number | undefined {
  // Never contacted = unknown, not zero: a brand-new account shouldn't look at-risk.
  // (The "No CSM activity" playbook trigger still catches untouched accounts.)
  if (i.daysSinceLastActivity === null) return undefined;
  const fresh = 14;
  if (i.daysSinceLastActivity <= fresh) return 100;
  if (i.daysSinceLastActivity >= windowDays) return 0;
  return Math.round(100 * (1 - (i.daysSinceLastActivity - fresh) / (windowDays - fresh)));
}

export function scoreNps(nps: number | null): number | undefined {
  if (nps === null || nps === undefined) return undefined;
  const n = clamp(nps, 0, 10);
  if (n >= 9) return 100; // promoter
  if (n >= 7) return 65; // passive
  return Math.round((n / 6) * 40); // detractor: 0-40
}

export function scoreSupport(openTickets: number | null): number | undefined {
  if (openTickets === null || openTickets === undefined) return undefined;
  return clamp(100 - openTickets * 15);
}

export function scorePayment(status: HealthInputs["paymentStatus"]): number | undefined {
  switch (status) {
    case "ok":
      return 100;
    case "overdue":
      return 40;
    case "failed":
      return 0;
    default:
      return undefined;
  }
}

export function bandFor(score: number, config: HealthConfig): HealthBand {
  if (score >= config.thresholds.green) return "green";
  if (score >= config.thresholds.amber) return "amber";
  return "red";
}

/**
 * Weighted average of the components that have data. Weights of missing
 * components are redistributed, so a company without NPS isn't penalised for it.
 */
export function computeHealth(inputs: HealthInputs, config: HealthConfig = DEFAULT_HEALTH_CONFIG): HealthResult {
  const components: HealthComponents = {};
  const usage = scoreUsage(inputs);
  const engagement = scoreEngagement(inputs, config.engagementWindowDays);
  const nps = scoreNps(inputs.nps);
  const support = scoreSupport(inputs.openTickets);
  const payment = scorePayment(inputs.paymentStatus);
  if (usage !== undefined) components.usage = usage;
  if (engagement !== undefined) components.engagement = engagement;
  if (nps !== undefined) components.nps = nps;
  if (support !== undefined) components.support = support;
  if (payment !== undefined) components.payment = payment;

  let totalWeight = 0;
  let sum = 0;
  for (const key of HEALTH_COMPONENTS) {
    const value = components[key];
    const w = config.weights[key];
    if (value === undefined || w <= 0) continue;
    totalWeight += w;
    sum += value * w;
  }
  if (totalWeight === 0) return { score: null, band: null, components };
  const score = Math.round(sum / totalWeight);
  return { score, band: bandFor(score, config), components };
}
