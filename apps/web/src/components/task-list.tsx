"use client";

import { Check, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { trpc, type RouterOutputs } from "@/lib/trpc";
import { formatDate } from "@/lib/format";
import { useCan, useMe } from "./session";
import { useErrorToast } from "./toast";
import { Button, cn, Empty, Field, Input, Modal, Select, Textarea } from "./ui";

type Task = RouterOutputs["tasks"]["list"][number];

export function TaskRows({ tasks, showCompany = true }: { tasks: Task[]; showCompany?: boolean }) {
  const utils = trpc.useUtils();
  const can = useCan();
  const onError = useErrorToast();
  const update = trpc.tasks.update.useMutation({
    onSuccess: () => {
      utils.tasks.invalidate();
      utils.dashboard.invalidate();
    },
    onError,
  });
  const remove = trpc.tasks.delete.useMutation({ onSuccess: () => utils.tasks.invalidate(), onError });
  const today = new Date().toISOString().slice(0, 10);
  if (tasks.length === 0) return <Empty title="No tasks here" />;
  return (
    <ul className="divide-y divide-line">
      {tasks.map((t) => {
        const done = t.status === "done";
        const overdue = !done && t.dueDate && t.dueDate < today;
        return (
          <li key={t.id} className="group flex items-start gap-3 px-4 py-3">
            <button
              disabled={!can.write}
              onClick={() => update.mutate({ id: t.id, patch: { status: done ? "open" : "done" } })}
              className={cn(
                "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md border",
                done ? "border-leaf-600 bg-leaf-600 text-white" : "border-line hover:border-leaf-500",
              )}
              aria-label={done ? "Mark as open" : "Mark as done"}
            >
              {done && <Check className="size-3.5" />}
            </button>
            <div className="min-w-0 flex-1">
              <div className={cn("text-sm", done && "text-muted line-through")}>{t.title}</div>
              {t.description && <div className="mt-0.5 text-xs text-muted">{t.description}</div>}
              <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted">
                {showCompany && t.companyName && t.companyId && (
                  <Link href={`/companies/${t.companyId}`} className="font-medium text-ink hover:underline">
                    {t.companyName}
                  </Link>
                )}
                {t.dueDate && <span className={cn(overdue && "font-medium text-red-700")}>Due {formatDate(t.dueDate)}</span>}
                <span>{t.assigneeName ?? "Unassigned"}</span>
                {t.playbookRunId && <span className="text-leaf-700">From playbook</span>}
              </div>
            </div>
            {can.write && (
              <button
                onClick={() => remove.mutate({ id: t.id })}
                className="rounded p-1 text-muted opacity-0 hover:bg-canvas hover:text-red-700 group-hover:opacity-100"
                aria-label="Delete task"
              >
                <Trash2 className="size-4" />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function NewTaskButton({ companyId }: { companyId?: string }) {
  const me = useMe();
  const utils = trpc.useUtils();
  const onError = useErrorToast();
  const [open, setOpen] = useState(false);
  const users = trpc.users.list.useQuery().data ?? [];
  const companies = trpc.companies.list.useQuery({ pageSize: 500, sort: "name" }, { enabled: open && !companyId });
  const [form, setForm] = useState({ title: "", description: "", dueDate: "", assigneeId: me.id, companyId: companyId ?? "" });
  const create = trpc.tasks.create.useMutation({
    onSuccess: () => {
      utils.tasks.invalidate();
      utils.dashboard.invalidate();
      setOpen(false);
      setForm((f) => ({ ...f, title: "", description: "", dueDate: "" }));
    },
    onError,
  });
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        <Plus className="size-3.5" /> Task
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="New task"
        footer={
          <Button
            loading={create.isPending}
            disabled={!form.title.trim()}
            onClick={() =>
              create.mutate({
                title: form.title,
                description: form.description || null,
                dueDate: form.dueDate || null,
                assigneeId: form.assigneeId || null,
                companyId: form.companyId || null,
              })
            }
          >
            Create task
          </Button>
        }
      >
        <div className="space-y-3">
          <Field label="Title">
            <Input autoFocus value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          </Field>
          <Field label="Details">
            <Textarea rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Due">
              <Input type="date" value={form.dueDate} onChange={(e) => setForm({ ...form, dueDate: e.target.value })} />
            </Field>
            <Field label="Assignee">
              <Select value={form.assigneeId} onChange={(e) => setForm({ ...form, assigneeId: e.target.value })}>
                <option value="">Unassigned</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          {!companyId && (
            <Field label="Company">
              <Select value={form.companyId} onChange={(e) => setForm({ ...form, companyId: e.target.value })}>
                <option value="">None</option>
                {companies.data?.rows.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>
      </Modal>
    </>
  );
}
