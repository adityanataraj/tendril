#!/usr/bin/env node
/**
 * Sends ~60 days of realistic product usage and CSM activity for the companies in
 * sample-customers.csv, through Tendril's public APIs (the same ones your product
 * and tools would use).
 *
 *   TENDRIL_HOST=http://localhost:3000 TENDRIL_API_KEY=tdl_... node examples/simulate-usage.mjs
 *
 * Without Node on your machine, run it inside the API container:
 *
 *   docker compose run --rm -v "$PWD/examples:/examples" \
 *     -e TENDRIL_HOST=http://api:4000 -e TENDRIL_API_KEY=tdl_... \
 *     api node /examples/simulate-usage.mjs
 *
 * Import sample-customers.csv first. Safe to re-run: events carry stable ids, so
 * repeats are ignored (activities are only logged for companies that have none).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HOST = (process.env.TENDRIL_HOST ?? "http://localhost:3000").replace(/\/$/, "");
const KEY = process.env.TENDRIL_API_KEY;
const CSV = process.env.CSV_PATH ?? join(dirname(fileURLToPath(import.meta.url)), "sample-customers.csv");
const DAYS = 60;

if (!KEY) {
  console.error("Set TENDRIL_API_KEY (create one in Settings → API & tracking).");
  process.exit(1);
}

// Deterministic randomness so every run produces the same history
let seed = 1234;
const rand = () => ((seed = (seed * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32);
const pick = (a) => a[Math.floor(rand() * a.length)];

const FIRST = ["Ana", "Ben", "Chloe", "Dev", "Elif", "Femi", "Gus", "Hana", "Ivan", "Jo", "Kai", "Lena", "Max", "Nia", "Omar", "Priya", "Rosa", "Sam"];
const LAST = ["Patel", "Okafor", "Nguyen", "Schmidt", "Garcia", "Kowalski", "Tanaka", "Silva", "Cohen", "Murphy"];
const TITLES = ["Head of Operations", "Analyst", "Team Lead", "Product Manager", "Director of IT", "Engineer"];
const FEATURES = ["dashboard_viewed", "report_created", "export_csv", "alert_configured", "comment_added", "invite_sent", "search_performed", "integration_connected"];

async function api(path, init = {}) {
  const res = await fetch(`${HOST}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json", ...(init.headers ?? {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path} → ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

function readCompanies() {
  const [header, ...lines] = readFileSync(CSV, "utf8").trim().split(/\r?\n/);
  const cols = header.split(",");
  return lines.map((l) => Object.fromEntries(l.split(",").map((v, i) => [cols[i], v])));
}

/** How usage evolves: healthy accounts grow, unhappy ones fade. */
function profileFor(c) {
  const nps = c.nps === "" ? null : Number(c.nps);
  const tickets = Number(c.open_tickets || 0);
  if (c.status === "trial") return "new";
  if ((nps !== null && nps <= 4) || tickets >= 4) return "declining";
  if (nps !== null && nps >= 8) return "growing";
  return "steady";
}

const day = (n) => new Date(Date.now() - n * 86_400_000);

