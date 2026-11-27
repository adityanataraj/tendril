"use client";

import { Copy, Trash2 } from "lucide-react";
import { useState } from "react";
import { HEALTH_COMPONENT_LABELS, HEALTH_COMPONENTS, WEBHOOK_EVENTS, type HealthConfig } from "@tendril/core";
import { useCan, useMe } from "@/components/session";
import { useErrorToast, useToast } from "@/components/toast";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, Modal, PageHeader, Select, Tabs, Td, Th } from "@/components/ui";
import { formatDate, relativeDays } from "@/lib/format";
import { trpc } from "@/lib/trpc";

type Tab = "health" | "fields" | "team" | "keys" | "integrations" | "webhooks" | "audit" | "account";

export default function SettingsPage() {
  const can = useCan();
  const [tab, setTab] = useState<Tab>(can.admin ? "health" : "account");
  const tabs: { id: Tab; label: string }[] = can.admin
    ? [
        { id: "health", label: "Health score" },
        { id: "fields", label: "Custom fields" },
        { id: "team", label: "Team" },
        { id: "keys", label: "API & tracking" },
        { id: "integrations", label: "Integrations" },
        { id: "webhooks", label: "Webhooks" },
        { id: "audit", label: "Audit log" },
        { id: "account", label: "My account" },
      ]
    : [
        { id: "account", label: "My account" },
        { id: "health", label: "Health score" },
      ];
  return (
    <>
      <PageHeader title="Settings" />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === "health" && <HealthSettings />}
      {tab === "fields" && <CustomFields />}
      {tab === "team" && <Team />}
      {tab === "keys" && <ApiKeys />}
      {tab === "integrations" && <Integrations />}
      {tab === "webhooks" && <Webhooks />}
      {tab === "audit" && <AuditLog />}
      {tab === "account" && <Account />}
    </>
  );
}

const COMPONENT_HELP: Record<string, string> = {
  usage: "Share of seats active in the last 30 days (70%) and event trend vs the previous 30 days (30%).",
  engagement: "Days since the last logged note, email, meeting or call. Full score within 14 days; no data if nothing has been logged.",
  nps: "Latest NPS response: promoters 100, passives 65, detractors 0–40.",
  support: "Open tickets: 100 with none, minus 15 per ticket.",
  payment: "OK 100, overdue 40, failed 0.",
};

function HealthSettings() {
  const can = useCan();
  const q = trpc.settings.health.useQuery();
  if (!q.data) return <Loading />;
  return <HealthForm key={JSON.stringify(q.data)} initial={q.data} readOnly={!can.admin} />;
}

function HealthForm({ initial, readOnly }: { initial: HealthConfig; readOnly: boolean }) {
  const toast = useToast();
  const onError = useErrorToast();
  const utils = trpc.useUtils();
  const [cfg, setCfg] = useState(initial);
  const save = trpc.settings.updateHealth.useMutation({
    onSuccess: () => {
      utils.invalidate();
      toast("Saved. All companies were rescored.");
    },
    onError,
  });
  const total = HEALTH_COMPONENTS.reduce((s, k) => s + cfg.weights[k], 0);
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card title="Weights" className="lg:col-span-2">
        <fieldset disabled={readOnly} className="divide-y divide-line">
          {HEALTH_COMPONENTS.map((k) => (
            <div key={k} className="flex items-center gap-4 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium">{HEALTH_COMPONENT_LABELS[k]}</div>
                <div className="text-xs text-muted">{COMPONENT_HELP[k]}</div>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={cfg.weights[k]}
                onChange={(e) => setCfg({ ...cfg, weights: { ...cfg.weights, [k]: Number(e.target.value) } })}
                className="w-32 accent-leaf-600"
                aria-label={`${HEALTH_COMPONENT_LABELS[k]} weight`}
              />
              <div className="tabular w-12 text-right text-sm">{total ? Math.round((cfg.weights[k] / total) * 100) : 0}%</div>
            </div>
          ))}
        </fieldset>
        <p className="border-t border-line px-4 py-2.5 text-xs text-muted">
          If a company has no data for a component (say, no NPS), its weight is shared among the others, so missing data doesn’t count against it.
        </p>
      </Card>
      <Card title="Bands">
        <fieldset disabled={readOnly} className="space-y-3 p-4">
          <Field label="Green at or above">
            <Input type="number" min={1} max={100} value={cfg.thresholds.green} onChange={(e) => setCfg({ ...cfg, thresholds: { ...cfg.thresholds, green: Number(e.target.value) } })} />
          </Field>
          <Field label="Amber at or above (red below)">
            <Input type="number" min={0} max={99} value={cfg.thresholds.amber} onChange={(e) => setCfg({ ...cfg, thresholds: { ...cfg.thresholds, amber: Number(e.target.value) } })} />
          </Field>
          <Field label="Engagement reaches 0 after" hint="days">
            <Input type="number" min={15} max={365} value={cfg.engagementWindowDays} onChange={(e) => setCfg({ ...cfg, engagementWindowDays: Number(e.target.value) })} />
          </Field>
          {!readOnly && (
            <Button className="w-full" loading={save.isPending} disabled={total === 0} onClick={() => save.mutate(cfg)}>
              Save and rescore
            </Button>
          )}
        </fieldset>
      </Card>
    </div>
  );
}

