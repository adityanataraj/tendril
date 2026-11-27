# Tendril API

All API requests use an API key, created in **Settings → API & tracking**:

```
Authorization: Bearer tdl_xxxxxxxx
```

Segment-style `Authorization: Basic base64(<key>:)` is also accepted, so a Segment or RudderStack "HTTP API" destination can point straight at Tendril.

The base URL is your Tendril web URL (requests are proxied to the API), or the API service directly on port 4000 if you expose it. For high event volume, sending straight to the API skips a hop.

Errors are JSON: `{ "error": "message" }`. Validation errors return `400` with an `issues` array.

---

## Ingestion (Segment spec)

| Endpoint | Purpose |
| --- | --- |
| `POST /v1/group` | Create or update a **company**. `groupId` is your account or workspace id. |
| `POST /v1/identify` | Create or update a **contact**. `userId` is your user id. |
| `POST /v1/track` | Record a product **event** for a user's company. |
| `POST /v1/batch` | Up to 500 of the above in one request: `{ "batch": [{ "type": "track", ... }] }` |

### group

```json
{ "groupId": "acct_1001", "traits": { "name": "Acme", "website": "acme.com", "plan": "Growth", "seats": 25 }, "userId": "user_42" }
```

Recognised traits: `name`, `website` or `domain`, `plan`, `seats` (or `employees`). An unknown `groupId` creates the company. Passing `userId` links that contact to the company.

### identify

```json
{ "userId": "user_42", "traits": { "email": "ana@acme.com", "name": "Ana Patel", "title": "COO" }, "context": { "groupId": "acct_1001" } }
```

Tendril finds the user's company in this order: `context.groupId`, then `traits.company.id`, then the email domain matched against company domains. If none of these match a new user, the message is rejected with a reason. Send a `group` call first, or include `context.groupId`.

### track

```json
{ "userId": "user_42", "event": "report_created", "properties": { "size": 3 }, "timestamp": "2026-11-27T10:00:00Z", "messageId": "abc-123" }
```

The event goes to the user's company, or to `context.groupId` if given. `messageId` deduplicates retries. `timestamp` defaults to now.

### Responses

- Single calls: `200 {"success": true}`, or `202 {"success": false, "reason": "..."}` when a message was understood but couldn't be attributed.
- Batch: `{"success": bool, "accepted": n, "rejected": [{"index": 3, "reason": "..."}]}`. Within a batch, groups are processed before identifies, and identifies before tracks.

---

## REST resources

### Companies

| | |
| --- | --- |
| `GET /v1/companies?q=&page=&limit=` | List or search (up to 500 per page) |
| `GET /v1/companies?externalId=acct_1001` | Look up by your account id |
| `GET /v1/companies/:id` | Get one |
| `POST /v1/companies` | Create. If `externalId` matches an existing company, that company is updated instead (upsert). |
| `PATCH /v1/companies/:id` | Partial update |

Company fields:

| Field | Type | Notes |
| --- | --- | --- |
| `name` | string | required on create |
| `domain` | string | `https://` and paths are stripped |
| `externalId` | string | your account id; used by ingestion |
| `ownerId` | uuid | Tendril user id |
| `status` | `trial` \| `active` \| `churned` | Churning sets MRR to 0 and records a churn movement |
| `plan` | string | |
| `seats` | int | |
| `mrrCents` | int | Monthly recurring revenue in cents. Every change is recorded as a revenue movement (new, expansion, contraction, churn or reactivation). |
| `currency` | ISO code | default `USD` |
| `startDate`, `renewalDate` | `YYYY-MM-DD` | |
| `nps` | 0–10 | latest response |
| `openTickets` | int | |
| `paymentStatus` | `ok` \| `overdue` \| `failed` \| `unknown` | |
| `custom` | object | merged into existing custom values |

Read-only fields: `healthScore`, `healthBand`, `healthUpdatedAt`, `lastActivityAt`, `hubspotId`, `stripeCustomerId`, `createdAt`, `updatedAt`.

### Contacts, activities and tasks

| | |
| --- | --- |
| `POST /v1/contacts` | `{ companyId, name, email?, title?, role?, externalId? }` |
| `POST /v1/activities` | Log to the timeline: `{ companyId, type: "note"\|"email"\|"meeting"\|"call", title, body?, contactId?, occurredAt? }`. Updates the company's last CSM activity. |
| `GET /v1/tasks?companyId=&status=open\|done\|all` | |
| `POST /v1/tasks` | `{ title, companyId?, assigneeId?, description?, dueDate? }` |

---

## Outbound webhooks

Add endpoints in **Settings → Webhooks**. Events:

| Event | Sent when |
| --- | --- |
| `company.created` | A company is created (UI, API, CSV, HubSpot) |
| `company.updated` | Company fields change. The payload includes `changes: { field: [before, after] }`. |
| `company.health_changed` | Health band changes (for example amber to red) |
| `task.created`, `task.completed` | |
| `playbook.triggered` | A playbook starts for a company |

Body:

```json
{ "event": "company.health_changed", "createdAt": "2026-11-27T10:05:00.000Z", "data": { ... } }
```

Every request carries `X-Tendril-Event` and `X-Tendril-Signature: t=<unix>,v1=<hex>`, where `v1 = HMAC_SHA256(secret, "<t>.<raw body>")`. Verify the signature and reject timestamps older than a few minutes. Non-2xx responses are retried up to 6 times with exponential backoff.

```js
import crypto from "node:crypto";
function verify(rawBody, header, secret) {
  const { t, v1 } = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  const expected = crypto.createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  return Math.abs(Date.now() / 1000 - Number(t)) < 300 && crypto.timingSafeEqual(Buffer.from(v1), Buffer.from(expected));
}
```

---

## Stripe webhooks (inbound)

In Stripe, add an endpoint at `${APP_URL}/v1/integrations/stripe/webhook` for `customer.subscription.created|updated|deleted`, `invoice.paid` and `invoice.payment_failed`, and paste the signing secret into **Settings → Integrations → Stripe**. Each event re-syncs that customer's MRR and payment status within seconds.

## CSV import and export

The web app's **Import** button accepts any CSV with a `name` column. Common header variants are recognised (`company`, `website`, `ARR`, `Renewal Date`, `owner`/`csm` email, and so on), `ARR` is converted to MRR, and columns matching a custom field key are imported into it. Rows are matched to existing companies by `external_id`, then `domain`, then name, and the preview shows exactly what will be created, updated or skipped before anything is written.

**Export** downloads the current view (search and filters applied) as CSV in the same format, so a round trip works.