async function main() {
  const companies = readCompanies();
  console.log(`Sending usage for ${companies.length} companies to ${HOST}`);
  const messages = [];
  const touches = [];

  for (const c of companies) {
    const profile = profileFor(c);
    const userCount = Math.max(2, Math.min(Number(c.seats) || 5, 4 + Math.floor(rand() * 7)));
    const users = Array.from({ length: userCount }, (_, k) => {
      const first = pick(FIRST);
      const last = pick(LAST);
      return {
        id: `${c.external_id}_u${k + 1}`,
        name: `${first} ${last}`,
        email: `${first}.${last}${k}@${c.domain}`.toLowerCase(),
        title: k === 0 ? "Head of Operations" : pick(TITLES),
      };
    });
    const started = c.start_date ? new Date(`${c.start_date}T00:00:00Z`) : day(DAYS);

    messages.push({ type: "group", groupId: c.external_id, traits: { name: c.name, domain: c.domain, plan: c.plan, seats: Number(c.seats) }, messageId: `sim-g-${c.external_id}` });
    for (const u of users) {
      messages.push({ type: "identify", userId: u.id, traits: { name: u.name, email: u.email, title: u.title }, context: { groupId: c.external_id }, messageId: `sim-i-${u.id}` });
    }

    for (let d = DAYS; d >= 1; d--) {
      const when = day(d);
      if (when < started) continue;
      const weekday = [0, 6].includes(when.getUTCDay()) ? 0.2 : 1;
      let intensity = { growing: 0.55 + (DAYS - d) / (DAYS * 2.2), steady: 0.5, declining: 0.15 + (0.75 * d) / DAYS, new: 0.7 }[profile];
      users.forEach((u, k) => {
        // Some seats are rarely used, like real life
        const userIntensity = intensity * (k < users.length * 0.6 ? 1 : 0.35) * weekday;
        if (rand() > userIntensity) return;
        const n = 1 + Math.floor(rand() * 5);
        for (let e = 0; e < n; e++) {
          const ts = new Date(when.getTime() + (8 + Math.floor(rand() * 10)) * 3_600_000 + Math.floor(rand() * 3_600_000));
          messages.push({
            type: "track",
            userId: u.id,
            event: pick(FEATURES),
            properties: {},
            context: { groupId: c.external_id },
            timestamp: ts.toISOString(),
            messageId: `sim-t-${u.id}-${d}-${e}`,
          });
        }
      });
    }

    const lastTouch = { growing: 3 + Math.floor(rand() * 12), steady: 10 + Math.floor(rand() * 20), declining: 35 + Math.floor(rand() * 40), new: 1 }[profile];
    const kinds = [["meeting", "Quarterly business review"], ["call", "Check-in call"], ["email", "Shared usage report"], ["meeting", "Onboarding session"]];
    for (let k = 0; k < (profile === "new" ? 1 : 3); k++) {
      const [type, title] = profile === "new" ? kinds[3] : kinds[k % 3];
      touches.push({ externalId: c.external_id, type, title, occurredAt: day(lastTouch + k * 21).toISOString() });
    }
  }

  // Send in batches of 500
  let accepted = 0;
  const rejected = [];
  for (let i = 0; i < messages.length; i += 500) {
    const r = await api("/v1/batch", { method: "POST", body: JSON.stringify({ batch: messages.slice(i, i + 500) }) });
    accepted += r.accepted;
    rejected.push(...r.rejected);
    process.stdout.write(`\r  events sent: ${Math.min(i + 500, messages.length)}/${messages.length}`);
  }
  console.log(`\n  accepted ${accepted}, rejected ${rejected.length}${rejected[0] ? ` (e.g. ${rejected[0].reason})` : ""}`);

  // Log CSM activity through the REST API (only for companies with no activity yet)
  let logged = 0;
  const ids = new Map();
  for (const t of touches) {
    if (!ids.has(t.externalId)) {
      const { data } = await api(`/v1/companies?externalId=${encodeURIComponent(t.externalId)}`);
      ids.set(t.externalId, data[0] && !data[0].lastActivityAt ? data[0].id : null);
    }
    const companyId = ids.get(t.externalId);
    if (!companyId) continue;
    await api("/v1/activities", { method: "POST", body: JSON.stringify({ companyId, type: t.type, title: t.title, occurredAt: t.occurredAt }) });
    logged++;
  }
  console.log(`  logged ${logged} CSM activities`);
  console.log("\nDone. Health scores update within the hour, or right away via Settings → Health score → Save and rescore.");
}

main().catch((err) => {
  console.error(`\n${err.message}`);
  if (/ECONNREFUSED|fetch failed/.test(err.message)) console.error(`Is Tendril running at ${HOST}?`);
  process.exit(1);
});