function CustomFields() {
  const utils = trpc.useUtils();
  const onError = useErrorToast();
  const q = trpc.settings.customFields.useQuery();
  const [form, setForm] = useState({ label: "", key: "", type: "text" as "text" | "number" | "date" | "boolean" | "select", options: "" });
  const create = trpc.settings.createCustomField.useMutation({
    onSuccess: () => {
      utils.settings.customFields.invalidate();
      setForm({ label: "", key: "", type: "text", options: "" });
    },
    onError,
  });
  const del = trpc.settings.deleteCustomField.useMutation({ onSuccess: () => utils.settings.customFields.invalidate(), onError });
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card title="Company fields" className="lg:col-span-2">
        {!q.data ? (
          <Loading />
        ) : q.data.length === 0 ? (
          <Empty title="No custom fields">Add fields like Industry, Region or Contract type.</Empty>
        ) : (
          <table className="w-full">
            <thead className="border-b border-line">
              <tr>
                <Th>Label</Th>
                <Th>Key</Th>
                <Th>Type</Th>
                <Th />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {q.data.map((f) => (
                <tr key={f.id}>
                  <Td className="font-medium">{f.label}</Td>
                  <Td className="font-mono text-xs text-muted">custom.{f.key}</Td>
                  <Td className="text-muted">
                    {f.type}
                    {f.options?.length ? ` (${f.options.join(", ")})` : ""}
                  </Td>
                  <Td className="text-right">
                    <button
                      onClick={() => confirm(`Delete “${f.label}”? Existing values stay on companies but are hidden.`) && del.mutate({ id: f.id })}
                      className="rounded p-1 text-muted hover:text-red-700"
                      aria-label="Delete field"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <Card title="Add field">
        <div className="space-y-3 p-4">
          <Field label="Label">
            <Input
              value={form.label}
              onChange={(e) =>
                setForm({
                  ...form,
                  label: e.target.value,
                  key: e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 64),
                })
              }
            />
          </Field>
          <Field label="Key" hint="used in CSV and API">
            <Input value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value })} className="font-mono" />
          </Field>
          <Field label="Type">
            <Select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as typeof form.type })}>
              <option value="text">Text</option>
              <option value="number">Number</option>
              <option value="date">Date</option>
              <option value="select">Pick list</option>
            </Select>
          </Field>
          {form.type === "select" && (
            <Field label="Options" hint="comma separated">
              <Input value={form.options} onChange={(e) => setForm({ ...form, options: e.target.value })} />
            </Field>
          )}
          <Button
            className="w-full"
            loading={create.isPending}
            disabled={!form.label || !form.key}
            onClick={() =>
              create.mutate({
                label: form.label,
                key: form.key,
                type: form.type,
                options: form.type === "select" ? form.options.split(",").map((s) => s.trim()).filter(Boolean) : undefined,
              })
            }
          >
            Add field
          </Button>
        </div>
      </Card>
    </div>
  );
}

