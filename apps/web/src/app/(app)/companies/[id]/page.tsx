"use client";

import { ArrowLeft, Mail, MessageSquare, Pencil, Phone, RefreshCw, Trash2, Users, Video } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { Area, AreaChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { HEALTH_COMPONENT_LABELS, HEALTH_COMPONENTS, type HealthComponents } from "@tendril/core";
import { CompanyFormModal } from "@/components/company-form";
import { useCan } from "@/components/session";
import { NewTaskButton, TaskRows } from "@/components/task-list";
import { useErrorToast, useToast } from "@/components/toast";
import { Badge, Button, Card, cn, Empty, ErrorBox, Field, HealthBadge, Input, Loading, Modal, Select, Tabs, Textarea } from "@/components/ui";
import { arr, daysUntil, formatDate, formatMoney, relativeDays } from "@/lib/format";
import { trpc, type RouterOutputs } from "@/lib/trpc";

type Details = RouterOutputs["companies"]["details"];
type Tab = "overview" | "timeline" | "contacts" | "tasks";

const ACTIVITY_ICONS = { note: MessageSquare, email: Mail, meeting: Video, call: Phone, system: RefreshCw } as const;

export default function CompanyPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const can = useCan();
  const toast = useToast();
  const onError = useErrorToast();
  const utils = trpc.useUtils();
  const company = trpc.companies.get.useQuery({ id });
  const details = trpc.companies.details.useQuery({ id });
  const customFields = (trpc.settings.customFields.useQuery().data ?? []).filter((f) => f.entity === "company");
  const [tab, setTab] = useState<Tab>("overview");
  const [editing, setEditing] = useState(false);
  const recalc = trpc.companies.recalculateHealth.useMutation({
    onSuccess: () => {
      utils.companies.get.invalidate({ id });
      utils.companies.details.invalidate({ id });
      toast("Health score recalculated");
    },
    onError,
  });
  const del = trpc.companies.delete.useMutation({
    onSuccess: () => {
      utils.companies.invalidate();
      router.replace("/companies");
    },
    onError,
  });

  if (company.error) return <ErrorBox error={company.error} />;
  if (!company.data) return <Loading />;
  const c = company.data;
  const renewIn = daysUntil(c.renewalDate);
  const latest = details.data?.health.at(-1);

  return (
    <>
      <Link href="/companies" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Companies
      </Link>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight">{c.name}</h1>
            <HealthBadge score={c.healthScore} band={c.healthBand} />
            <Badge tone={c.status === "active" ? "green" : c.status === "trial" ? "blue" : "neutral"}>{c.status}</Badge>
            {c.paymentStatus === "overdue" && <Badge tone="amber">Payment overdue</Badge>}
            {c.paymentStatus === "failed" && <Badge tone="red">Payment failed</Badge>}
          </div>
          <div className="mt-1 flex flex-wrap gap-x-3 text-sm text-muted">
            {c.domain && (
              <a href={`https://${c.domain}`} target="_blank" rel="noreferrer" className="hover:underline">
                {c.domain}
              </a>
            )}
            {c.externalId && <span>ID {c.externalId}</span>}
            <span>Owner: {c.ownerName ?? "Unassigned"}</span>
          </div>
        </div>
        {can.write && (
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => recalc.mutate({ id })} loading={recalc.isPending}>
              <RefreshCw className="size-4" /> Rescore
            </Button>
            <Button variant="secondary" onClick={() => setEditing(true)}>
              <Pencil className="size-4" /> Edit
            </Button>
          </div>
        )}
      </div>

      <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-5">
        <Fact label="ARR" value={c.mrrCents ? arr(c.mrrCents, c.currency) : "—"} sub={c.mrrCents ? `${formatMoney(c.mrrCents, c.currency)} / mo` : undefined} />
        <Fact label="Plan" value={c.plan ?? "—"} sub={c.seats ? `${c.seats} seats` : undefined} />
        <Fact
          label="Renewal"
          value={formatDate(c.renewalDate)}
          sub={renewIn !== null ? (renewIn >= 0 ? `in ${renewIn} days` : `${-renewIn} days ago`) : undefined}
          warn={renewIn !== null && renewIn >= 0 && renewIn <= 60}
        />
        <Fact label="Last CSM touch" value={relativeDays(c.lastActivityAt)} warn={!c.lastActivityAt || Date.now() - new Date(c.lastActivityAt).getTime() > 30 * 86_400_000} />
        <Fact label="NPS · open tickets" value={`${c.nps ?? "—"} · ${c.openTickets ?? "—"}`} />
      </div>

      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "overview", label: "Overview" },
          { id: "timeline", label: `Timeline${details.data ? ` (${details.data.timeline.length})` : ""}` },
          { id: "contacts", label: `Contacts${details.data ? ` (${details.data.contacts.length})` : ""}` },
          { id: "tasks", label: "Tasks" },
        ]}
      />

      {!details.data ? (
        <Loading />
      ) : tab === "overview" ? (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card title="Health over time" className="lg:col-span-2">
            <HealthChart data={details.data.health} />
          </Card>
          <Card title="Score breakdown">
            <Breakdown components={latest?.components} />
          </Card>
          <Card title="Product usage (90 days)" className="lg:col-span-2">
            <UsageChart usage={details.data.usage} />
          </Card>
          <Card title="Top features (30 days)">
            {details.data.usage.topEvents.length === 0 ? (
              <Empty title="No events yet">Send `track` calls with this company’s account ID.</Empty>
            ) : (
              <ul className="divide-y divide-line">
                {details.data.usage.topEvents.map((e) => (
                  <li key={e.name} className="flex justify-between px-4 py-2 text-sm">
                    <span className="truncate font-mono text-xs">{e.name}</span>
                    <span className="tabular text-muted">
                      {e.count} · {e.users} users
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Revenue history" className="lg:col-span-2">
            <RevenueList revenue={details.data.revenue} currency={c.currency} />
          </Card>
          <Card title="Details">
            <dl className="divide-y divide-line text-sm">
              {[
                ["Start date", formatDate(c.startDate)],
                ...customFields.map((f) => [f.label, String(c.custom?.[f.key] ?? "—")]),
                ["HubSpot", c.hubspotId ?? "Not linked"],
                ["Stripe", c.stripeCustomerId ?? "Not linked"],
                ["Health updated", c.healthUpdatedAt ? relativeDays(c.healthUpdatedAt) : "—"],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3 px-4 py-2">
                  <dt className="text-muted">{k}</dt>
                  <dd className="truncate text-right">{v}</dd>
                </div>
              ))}
            </dl>
            {can.write && (
              <div className="border-t border-line p-3">
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => confirm(`Delete ${c.name} and all of its data? This can't be undone.`) && del.mutate({ id })}
                >
                  <Trash2 className="size-3.5" /> Delete company
                </Button>
              </div>
            )}
          </Card>
        </div>
      ) : tab === "timeline" ? (
        <Timeline companyId={id} details={details.data} />
      ) : tab === "contacts" ? (
        <Contacts companyId={id} contacts={details.data.contacts} />
      ) : (
        <CompanyTasks companyId={id} />
      )}

      {editing && <CompanyFormModal open company={c} onClose={() => setEditing(false)} />}
    </>
  );
}

function Fact({ label, value, sub, warn }: { label: string; value: React.ReactNode; sub?: string; warn?: boolean }) {
  return (
    <div className="rounded-xl border border-line bg-white px-3.5 py-3">
      <div className="text-xs text-muted">{label}</div>
      <div className={cn("tabular mt-0.5 truncate text-base font-semibold", warn && "text-amber-800")}>{value}</div>
      {sub && <div className="text-xs text-muted">{sub}</div>}
    </div>
  );
}

function HealthChart({ data }: { data: Details["health"] }) {
  if (data.length === 0) return <Empty title="No history yet">Health is scored hourly by the worker.</Empty>;
  const rows = data.map((d) => ({ day: d.day.slice(5), score: d.score }));
  return (
    <div className="h-56 p-3">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={rows} margin={{ left: -16, right: 8, top: 8 }}>
          <CartesianGrid vertical={false} stroke="#eef1ef" />
          <XAxis dataKey="day" tickLine={false} axisLine={false} fontSize={11} minTickGap={24} />
          <YAxis domain={[0, 100]} tickLine={false} axisLine={false} fontSize={11} />
          <Tooltip />
          <Line type="monotone" dataKey="score" stroke="#23824c" strokeWidth={2} dot={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function Breakdown({ components }: { components?: HealthComponents }) {
  if (!components) return <Empty title="Not scored yet" />;
  return (
    <ul className="space-y-3 p-4">
      {HEALTH_COMPONENTS.map((k) => {
        const v = components[k];
        return (
          <li key={k}>
            <div className="mb-1 flex justify-between text-sm">
              <span>{HEALTH_COMPONENT_LABELS[k]}</span>
              <span className="tabular text-muted">{v ?? "no data"}</span>
            </div>
            <div className="h-1.5 rounded-full bg-canvas">
              {v !== undefined && (
                <div
                  className={cn("h-1.5 rounded-full", v >= 70 ? "bg-leaf-500" : v >= 40 ? "bg-amber-500" : "bg-red-500")}
                  style={{ width: `${Math.max(v, 3)}%` }}
                />
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function UsageChart({ usage }: { usage: Details["usage"] }) {
  if (usage.daily.length === 0) return <Empty title="No product usage yet">Point your product's tracking at the /v1/track API.</Empty>;
  return (
    <div className="h-56 p-3">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={usage.daily.map((d) => ({ ...d, day: d.day.slice(5) }))} margin={{ left: -16, right: 8, top: 8 }}>
          <CartesianGrid vertical={false} stroke="#eef1ef" />
          <XAxis dataKey="day" tickLine={false} axisLine={false} fontSize={11} minTickGap={24} />
          <YAxis tickLine={false} axisLine={false} fontSize={11} />
          <Tooltip />
          <Area type="monotone" dataKey="events" name="Events" stroke="#2f9e5f" fill="#d8f2e1" />
          <Area type="monotone" dataKey="users" name="Active users" stroke="#123b25" fill="transparent" />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

function RevenueList({ revenue, currency }: { revenue: Details["revenue"]; currency: string }) {
  if (revenue.length === 0) return <Empty title="No revenue changes recorded" />;
  const tone = { new: "green", expansion: "green", reactivation: "green", contraction: "amber", churn: "red" } as const;
  return (
    <ul className="divide-y divide-line">
      {[...revenue].reverse().map((r) => (
        <li key={r.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
          <div className="flex items-center gap-2">
            <Badge tone={tone[r.type]}>{r.type}</Badge>
            <span className="text-muted">{formatDate(r.occurredAt)}</span>
            <span className="text-xs text-muted">via {r.source}</span>
          </div>
          <span className="tabular">
            {formatMoney(r.mrrBeforeCents * 12, currency, { compact: true })} → <b>{formatMoney(r.mrrAfterCents * 12, currency, { compact: true })}</b> ARR
          </span>
        </li>
      ))}
    </ul>
  );
}

function Timeline({ companyId, details }: { companyId: string; details: Details }) {
  const can = useCan();
  const utils = trpc.useUtils();
  const onError = useErrorToast();
  const [type, setType] = useState<"note" | "email" | "meeting" | "call">("note");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [contactId, setContactId] = useState("");
  const refresh = () => {
    utils.companies.details.invalidate({ id: companyId });
    utils.companies.get.invalidate({ id: companyId });
  };
  const log = trpc.companies.logActivity.useMutation({
    onSuccess: () => {
      setTitle("");
      setBody("");
      refresh();
    },
    onError,
  });
  const remove = trpc.companies.deleteActivity.useMutation({ onSuccess: refresh, onError });
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      {can.write && (
        <Card title="Log activity">
          <form
            className="space-y-3 p-4"
            onSubmit={(e) => {
              e.preventDefault();
              log.mutate({ companyId, type, title, body: body || null, contactId: contactId || null });
            }}
          >
            <div className="grid grid-cols-4 gap-1">
              {(["note", "email", "meeting", "call"] as const).map((t) => {
                const Icon = ACTIVITY_ICONS[t];
                return (
                  <button
                    type="button"
                    key={t}
                    onClick={() => setType(t)}
                    className={cn(
                      "flex flex-col items-center gap-1 rounded-lg border py-2 text-xs capitalize",
                      type === t ? "border-leaf-500 bg-leaf-50 text-leaf-900" : "border-line text-muted",
                    )}
                  >
                    <Icon className="size-4" />
                    {t}
                  </button>
                );
              })}
            </div>
            <Field label="Summary">
              <Input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="QBR with the ops team" />
            </Field>
            <Field label="Notes">
              <Textarea rows={4} value={body} onChange={(e) => setBody(e.target.value)} />
            </Field>
            <Field label="With">
              <Select value={contactId} onChange={(e) => setContactId(e.target.value)}>
                <option value="">—</option>
                {details.contacts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Button type="submit" className="w-full" loading={log.isPending}>
              Log {type}
            </Button>
          </form>
        </Card>
      )}
      <Card className={can.write ? "lg:col-span-2" : "lg:col-span-3"}>
        {details.timeline.length === 0 ? (
          <Empty title="Nothing logged yet" />
        ) : (
          <ol className="divide-y divide-line">
            {details.timeline.map((a) => {
              const Icon = ACTIVITY_ICONS[a.type];
              return (
                <li key={a.id} className="group flex gap-3 px-4 py-3">
                  <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-canvas text-muted">
                    <Icon className="size-3.5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium">{a.title}</div>
                    {a.body && <div className="mt-0.5 whitespace-pre-wrap text-sm text-muted">{a.body}</div>}
                    <div className="mt-1 text-xs text-muted">
                      {formatDate(a.occurredAt)} · {a.userName ?? "System"}
                      {a.contactName && ` with ${a.contactName}`}
                    </div>
                  </div>
                  {can.write && a.type !== "system" && (
                    <button
                      onClick={() => remove.mutate({ id: a.id })}
                      className="self-start rounded p-1 text-muted opacity-0 hover:text-red-700 group-hover:opacity-100"
                      aria-label="Delete activity"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </Card>
    </div>
  );
}

function Contacts({ companyId, contacts }: { companyId: string; contacts: Details["contacts"] }) {
  const can = useCan();
  const utils = trpc.useUtils();
  const onError = useErrorToast();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", email: "", title: "", role: "" });
  const refresh = () => utils.companies.details.invalidate({ id: companyId });
  const add = trpc.companies.addContact.useMutation({
    onSuccess: () => {
      setOpen(false);
      setForm({ name: "", email: "", title: "", role: "" });
      refresh();
    },
    onError,
  });
  const remove = trpc.companies.deleteContact.useMutation({ onSuccess: refresh, onError });
  return (
    <Card
      title="Contacts"
      action={
        can.write && (
          <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
            <Users className="size-3.5" /> Add contact
          </Button>
        )
      }
    >
      {contacts.length === 0 ? (
        <Empty title="No contacts yet">Contacts appear automatically from `identify` calls, HubSpot, or you can add them.</Empty>
      ) : (
        <ul className="divide-y divide-line">
          {contacts.map((p) => (
            <li key={p.id} className="group flex items-center gap-3 px-4 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-sm font-medium">
                  {p.name}
                  {p.role === "champion" && <Badge tone="green">Champion</Badge>}
                  {p.role === "decision_maker" && <Badge tone="blue">Decision maker</Badge>}
                </div>
                <div className="text-xs text-muted">{[p.title, p.email].filter(Boolean).join(" · ")}</div>
              </div>
              <div className="text-xs text-muted">Seen {relativeDays(p.lastSeenAt)}</div>
              {can.write && (
                <button
                  onClick={() => confirm(`Remove ${p.name}?`) && remove.mutate({ id: p.id })}
                  className="rounded p-1 text-muted opacity-0 hover:text-red-700 group-hover:opacity-100"
                  aria-label="Remove contact"
                >
                  <Trash2 className="size-4" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Add contact"
        footer={
          <Button
            loading={add.isPending}
            disabled={!form.name.trim()}
            onClick={() =>
              add.mutate({ companyId, name: form.name, email: form.email || null, title: form.title || null, role: form.role || null })
            }
          >
            Add
          </Button>
        }
      >
        <div className="space-y-3">
          <Field label="Name">
            <Input autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="Email">
            <Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </Field>
          <Field label="Title">
            <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          </Field>
          <Field label="Role">
            <Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              <option value="">User</option>
              <option value="champion">Champion</option>
              <option value="decision_maker">Decision maker</option>
            </Select>
          </Field>
        </div>
      </Modal>
    </Card>
  );
}

function CompanyTasks({ companyId }: { companyId: string }) {
  const [status, setStatus] = useState<"open" | "done" | "all">("open");
  const tasks = trpc.tasks.list.useQuery({ companyId, status });
  return (
    <Card
      title={
        <Select className="h-8 w-28 text-xs" value={status} onChange={(e) => setStatus(e.target.value as typeof status)} aria-label="Status">
          <option value="open">Open</option>
          <option value="done">Done</option>
          <option value="all">All</option>
        </Select>
      }
      action={<NewTaskButton companyId={companyId} />}
    >
      {tasks.data ? <TaskRows tasks={tasks.data} showCompany={false} /> : <Loading />}
    </Card>
  );
}
