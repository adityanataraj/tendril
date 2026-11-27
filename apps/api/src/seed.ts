/**
 * Demo dataset: a fictional B2B SaaS with ~40 customers, 18 months of revenue
 * history, 90 days of product usage, CSM activity, playbooks and segments.
 *
 *   pnpm db:seed            # refuses if companies already exist
 *   pnpm db:seed -- --reset # wipes customer data first
 */
import { sql } from "drizzle-orm";
import { addDays, toISODate } from "@tendril/core";
import {
  activities,
  companies,
  contacts,
  customFieldDefs,
  events,
  playbooks,
  revenueChanges,
  segments,
  users,
} from "@tendril/db";
import { runMigrations } from "@tendril/db/migrate";
import { env } from "./env";
import { closeDb, getDb } from "./lib/db";
import { closeQueue } from "./lib/queue";
import { hashPassword } from "./lib/crypto";
import { recalculateHealth } from "./services/health";
import { evaluatePlaybooks } from "./services/playbooks";

// Deterministic PRNG so every seed looks the same
let s = 42;
const rand = () => ((s = (s * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32);
const pick = <T>(arr: readonly T[]) => arr[Math.floor(rand() * arr.length)];
const between = (lo: number, hi: number) => Math.floor(lo + rand() * (hi - lo + 1));

const NAMES = [
  "Northwind Logistics", "Bluefin Analytics", "Cobalt Health", "Driftwood Media", "Evergreen Foods",
  "Fathom Labs", "Granite Insurance", "Harbor Freight Co", "Ironclad Security", "Juniper Retail",
  "Kestrel Robotics", "Lumen Energy", "Meridian Bank", "Nimbus Cloud", "Orchard Education",
  "Pinnacle Legal", "Quartz Manufacturing", "Redwood Realty", "Sable Travel", "Tidal Marine",
  "Umber Architects", "Vantage Telecom", "Willow Pharma", "Xenon Gaming", "Yarrow Agritech",
  "Zephyr Airlines", "Alder Consulting", "Basalt Mining", "Cinder Studios", "Dune Outdoor",
  "Ember Hospitality", "Flint Automotive", "Glacier Water", "Helix Biotech", "Indigo Fashion",
  "Jasper Fintech", "Kelp Seafood", "Larch Publishing", "Mosaic HR", "Nova Space",
] as const;
const INDUSTRIES = ["SaaS", "Finance", "Healthcare", "Retail", "Manufacturing", "Media", "Logistics"];
const REGIONS = ["NA", "EMEA", "APAC", "LATAM"];
const PLANS = [
  { name: "Starter", mrr: [300, 900], seats: [5, 15] },
  { name: "Growth", mrr: [1200, 4000], seats: [15, 60] },
  { name: "Enterprise", mrr: [6000, 18000], seats: [60, 300] },
] as const;
const FIRST = ["Ana", "Ben", "Chloe", "Dev", "Elif", "Femi", "Gus", "Hana", "Ivan", "Jo", "Kai", "Lena", "Max", "Nia", "Omar", "Priya", "Quinn", "Rosa", "Sam", "Tara"];
const LAST = ["Patel", "Okafor", "Nguyen", "Schmidt", "Garcia", "Kowalski", "Tanaka", "Silva", "Cohen", "Murphy"];
const TITLES = ["VP Operations", "Head of Data", "Product Manager", "Engineering Lead", "Analyst", "COO", "Director of IT", "Team Lead"];
const FEATURES = ["dashboard_viewed", "report_created", "export_csv", "alert_configured", "integration_connected", "comment_added", "invite_sent", "search_performed"];

type Profile = "thriving" | "steady" | "declining" | "new" | "churned";

async function main() {
  const reset = process.argv.includes("--reset");
  await runMigrations(env.databaseUrl);
  const db = getDb();
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(companies);
  if (n > 0 && !reset) {
    console.log(`Database already has ${n} companies. Re-run with --reset to wipe and reseed.`);
    return;
  }
  if (reset) {
    await db.execute(sql`truncate companies, playbooks, segments, custom_field_defs, audit_log, health_snapshots restart identity cascade`);
  }

  const now = new Date();
  // ---------- Users ----------
  const demoPassword = await hashPassword(env.adminPassword ?? "tendril-demo");
  const team = [
    { email: env.adminEmail ?? "admin@tendril.dev", name: "Alex Admin", role: "admin" as const },
    { email: "maya@tendril.dev", name: "Maya Chen", role: "csm" as const },
    { email: "luis@tendril.dev", name: "Luis Romero", role: "csm" as const },
    { email: "sara@tendril.dev", name: "Sara Lindqvist", role: "csm" as const },
    { email: "viewer@tendril.dev", name: "Victor Viewer", role: "viewer" as const },
  ];
  for (const u of team) {
    await db
      .insert(users)
      .values({ ...u, passwordHash: demoPassword })
      .onConflictDoNothing({ target: users.email });
  }
  const allUsers = await db.select().from(users);
  const csms = allUsers.filter((u) => u.role === "csm");

  await db.insert(customFieldDefs).values([
    { key: "industry", label: "Industry", type: "select", options: INDUSTRIES },
    { key: "region", label: "Region", type: "select", options: REGIONS },
  ]);

  // ---------- Companies ----------
  const profiles: Profile[] = [];
  for (let i = 0; i < NAMES.length; i++) {
    profiles.push(i < 14 ? "thriving" : i < 26 ? "steady" : i < 33 ? "declining" : i < 37 ? "new" : "churned");
  }
  let created = 0;
  const eventRows: (typeof events.$inferInsert)[] = [];
  for (let i = 0; i < NAMES.length; i++) {
    const name = NAMES[i];
    const profile = profiles[i];
    const plan = profile === "new" ? pick(PLANS.slice(0, 2)) : pick(PLANS);
    const startMrr = between(plan.mrr[0], plan.mrr[1]) * 100;
    const monthsAgo = profile === "new" ? between(0, 1) : between(8, 30);
    const start = addDays(now, -monthsAgo * 30 - between(0, 20));
    const renewal = new Date(start);
    while (renewal < now) renewal.setUTCFullYear(renewal.getUTCFullYear() + 1);
    const seats = between(plan.seats[0], plan.seats[1]);
    const domain = `${name.split(" ")[0].toLowerCase()}.example.com`;

    // Revenue history
    const changes: (typeof revenueChanges.$inferInsert)[] = [];
    let mrr = startMrr;
    changes.push({ type: "new", mrrBeforeCents: 0, mrrAfterCents: mrr, occurredAt: start, source: "seed", companyId: "" });
    if (profile === "thriving" && monthsAgo > 4) {
      const after = Math.round(mrr * (1.2 + rand() * 0.5));
      changes.push({ type: "expansion", mrrBeforeCents: mrr, mrrAfterCents: after, occurredAt: addDays(now, -between(20, monthsAgo * 25)), source: "seed", companyId: "" });
      mrr = after;
    }
    if (profile === "declining" && rand() < 0.6) {
      const after = Math.round(mrr * 0.7);
      changes.push({ type: "contraction", mrrBeforeCents: mrr, mrrAfterCents: after, occurredAt: addDays(now, -between(10, 120)), source: "seed", companyId: "" });
      mrr = after;
    }
    let status: "active" | "trial" | "churned" = profile === "new" && i % 2 ? "trial" : "active";
    if (profile === "churned") {
      changes.push({ type: "churn", mrrBeforeCents: mrr, mrrAfterCents: 0, occurredAt: addDays(now, -between(15, 200)), source: "seed", companyId: "" });
      mrr = 0;
      status = "churned";
    }
    if (status === "trial") {
      changes.length = 0;
      mrr = 0;
    }
    changes.sort((a, b) => (a.occurredAt as Date).getTime() - (b.occurredAt as Date).getTime());

    const [c] = await db
      .insert(companies)
      .values({
        name,
        domain,
        externalId: `acct_${1000 + i}`,
        ownerId: csms[i % csms.length].id,
        status,
        plan: plan.name,
        seats,
        mrrCents: mrr,
        startDate: toISODate(start),
        renewalDate: status === "churned" ? null : toISODate(renewal),
        nps:
          profile === "thriving" ? between(8, 10) : profile === "declining" ? between(2, 6) : rand() < 0.7 ? between(6, 9) : null,
        openTickets: profile === "declining" ? between(2, 6) : between(0, 2),
        paymentStatus: profile === "declining" && rand() < 0.4 ? "overdue" : status === "trial" ? "unknown" : "ok",
        custom: { industry: pick(INDUSTRIES), region: pick(REGIONS) },
      })
      .returning();
    if (changes.length) await db.insert(revenueChanges).values(changes.map((ch) => ({ ...ch, companyId: c.id })));
    created++;

    // Contacts
    const nContacts = Math.min(seats, between(3, 9));
    const people = await db
      .insert(contacts)
      .values(
        Array.from({ length: nContacts }, (_, k) => {
          const first = pick(FIRST);
          const last = pick(LAST);
          return {
            companyId: c.id,
            name: `${first} ${last}`,
            email: `${first}.${last}${k}@${domain}`.toLowerCase(),
            title: k === 0 ? "VP Operations" : pick(TITLES),
            role: k === 0 ? "champion" : k === 1 ? "decision_maker" : "user",
            externalId: `user_${1000 + i}_${k}`,
          };
        }),
      )
      .returning();
    // Demo only creates a handful of contacts, so keep seats in proportion for realistic adoption.
    await db
      .update(companies)
      .set({ seats: nContacts + between(0, 2) })
      .where(sql`${companies.id} = ${c.id}`);

    // Product usage over 90 days
    if (profile !== "churned") {
      for (let d = 90; d >= 0; d--) {
        const day = addDays(now, -d);
        if (start > day) continue;
        const dow = day.getUTCDay();
        const weekday = dow !== 0 && dow !== 6 ? 1 : 0.25;
        let intensity = profile === "thriving" ? 1.0 : profile === "steady" ? 0.6 : profile === "new" ? 0.8 : 0.9;
        if (profile === "declining") intensity *= Math.max(0.1, d / 90); // fading usage
        if (profile === "thriving") intensity *= 1 + (90 - d) / 180; // growing usage
        const activePeople = people.filter(() => rand() < intensity * weekday * 0.8);
        for (const p of activePeople) {
          const count = between(1, 6);
          for (let e = 0; e < count; e++) {
            eventRows.push({
              companyId: c.id,
              contactId: p.id,
              name: pick(FEATURES),
              properties: {},
              occurredAt: new Date(day.getTime() + between(8, 18) * 3_600_000 + between(0, 3599) * 1000),
            });
          }
        }
      }
    }

    // CSM activity
    const lastTouch = profile === "declining" ? between(35, 80) : profile === "new" ? between(0, 5) : between(1, 25);
    const touches = between(2, 6);
    const owner = csms[i % csms.length];
    const acts: (typeof activities.$inferInsert)[] = [];
    for (let k = 0; k < touches; k++) {
      const type = pick(["meeting", "call", "email", "note"] as const);
      const titles = {
        meeting: ["QBR", "Onboarding session", "Roadmap review", "Kickoff"],
        call: ["Check-in call", "Renewal discussion", "Escalation call"],
        email: ["Shared best practices", "Sent usage report", "Follow-up on tickets"],
        note: ["Champion is changing roles", "Interested in Enterprise plan", "Budget review in Q3"],
      }[type];
      acts.push({
        companyId: c.id,
        userId: owner.id,
        contactId: people[0]?.id,
        type,
        title: pick(titles),
        body: type === "note" ? "Logged from the demo seed." : null,
        occurredAt: addDays(now, -(lastTouch + k * between(10, 30))),
      });
    }
    await db.insert(activities).values(acts);
    await db
      .update(companies)
      .set({ lastActivityAt: addDays(now, -lastTouch) })
      .where(sql`${companies.id} = ${c.id}`);
  }

  for (let k = 0; k < eventRows.length; k += 5000) {
    await db.insert(events).values(eventRows.slice(k, k + 5000));
  }

  // ---------- Playbooks & segments ----------
  await db.insert(playbooks).values([
    {
      name: "Rescue at-risk accounts",
      description: "Health has fallen into the red. Get on a call and build a recovery plan.",
      trigger: { type: "health_below", threshold: 40 },
      steps: [
        { title: "Review usage and tickets for {{company}}", dueInDays: 1, assignee: "owner" },
        { title: "Book a call with the {{company}} champion", dueInDays: 3, assignee: "owner" },
        { title: "Write a recovery plan for {{company}}", dueInDays: 7, assignee: "owner" },
      ],
      cooldownDays: 30,
      notifySlack: true,
    },
    {
      name: "Renewal prep (90 days)",
      description: "Start the renewal conversation a quarter out.",
      trigger: { type: "renewal_within", days: 90 },
      steps: [
        { title: "Prepare value review for {{company}}", dueInDays: 7, assignee: "owner" },
        { title: "Send renewal proposal to {{company}}", dueInDays: 30, assignee: "owner" },
      ],
      cooldownDays: 300,
    },
    {
      name: "Onboarding kickoff",
      description: "New customers get a kickoff and a 30-day check-in.",
      trigger: { type: "new_customer", withinDays: 14 },
      steps: [
        { title: "Run kickoff with {{company}}", dueInDays: 2, assignee: "owner" },
        { title: "30-day check-in with {{company}}", dueInDays: 30, assignee: "owner" },
      ],
      cooldownDays: 365,
    },
    {
      name: "Usage drop alert",
      trigger: { type: "usage_drop", percent: 40 },
      steps: [{ title: "Find out why usage dropped at {{company}}", dueInDays: 2, assignee: "owner" }],
      cooldownDays: 21,
    },
  ]);
  const admin = allUsers.find((u) => u.role === "admin")!;
  await db.insert(segments).values([
    { name: "At risk", filters: [{ field: "healthBand", op: "eq", value: "red" }], createdBy: admin.id },
    { name: "Renewing in 90 days", filters: [{ field: "renewalDate", op: "within_next_days", value: 90 }], createdBy: admin.id },
    { name: "Enterprise", filters: [{ field: "plan", op: "eq", value: "Enterprise" }], createdBy: admin.id },
    { name: "No touch in 30 days", filters: [{ field: "lastActivityAt", op: "older_than_days", value: 30 }], createdBy: admin.id },
  ]);

  // ---------- Health history: replay the last 60 days so charts have shape ----------
  for (let d = 60; d >= 0; d -= 3) await recalculateHealth({ now: addDays(now, -d) });
  await recalculateHealth({ now });
  const pb = await evaluatePlaybooks({ now });

  console.log(
    `Seeded ${created} companies, ${eventRows.length} events, ${allUsers.length} users; ${pb.started} playbook runs started.`,
  );
  console.log(`Sign in as ${team[0].email} (or maya@tendril.dev) with password: ${env.adminPassword ?? "tendril-demo"}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeQueue();
    await closeDb();
  });