function Team() {
  const me = useMe();
  const utils = trpc.useUtils();
  const onError = useErrorToast();
  const toast = useToast();
  const q = trpc.users.list.useQuery();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", email: "", role: "csm" as "admin" | "csm" | "viewer", password: "" });
  const create = trpc.users.create.useMutation({
    onSuccess: () => {
      utils.users.invalidate();
      setOpen(false);
      toast("User added. Share their temporary password with them.");
      setForm({ name: "", email: "", role: "csm", password: "" });
    },
    onError,
  });
  const update = trpc.users.update.useMutation({ onSuccess: () => utils.users.invalidate(), onError });
  return (
    <Card title="Team" action={<Button size="sm" onClick={() => setOpen(true)}>Add user</Button>}>
      {!q.data ? (
        <Loading />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="border-b border-line">
              <tr>
                <Th>Name</Th>
                <Th>Email</Th>
                <Th>Role</Th>
                <Th>Last sign-in</Th>
                <Th>Status</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {q.data.map((u) => (
                <tr key={u.id}>
                  <Td className="font-medium">{u.name}</Td>
                  <Td className="text-muted">{u.email}</Td>
                  <Td>
                    <Select
                      className="h-8 w-28 text-xs"
                      value={u.role}
                      disabled={u.id === me.id}
                      onChange={(e) => update.mutate({ id: u.id, role: e.target.value as typeof u.role })}
                      aria-label="Role"
                    >
                      <option value="admin">Admin</option>
                      <option value="csm">CSM</option>
                      <option value="viewer">Viewer</option>
                    </Select>
                  </Td>
                  <Td className="text-muted">{u.lastLoginAt ? relativeDays(u.lastLoginAt) : "never"}</Td>
                  <Td>
                    {u.id === me.id ? (
                      <Badge tone="green">You</Badge>
                    ) : (
                      <button onClick={() => update.mutate({ id: u.id, active: !u.active })} className="text-xs font-medium text-leaf-700 hover:underline">
                        {u.active ? "Deactivate" : "Reactivate"}
                      </button>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="border-t border-line px-4 py-2.5 text-xs text-muted">
        Admins manage settings and playbooks. CSMs edit customers and tasks. Viewers can only read. With SSO configured, people can also sign in
        directly and are created with the default role.
      </p>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Add user"
        footer={
          <Button loading={create.isPending} onClick={() => create.mutate({ ...form, password: form.password || undefined })}>
            Add user
          </Button>
        }
      >
        <div className="space-y-3">
          <Field label="Name">
            <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="Email">
            <Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </Field>
          <Field label="Role">
            <Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as typeof form.role })}>
              <option value="csm">CSM</option>
              <option value="admin">Admin</option>
              <option value="viewer">Viewer</option>
            </Select>
          </Field>
          <Field label="Temporary password" hint="10+ characters; leave empty for SSO-only">
            <Input type="text" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
          </Field>
          <ErrorBox error={create.error} />
        </div>
      </Modal>
    </Card>
  );
}

function CopyBox({ text }: { text: string }) {
  const toast = useToast();
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-lg bg-ink p-3 pr-10 text-xs leading-relaxed text-leaf-100">{text}</pre>
      <button
        onClick={() => navigator.clipboard.writeText(text).then(() => toast("Copied"))}
        className="absolute right-2 top-2 rounded p-1 text-leaf-100/70 hover:bg-white/10 hover:text-white"
        aria-label="Copy"
      >
        <Copy className="size-4" />
      </button>
    </div>
  );
}

function ApiKeys() {
  const utils = trpc.useUtils();
  const onError = useErrorToast();
  const q = trpc.apiKeys.list.useQuery();
  const [name, setName] = useState("");
  const [secret, setSecret] = useState<string | null>(null);
  const create = trpc.apiKeys.create.useMutation({
    onSuccess: (k) => {
      setSecret(k.secret);
      setName("");
      utils.apiKeys.invalidate();
    },
    onError,
  });
  const revoke = trpc.apiKeys.revoke.useMutation({ onSuccess: () => utils.apiKeys.invalidate(), onError });
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const key = secret ?? "tdl_your_key";
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="API keys">
        <div className="flex gap-2 border-b border-line p-3">
          <Input placeholder="Key name, e.g. Production app" value={name} onChange={(e) => setName(e.target.value)} />
          <Button disabled={!name.trim()} loading={create.isPending} onClick={() => create.mutate({ name })}>
            Create
          </Button>
        </div>
        {secret && (
          <div className="space-y-2 border-b border-line bg-leaf-50 p-3">
            <div className="text-sm font-medium">Copy this key now. You won’t see it again.</div>
            <CopyBox text={secret} />
          </div>
        )}
        {!q.data ? (
          <Loading />
        ) : q.data.length === 0 ? (
          <Empty title="No API keys" />
        ) : (
          <ul className="divide-y divide-line">
            {q.data.map((k) => (
              <li key={k.id} className="flex items-center justify-between px-4 py-2.5">
                <div>
                  <div className="text-sm font-medium">{k.name}</div>
                  <div className="font-mono text-xs text-muted">
                    {k.prefix}… · created {formatDate(k.createdAt)} · {k.lastUsedAt ? `used ${relativeDays(k.lastUsedAt)}` : "never used"}
                  </div>
                </div>
                <Button variant="danger" size="sm" onClick={() => confirm(`Revoke “${k.name}”? Anything using it will stop working.`) && revoke.mutate({ id: k.id })}>
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Send product usage">
        <div className="space-y-3 p-4 text-sm">
          <p className="text-muted">
            Tendril speaks the Segment spec. Use <b>group</b> for accounts, <b>identify</b> for users and <b>track</b> for feature usage. Point an
            existing Segment or RudderStack HTTP destination at <code className="rounded bg-canvas px-1">{origin}/v1</code>, or call it directly:
          </p>
          <CopyBox
            text={`curl ${origin}/v1/track \\
  -H "Authorization: Bearer ${key}" \\
  -H "Content-Type: application/json" \\
  -d '{"userId":"user_42","event":"report_created","context":{"groupId":"acct_1001"}}'`}
          />
          <p className="text-muted">Or with the tiny browser/Node SDK in <code className="rounded bg-canvas px-1">packages/sdk</code>:</p>
          <CopyBox
            text={`import { Tendril } from "@tendril/sdk";

const tendril = new Tendril({ apiKey: "${key}", host: "${origin}" });
tendril.group("acct_1001", { name: "Acme", plan: "Growth", seats: 25 });
tendril.identify("user_42", { email: "ana@acme.com", name: "Ana" }, "acct_1001");
tendril.track("user_42", "report_created", { size: 3 });`}
          />
          <p className="text-xs text-muted">
            REST endpoints for companies, contacts, activities and tasks are documented in docs/api.md.
          </p>
        </div>
      </Card>
    </div>
  );
}

const PROVIDER_INFO = {
  hubspot: {
    name: "HubSpot",
    blurb: "Pulls companies, contacts and owners every 6 hours. HubSpot owners are matched to Tendril users by email.",
    secrets: [{ key: "accessToken", label: "Access token", hint: "static auth token from a HubSpot app (or a legacy private app); read scopes for companies, contacts, owners" }],
  },
  stripe: {
    name: "Stripe",
    blurb: "Sets MRR and payment status from subscriptions. Customers are matched by metadata.tendril_account_id, then email domain.",
    secrets: [
      { key: "secretKey", label: "Restricted secret key", hint: "read access to Subscriptions and Customers" },
      { key: "webhookSecret", label: "Webhook signing secret", hint: "optional, for real-time updates" },
    ],
  },
  slack: {
    name: "Slack",
    blurb: "Posts when an account turns red and when playbooks with Slack enabled start.",
    secrets: [{ key: "webhookUrl", label: "Incoming webhook URL", hint: "https://hooks.slack.com/services/…" }],
  },
} as const;

function Integrations() {
  const q = trpc.integrations.list.useQuery();
  if (!q.data) return <Loading />;
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      {q.data.integrations.map((i) => (
        <IntegrationCard key={i.provider} data={i} stripeWebhookUrl={q.data.stripeWebhookUrl} />
      ))}
    </div>
  );
}

function IntegrationCard({
  data,
  stripeWebhookUrl,
}: {
  data: { provider: "hubspot" | "stripe" | "slack"; enabled: boolean; configuredSecrets: string[]; lastSyncAt: string | null; lastError: string | null; lastResult: string | null };
  stripeWebhookUrl: string;
}) {
  const info = PROVIDER_INFO[data.provider];
  const utils = trpc.useUtils();
  const toast = useToast();
  const onError = useErrorToast();
  const [enabled, setEnabled] = useState(data.enabled);
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const save = trpc.integrations.save.useMutation({
    onSuccess: () => {
      utils.integrations.invalidate();
      setSecrets({});
      toast(`${info.name} saved`);
    },
    onError,
  });
  const sync = trpc.integrations.syncNow.useMutation({
    onSuccess: () => {
      utils.integrations.invalidate();
      utils.companies.invalidate();
      toast(`${info.name} sync finished`);
    },
    onError: (e) => {
      utils.integrations.invalidate();
      onError(e);
    },
  });
  const test = trpc.integrations.testSlack.useMutation({ onSuccess: () => toast("Sent a test message"), onError });
  return (
    <Card
      title={info.name}
      action={<Badge tone={data.enabled && data.configuredSecrets.length ? "green" : "neutral"}>{data.enabled && data.configuredSecrets.length ? "Connected" : "Off"}</Badge>}
    >
      <div className="space-y-3 p-4">
        <p className="text-sm text-muted">{info.blurb}</p>
        {info.secrets.map((s) => (
          <Field key={s.key} label={s.label} hint={s.hint}>
            <Input
              type="password"
              autoComplete="off"
              placeholder={data.configuredSecrets.includes(s.key) ? "•••••••• (saved, leave blank to keep)" : ""}
              value={secrets[s.key] ?? ""}
              onChange={(e) => setSecrets({ ...secrets, [s.key]: e.target.value })}
            />
          </Field>
        ))}
        {data.provider === "stripe" && (
          <div className="text-xs text-muted">
            Webhook endpoint: <code className="break-all rounded bg-canvas px-1">{stripeWebhookUrl}</code>
          </div>
        )}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} className="accent-leaf-600" />
          Enabled
        </label>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" loading={save.isPending} onClick={() => save.mutate({ provider: data.provider, enabled, secrets })}>
            Save
          </Button>
          {data.provider !== "slack" ? (
            <Button size="sm" variant="secondary" disabled={!data.configuredSecrets.length} loading={sync.isPending} onClick={() => sync.mutate({ provider: data.provider as "hubspot" | "stripe" })}>
              Sync now
            </Button>
          ) : (
            <Button size="sm" variant="secondary" disabled={!data.configuredSecrets.length} loading={test.isPending} onClick={() => test.mutate()}>
              Send test
            </Button>
          )}
        </div>
        {(data.lastSyncAt || data.lastError) && (
          <div className={`rounded-lg px-3 py-2 text-xs ${data.lastError ? "bg-red-50 text-red-800" : "bg-canvas text-muted"}`}>
            {data.lastSyncAt && <>Last sync {new Date(data.lastSyncAt).toLocaleString()}: </>}
            {data.lastError ?? data.lastResult}
          </div>
        )}
      </div>
    </Card>
  );
}

function Webhooks() {
  const utils = trpc.useUtils();
  const toast = useToast();
  const onError = useErrorToast();
  const q = trpc.webhooks.list.useQuery();
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>([]);
  const [shown, setShown] = useState<string | null>(null);
  const create = trpc.webhooks.create.useMutation({
    onSuccess: (w) => {
      utils.webhooks.invalidate();
      setUrl("");
      setEvents([]);
      setShown(w.id);
    },
    onError,
  });
  const update = trpc.webhooks.update.useMutation({ onSuccess: () => utils.webhooks.invalidate(), onError });
  const del = trpc.webhooks.delete.useMutation({ onSuccess: () => utils.webhooks.invalidate(), onError });
  const test = trpc.webhooks.test.useMutation({
    onSuccess: (r) => {
      utils.webhooks.invalidate();
      toast("status" in r ? `Delivered (HTTP ${r.status})` : "Skipped: webhook is disabled");
    },
    onError,
  });
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card title="Endpoints" className="lg:col-span-2">
        {!q.data ? (
          <Loading />
        ) : q.data.length === 0 ? (
          <Empty title="No webhooks">Send Tendril events to your own systems, Zapier or n8n.</Empty>
        ) : (
          <ul className="divide-y divide-line">
            {q.data.map((w) => (
              <li key={w.id} className="space-y-2 px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-mono text-xs">{w.url}</div>
                    <div className="mt-0.5 text-xs text-muted">
                      {w.events.length ? w.events.join(", ") : "All events"} ·{" "}
                      {w.lastDeliveredAt ? `last delivery ${relativeDays(w.lastDeliveredAt)} (HTTP ${w.lastStatus || "error"})` : "never delivered"}
                    </div>
                  </div>
                  <div className="flex gap-1">
                    <Button size="sm" variant="secondary" loading={test.isPending && test.variables?.id === w.id} onClick={() => test.mutate({ id: w.id })}>
                      Test
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => update.mutate({ id: w.id, enabled: !w.enabled })}>
                      {w.enabled ? "Disable" : "Enable"}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setShown(shown === w.id ? null : w.id)}>
                      Secret
                    </Button>
                    <Button size="sm" variant="danger" onClick={() => confirm("Delete this webhook?") && del.mutate({ id: w.id })}>
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </div>
                {shown === w.id && <CopyBox text={w.secret} />}
              </li>
            ))}
          </ul>
        )}
        <p className="border-t border-line px-4 py-2.5 text-xs text-muted">
          Each request has an <code>X-Tendril-Signature: t=…,v1=…</code> header: HMAC-SHA256 of <code>{"{t}.{body}"}</code> with the secret. Failed
          deliveries retry with backoff.
        </p>
      </Card>
      <Card title="Add endpoint">
        <div className="space-y-3 p-4">
          <Field label="URL">
            <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/hooks/tendril" />
          </Field>
          <div>
            <div className="mb-1 text-xs font-medium text-muted">Events (none selected = all)</div>
            <div className="space-y-1">
              {WEBHOOK_EVENTS.map((e) => (
                <label key={e} className="flex items-center gap-2 font-mono text-xs">
                  <input
                    type="checkbox"
                    className="accent-leaf-600"
                    checked={events.includes(e)}
                    onChange={(ev) => setEvents(ev.target.checked ? [...events, e] : events.filter((x) => x !== e))}
                  />
                  {e}
                </label>
              ))}
            </div>
          </div>
          <Button className="w-full" disabled={!url} loading={create.isPending} onClick={() => create.mutate({ url, events: events as (typeof WEBHOOK_EVENTS)[number][] })}>
            Add webhook
          </Button>
        </div>
      </Card>
    </div>
  );
}

function AuditLog() {
  const [before, setBefore] = useState<number | undefined>();
  const q = trpc.settings.audit.useQuery({ before, limit: 50 });
  return (
    <Card title="Audit log">
      {!q.data ? (
        <Loading />
      ) : q.data.length === 0 ? (
        <Empty title="Nothing yet" />
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="border-b border-line">
                <tr>
                  <Th>When</Th>
                  <Th>Who</Th>
                  <Th>Action</Th>
                  <Th>Details</Th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {q.data.map((e) => (
                  <tr key={e.id} className="align-top">
                    <Td className="text-muted">{new Date(e.createdAt).toLocaleString()}</Td>
                    <Td>{e.userName ?? e.actor}</Td>
                    <Td className="font-mono text-xs">{e.action}</Td>
                    <Td className="max-w-md whitespace-normal break-all font-mono text-xs text-muted">
                      {e.changes ? JSON.stringify(e.changes).slice(0, 300) : ""}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex justify-end gap-2 border-t border-line p-2">
            {before && (
              <Button size="sm" variant="secondary" onClick={() => setBefore(undefined)}>
                Newest
              </Button>
            )}
            {q.data.length === 50 && (
              <Button size="sm" variant="secondary" onClick={() => setBefore(q.data.at(-1)!.id)}>
                Older
              </Button>
            )}
          </div>
        </>
      )}
    </Card>
  );
}

function Account() {
  const me = useMe();
  const toast = useToast();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const change = trpc.auth.changePassword.useMutation({
    onSuccess: () => {
      setCurrent("");
      setNext("");
      toast("Password changed. Other sessions were signed out.");
    },
  });
  return (
    <Card title="My account" className="max-w-lg">
      <div className="space-y-3 p-4">
        <div className="text-sm">
          {me.name} · {me.email} · {me.role === "csm" ? "CSM" : me.role === "admin" ? "Admin" : "Viewer"}
        </div>
        <Field label="Current password">
          <Input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </Field>
        <Field label="New password" hint="10+ characters">
          <Input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        </Field>
        <ErrorBox error={change.error} />
        <Button loading={change.isPending} disabled={next.length < 10} onClick={() => change.mutate({ current, next })}>
          Change password
        </Button>
      </div>
    </Card>
  );
}
