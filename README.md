# 🌱 Tendril

**An open-source, self-hosted customer success platform for B2B SaaS teams.**

Tendril answers three questions every CSM asks each morning: *Who are my customers? How healthy are they? What should I do next?* It's a lightweight alternative to Planhat, Gainsight and ChurnZero for teams of 1–20 CSMs who have outgrown spreadsheets but don't want an enterprise rollout.

- **Customer 360**: companies, contacts, owners, ARR, plan, renewal date, custom fields and a timeline of notes, emails, meetings and calls.
- **Product usage**: a Segment-compatible API (`identify`, `group`, `track`, `batch`), so you can point an existing Segment or RudderStack destination at Tendril or use the tiny SDK.
- **Health scores**: a transparent weighted score (usage, CSM engagement, NPS, support tickets, payments) shown as green, amber or red, with daily history. Missing data never counts against a customer.
- **Renewals and revenue**: a renewal calendar, MRR and ARR rollups, expansion, contraction and churn tracking, and net and gross revenue retention (NRR, GRR).
- **Playbooks**: "when health drops below 40" or "renewal in 90 days" automatically creates a sequence of tasks for the account owner, with cooldowns and an optional Slack alert.
- **Segments**: a filter builder over any field, including custom fields, saved and shared with the team. CSV import (with a dry-run preview) and export.
- **Integrations**: HubSpot (companies, contacts, owners), Stripe (MRR and payment status, plus real-time webhooks), Slack alerts and signed outbound webhooks.
- **The basics done properly**: email/password and OpenID Connect SSO, admin, CSM and viewer roles, API keys, a full audit log, and a REST API.

<p align="center"><img src="docs/screenshots/dashboard.png" alt="Tendril dashboard" width="900"></p>

## Quick start (Docker)

```bash
git clone https://github.com/adityanataraj/tendril && cd tendril
cp .env.example .env
# Edit .env: set SECRET_KEY (any long random string), ADMIN_EMAIL and ADMIN_PASSWORD
docker compose up -d
```

Open <http://localhost:3000> and sign in with your `ADMIN_EMAIL` and `ADMIN_PASSWORD`.

To explore with realistic demo data (40 fictional customers, 18 months of revenue, 90 days of usage):

```bash
docker compose run --rm api node dist/seed.js
```

