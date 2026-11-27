"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { describeTrigger } from "@tendril/core";
import { useCan } from "@/components/session";
import { Badge, Card, Empty, Loading, PageHeader } from "@/components/ui";
import { formatDate } from "@/lib/format";
import { trpc } from "@/lib/trpc";

export default function PlaybooksPage() {
  const can = useCan();
  const q = trpc.playbooks.list.useQuery();
  return (
    <>
      <PageHeader
        title="Playbooks"
        description="When a trigger matches a company, Tendril creates the playbook’s tasks for its owner. Checked every hour."
        actions={
          can.admin && (
            <Link href="/playbooks/new" className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-leaf-600 px-3.5 text-sm font-medium text-white hover:bg-leaf-700">
              <Plus className="size-4" /> New playbook
            </Link>
          )
        }
      />
      {!q.data ? (
        <Loading />
      ) : q.data.length === 0 ? (
        <Card>
          <Empty title="No playbooks yet">Create one to turn health drops, renewals and new customers into tasks automatically.</Empty>
        </Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {q.data.map((p) => (
            <Link key={p.id} href={`/playbooks/${p.id}`} className="rounded-xl border border-line bg-white p-4 hover:border-leaf-500/50 hover:shadow-sm">
              <div className="flex items-start justify-between gap-2">
                <div className="font-medium">{p.name}</div>
                <Badge tone={p.enabled ? "green" : "neutral"}>{p.enabled ? "On" : "Off"}</Badge>
              </div>
              {p.description && <p className="mt-1 text-sm text-muted">{p.description}</p>}
              <div className="mt-3 text-sm">
                <span className="text-muted">When </span>
                {describeTrigger(p.trigger).toLowerCase()}
              </div>
              <div className="mt-0.5 text-sm">
                <span className="text-muted">Then </span>
                create {p.steps.length} task{p.steps.length === 1 ? "" : "s"}
                {p.notifySlack && " and notify Slack"}
              </div>
              <div className="mt-3 text-xs text-muted">
                {p.runs} run{p.runs === 1 ? "" : "s"}
                {p.lastRunAt && ` · last ${formatDate(p.lastRunAt)}`} · cooldown {p.cooldownDays} days
              </div>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
