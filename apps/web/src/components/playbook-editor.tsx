"use client";

import { Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { TRIGGER_LABELS, type PlaybookStep, type PlaybookTrigger, type PlaybookTriggerType } from "@tendril/core";
import { trpc, type RouterOutputs } from "@/lib/trpc";
import { useCan } from "./session";
import { useErrorToast, useToast } from "./toast";
import { Button, Card, Field, Input, Select, Textarea } from "./ui";

type Playbook = RouterOutputs["playbooks"]["get"];

const DEFAULT_TRIGGERS: Record<PlaybookTriggerType, PlaybookTrigger> = {
  health_below: { type: "health_below", threshold: 40 },
  health_dropped: { type: "health_dropped", points: 20, withinDays: 14 },
  renewal_within: { type: "renewal_within", days: 90 },
  no_activity: { type: "no_activity", days: 30 },
  usage_drop: { type: "usage_drop", percent: 40 },
  new_customer: { type: "new_customer", withinDays: 7 },
  payment_issue: { type: "payment_issue" },
};

function NumberParam({ label, value, onChange, suffix }: { label: string; value: number; onChange: (n: number) => void; suffix: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm text-muted">{label}</span>
      <Input type="number" min={1} className="w-20" value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <span className="text-sm text-muted">{suffix}</span>
    </div>
  );
}

function TriggerParams({ t, onChange }: { t: PlaybookTrigger; onChange: (t: PlaybookTrigger) => void }) {
  switch (t.type) {
    case "health_below":
      return <NumberParam label="Score below" value={t.threshold} onChange={(threshold) => onChange({ ...t, threshold })} suffix="out of 100" />;
    case "health_dropped":
      return (
        <div className="flex flex-wrap gap-4">
          <NumberParam label="Drops by" value={t.points} onChange={(points) => onChange({ ...t, points })} suffix="points" />
          <NumberParam label="within" value={t.withinDays} onChange={(withinDays) => onChange({ ...t, withinDays })} suffix="days" />
        </div>
      );
    case "renewal_within":
      return <NumberParam label="Renewal within" value={t.days} onChange={(days) => onChange({ ...t, days })} suffix="days" />;
    case "no_activity":
      return <NumberParam label="No CSM activity for" value={t.days} onChange={(days) => onChange({ ...t, days })} suffix="days" />;
    case "usage_drop":
      return <NumberParam label="Usage down at least" value={t.percent} onChange={(percent) => onChange({ ...t, percent })} suffix="% vs previous 30 days" />;
    case "new_customer":
      return <NumberParam label="Started within the last" value={t.withinDays} onChange={(withinDays) => onChange({ ...t, withinDays })} suffix="days" />;
    case "payment_issue":
      return <p className="text-sm text-muted">Fires when payment status is overdue or failed (e.g. from Stripe).</p>;
  }
}

export function PlaybookEditor({ playbook }: { playbook?: Playbook }) {
  const router = useRouter();
  const can = useCan();
  const toast = useToast();
  const onError = useErrorToast();
  const utils = trpc.useUtils();
  const users = trpc.users.list.useQuery().data ?? [];
  const [name, setName] = useState(playbook?.name ?? "");
  const [description, setDescription] = useState(playbook?.description ?? "");
  const [enabled, setEnabled] = useState(playbook?.enabled ?? true);
  const [trigger, setTrigger] = useState<PlaybookTrigger>(playbook?.trigger ?? DEFAULT_TRIGGERS.health_below);
  const [steps, setSteps] = useState<PlaybookStep[]>(
    playbook?.steps ?? [{ title: "Reach out to {{company}}", dueInDays: 2, assignee: "owner" }],
  );
  const [cooldownDays, setCooldown] = useState(playbook?.cooldownDays ?? 30);
  const [notifySlack, setNotifySlack] = useState(playbook?.notifySlack ?? false);
  const preview = trpc.playbooks.preview.useQuery({ trigger });

  const saved = async (id: string) => {
    await utils.playbooks.invalidate();
    toast("Playbook saved");
    router.push(`/playbooks/${id}`);
  };
  const create = trpc.playbooks.create.useMutation({ onSuccess: (p) => saved(p.id), onError });
  const update = trpc.playbooks.update.useMutation({ onSuccess: (p) => saved(p.id), onError });
  const runNow = trpc.playbooks.runNow.useMutation({
    onSuccess: (r) => {
      utils.playbooks.invalidate();
      utils.tasks.invalidate();
      toast(r.started ? `Started for ${r.started} compan${r.started === 1 ? "y" : "ies"}` : "No new matches (or all in cooldown)");
    },
    onError,
  });
  const del = trpc.playbooks.delete.useMutation({
    onSuccess: () => {
      utils.playbooks.invalidate();
      router.replace("/playbooks");
    },
    onError,
  });

  const data = { name, description: description || null, enabled, trigger, steps, cooldownDays, notifySlack };
  const disabled = !can.admin;

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div className="space-y-4 lg:col-span-2">
        <Card title="Basics">
          <fieldset disabled={disabled} className="space-y-3 p-4">
            <Field label="Name">
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Rescue at-risk accounts" />
            </Field>
            <Field label="Description">
              <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
            </Field>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} className="accent-leaf-600" />
              Enabled
            </label>
          </fieldset>
        </Card>
        <Card title="When">
          <fieldset disabled={disabled} className="space-y-3 p-4">
            <Select value={trigger.type} onChange={(e) => setTrigger(DEFAULT_TRIGGERS[e.target.value as PlaybookTriggerType])}>
              {Object.entries(TRIGGER_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
            <TriggerParams t={trigger} onChange={setTrigger} />
            <NumberParam label="Don't repeat for the same company for" value={cooldownDays} onChange={setCooldown} suffix="days" />
          </fieldset>
        </Card>
        <Card title="Then create these tasks">
          <fieldset disabled={disabled} className="divide-y divide-line">
            {steps.map((s, i) => (
              <div key={i} className="grid gap-2 p-4 sm:grid-cols-[minmax(0,1fr)_auto_auto_auto]">
                <div className="space-y-2">
                  <Input value={s.title} onChange={(e) => setSteps(steps.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} aria-label="Task title" />
                  <Input
                    value={s.description ?? ""}
                    placeholder="Details (optional)"
                    onChange={(e) => setSteps(steps.map((x, j) => (j === i ? { ...x, description: e.target.value || undefined } : x)))}
                    aria-label="Task details"
                  />
                </div>
                <div className="flex items-start gap-1.5">
                  <span className="pt-2 text-xs text-muted">due in</span>
                  <Input
                    type="number"
                    min={0}
                    className="w-16"
                    value={s.dueInDays}
                    onChange={(e) => setSteps(steps.map((x, j) => (j === i ? { ...x, dueInDays: Number(e.target.value) } : x)))}
                    aria-label="Due in days"
                  />
                  <span className="pt-2 text-xs text-muted">days</span>
                </div>
                <Select
                  className="w-44"
                  value={s.assignee}
                  onChange={(e) => setSteps(steps.map((x, j) => (j === i ? { ...x, assignee: e.target.value } : x)))}
                  aria-label="Assignee"
                >
                  <option value="owner">Company owner</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </Select>
                <button
                  type="button"
                  onClick={() => setSteps(steps.filter((_, j) => j !== i))}
                  disabled={steps.length === 1}
                  className="h-9 rounded px-2 text-muted hover:text-red-700 disabled:opacity-30"
                  aria-label="Remove step"
                >
                  <Trash2 className="size-4" />
                </button>
              </div>
            ))}
            <div className="flex flex-wrap items-center justify-between gap-2 p-3">
              <Button variant="ghost" size="sm" onClick={() => setSteps([...steps, { title: "", dueInDays: 7, assignee: "owner" }])}>
                <Plus className="size-3.5" /> Add task
              </Button>
              <span className="text-xs text-muted">
                Use <code className="rounded bg-canvas px-1">{"{{company}}"}</code> for the company name.
              </span>
            </div>
            <label className="flex items-center gap-2 p-4 text-sm">
              <input type="checkbox" checked={notifySlack} onChange={(e) => setNotifySlack(e.target.checked)} className="accent-leaf-600" />
              Also post to Slack when this playbook starts
            </label>
          </fieldset>
        </Card>
        {can.admin && (
          <div className="flex flex-wrap gap-2">
            <Button
              loading={create.isPending || update.isPending}
              disabled={!name.trim() || steps.some((s) => !s.title.trim())}
              onClick={() => (playbook ? update.mutate({ id: playbook.id, data }) : create.mutate(data))}
            >
              {playbook ? "Save changes" : "Create playbook"}
            </Button>
            {playbook && (
              <>
                <Button variant="secondary" loading={runNow.isPending} onClick={() => runNow.mutate({ id: playbook.id })}>
                  Run now
                </Button>
                <Button variant="danger" onClick={() => confirm("Delete this playbook?") && del.mutate({ id: playbook.id })}>
                  Delete
                </Button>
              </>
            )}
          </div>
        )}
      </div>
      <div className="space-y-4">
        <Card title={`Matches right now${preview.data ? ` (${preview.data.length})` : ""}`}>
          {!preview.data ? (
            <div className="p-4 text-sm text-muted">Checking…</div>
          ) : preview.data.length === 0 ? (
            <div className="p-4 text-sm text-muted">No companies match this trigger today.</div>
          ) : (
            <ul className="max-h-80 divide-y divide-line overflow-y-auto">
              {preview.data.map((m) => (
                <li key={m.id} className="px-4 py-2">
                  <div className="text-sm font-medium">{m.name}</div>
                  <div className="text-xs text-muted">{m.reason}</div>
                </li>
              ))}
            </ul>
          )}
          <p className="border-t border-line px-4 py-2 text-xs text-muted">Companies already handled within the cooldown are skipped when it runs.</p>
        </Card>
        {playbook && (
          <Card title="Recent runs">
            {playbook.recentRuns.length === 0 ? (
              <div className="p-4 text-sm text-muted">Hasn’t run yet.</div>
            ) : (
              <ul className="max-h-96 divide-y divide-line overflow-y-auto">
                {playbook.recentRuns.map((r) => (
                  <li key={r.id} className="px-4 py-2">
                    <a href={`/companies/${r.companyId}`} className="text-sm font-medium hover:underline">
                      {r.companyName}
                    </a>
                    <div className="text-xs text-muted">
                      {new Date(r.triggeredAt).toLocaleString()} · {r.reason}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        )}
      </div>
    </div>
  );
}