Demo users are `admin@tendril.dev`, `maya@tendril.dev` (CSM) and `viewer@tendril.dev`, all with the password from `ADMIN_PASSWORD` (or `tendril-demo` if that's unset). The seed refuses to run on a database that already has customers, unless you add `--reset`.

## Architecture

```
            ┌──────────── browser ────────────┐
            │  Next.js web app (apps/web)     │  :3000
            └───────┬─────────────────────────┘
                    │ /trpc, /v1, /auth are proxied to the API
            ┌───────▼─────────────────────────┐        ┌──────────────┐
  your  ───▶│  Fastify + tRPC API (apps/api)  │◀──────▶│  PostgreSQL  │
  product   │  REST /v1, ingestion, OIDC      │        └──────────────┘
            └───────┬─────────────────────────┘        ┌──────────────┐
                    │ jobs                             │    Redis     │
            ┌───────▼─────────────────────────┐◀──────▶│   (BullMQ)   │
            │  Worker (same image)            │        └──────────────┘
            │  health · playbooks · syncs ·   │
            │  webhooks · Slack               │──▶ HubSpot, Stripe, Slack
            └─────────────────────────────────┘
```

| Path | What |
| --- | --- |
| `apps/web` | Next.js 16 (App Router), React 19, Tailwind 4, tRPC client, Recharts |
| `apps/api` | Fastify 5, tRPC 11, REST and ingestion routes, BullMQ worker, integrations |
| `packages/core` | Pure, unit-tested domain logic: health scoring, retention math, playbook triggers, segment filters, CSV |
| `packages/db` | Drizzle ORM schema and SQL migrations |
| `packages/sdk` | `@tendril/sdk` tracking client (MIT-licensed so you can embed it anywhere) |

The worker runs on a schedule: health is rescored hourly, playbooks are evaluated hourly, and HubSpot and Stripe sync every 6 hours. Changing a customer's NPS, tickets, payment status or seats rescores that customer immediately.

## Sending product usage

Create an API key in **Settings → API & tracking**, then:

```ts
import { Tendril } from "@tendril/sdk";

const tendril = new Tendril({ apiKey: process.env.TENDRIL_KEY!, host: "https://tendril.example.com" });
tendril.group("acct_1001", { name: "Acme", plan: "Growth", seats: 25 });     // company
tendril.identify("user_42", { email: "ana@acme.com", name: "Ana" }, "acct_1001"); // contact
tendril.track("user_42", "report_created", { size: 3 });                       // event
await tendril.flush(); // in scripts and serverless functions
```

Or with plain HTTP (a Segment HTTP destination works too: Tendril accepts `Basic` auth with the key as username):

```bash
curl https://tendril.example.com/v1/track \
  -H "Authorization: Bearer tdl_..." -H "Content-Type: application/json" \
  -d '{"userId":"user_42","event":"report_created","context":{"groupId":"acct_1001"}}'
```

Full details, the REST API and the webhook format are in [docs/api.md](docs/api.md).

## How the health score works

Each component scores 0–100. Weights and band thresholds are configurable in **Settings → Health score**.

| Component | Default weight | How it's scored |
| --- | --- | --- |
| Product usage | 40 | 70% seat adoption (active users in 30 days ÷ seats), 30% trend vs the previous 30 days |
| CSM engagement | 15 | Full score if a note, email, meeting or call was logged within 14 days, falling to 0 by day 60. No data if nothing has ever been logged. |
| NPS | 15 | Promoters (9–10) 100, passives (7–8) 65, detractors 0–40 |
| Support | 15 | 100 minus 15 per open ticket |
| Payments | 15 | OK 100, overdue 40, failed 0 |

If a component has no data (say a customer has never answered an NPS survey), its weight is shared among the others. A brand-new company with no data at all shows as "Not scored" rather than red. Green is 70 or above and amber is 40 or above by default.

## Configuration

All configuration is through environment variables. See [`.env.example`](.env.example).

| Variable | Required | Description |
| --- | --- | --- |
| `SECRET_KEY` | yes | Signs cookies and encrypts integration secrets at rest. Keep it stable. |
| `DATABASE_URL` | yes | PostgreSQL 14+ |
| `REDIS_URL` | yes | Redis 6+ for the job queue |
| `APP_URL` | yes | Public URL of the web app, used for secure cookies, SSO redirects and webhook URLs |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | first boot | Creates the first admin if there are no users |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | no | Enables SSO with Okta, Google, Entra ID, Keycloak or any OpenID Connect provider. Redirect URI: `${APP_URL}/auth/oidc/callback` |
| `OIDC_DEFAULT_ROLE` | no | Role for users created at first SSO login (`csm` by default) |
| `OIDC_ONLY` | no | `true` disables password login |
| `ALLOW_PRIVATE_WEBHOOKS` | no | Allow outbound webhooks to private or internal IP addresses (blocked by default) |

Integration credentials (HubSpot, Stripe, Slack) are entered in **Settings → Integrations** and stored encrypted.

**HubSpot access token:** HubSpot stopped allowing new legacy private apps in October 2026. Create an app with the HubSpot CLI instead (`npm install -g @hubspot/cli`, `hs account auth`, `hs project create`), choosing **App**, **private** distribution and **static** auth. In `app-hsmeta.json`, set `requiredScopes` to `crm.objects.companies.read`, `crm.objects.contacts.read` and `crm.objects.owners.read`, then run `hs project upload`. Install the app from its **Distribution** tab, and copy its static access token into Tendril. Existing legacy private app tokens work too.

## Local development

You need Node 22+ and pnpm 10, plus PostgreSQL and Redis. The quickest way to get the databases (including the `tendril_test` database) is `docker compose -f docker-compose.dev.yml up -d`.

```bash
pnpm install
cp .env.example .env          # point DATABASE_URL and REDIS_URL at your local services
pnpm db:migrate
pnpm db:seed                  # optional demo data
pnpm dev                      # API on :4000, web on :3000
pnpm dev:worker               # in another terminal
```

Tests run against a real Postgres database (`tendril_test` by default; override with `TEST_DATABASE_URL`):

```bash
pnpm test        # core unit tests, API integration tests, SDK tests
pnpm typecheck
```

After changing `packages/db/src/schema.ts`, run `pnpm db:generate` to create a migration.

## Roadmap

v1 is deliberately focused. Next up, roughly in order:

- NPS and CSAT surveys (in-app and email)
- A dashboard builder and saved reports
- Salesforce, Zendesk and Intercom, plus Gmail and Outlook activity sync
- AI account summaries and churn-risk explanations (bring your own LLM key)
- A plugin system for community integrations
- Multi-currency reporting and multiple workspaces per install

Ideas and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Tendril is licensed under the [GNU AGPL v3](LICENSE). You can self-host, modify and use it commercially. If you offer a modified Tendril to others as a network service, you must share your changes under the same license. The tracking SDK in `packages/sdk` is MIT-licensed so it can be embedded in any product.
