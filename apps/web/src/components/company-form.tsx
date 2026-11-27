"use client";

import { useState } from "react";
import { parseMoneyToCents } from "@tendril/core";
import { trpc, type RouterOutputs } from "@/lib/trpc";
import { useErrorToast, useToast } from "./toast";
import { Button, ErrorBox, Field, Input, Modal, Select } from "./ui";

type Company = RouterOutputs["companies"]["get"];

export function CompanyFormModal({
  open,
  onClose,
  company,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  company?: Company;
  onSaved?: (id: string) => void;
}) {
  const utils = trpc.useUtils();
  const toast = useToast();
  const onError = useErrorToast();
  const users = trpc.users.list.useQuery().data ?? [];
  const customFields = (trpc.settings.customFields.useQuery().data ?? []).filter((f) => f.entity === "company");
  const [form, setForm] = useState(() => ({
    name: company?.name ?? "",
    domain: company?.domain ?? "",
    externalId: company?.externalId ?? "",
    ownerId: company?.ownerId ?? "",
    status: company?.status ?? "active",
    plan: company?.plan ?? "",
    seats: company?.seats?.toString() ?? "",
    mrr: company ? (company.mrrCents / 100).toString() : "",
    startDate: company?.startDate ?? "",
    renewalDate: company?.renewalDate ?? "",
    nps: company?.nps?.toString() ?? "",
    openTickets: company?.openTickets?.toString() ?? "",
    paymentStatus: company?.paymentStatus ?? "unknown",
    custom: Object.fromEntries(customFields.map((f) => [f.key, String(company?.custom?.[f.key] ?? "")])) as Record<string, string>,
  }));
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  const done = async (id: string) => {
    await utils.companies.invalidate();
    await utils.dashboard.invalidate();
    toast(company ? "Company updated" : "Company created");
    onSaved?.(id);
    onClose();
  };
  const create = trpc.companies.create.useMutation({ onSuccess: (c) => done(c.id), onError });
  const update = trpc.companies.update.useMutation({ onSuccess: (c) => done(c.id), onError });
  const [error, setError] = useState<string | null>(null);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const mrrCents = form.mrr.trim() ? parseMoneyToCents(form.mrr) : 0;
    if (mrrCents === null) return setError("MRR must be a number");
    const num = (v: string) => (v.trim() === "" ? null : Number(v));
    const custom: Record<string, unknown> = {};
    for (const f of customFields) {
      const v = form.custom[f.key] ?? "";
      custom[f.key] = f.type === "number" ? num(v) : v || null;
    }
    const data = {
      name: form.name,
      domain: form.domain || null,
      externalId: form.externalId || null,
      ownerId: form.ownerId || null,
      status: form.status as "trial" | "active" | "churned",
      plan: form.plan || null,
      seats: num(form.seats),
      mrrCents,
      startDate: form.startDate || null,
      renewalDate: form.renewalDate || null,
      nps: num(form.nps),
      openTickets: num(form.openTickets),
      paymentStatus: form.paymentStatus as "ok" | "overdue" | "failed" | "unknown",
      custom,
    };
    if (company) update.mutate({ id: company.id, patch: data });
    else create.mutate(data);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title={company ? `Edit ${company.name}` : "New company"}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="company-form" loading={create.isPending || update.isPending}>
            {company ? "Save" : "Create company"}
          </Button>
        </>
      }
    >
      <form id="company-form" onSubmit={submit} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Field label="Name">
            <Input required value={form.name} onChange={set("name")} autoFocus />
          </Field>
        </div>
        <Field label="Domain">
          <Input value={form.domain} onChange={set("domain")} placeholder="acme.com" />
        </Field>
        <Field label="Account ID" hint="your product's id, for tracking">
          <Input value={form.externalId} onChange={set("externalId")} placeholder="acct_123" />
        </Field>
        <Field label="Owner">
          <Select value={form.ownerId} onChange={set("ownerId")}>
            <option value="">Unassigned</option>
            {users
              .filter((u) => u.active)
              .map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
          </Select>
        </Field>
        <Field label="Status">
          <Select value={form.status} onChange={set("status")}>
            <option value="trial">Trial</option>
            <option value="active">Active</option>
            <option value="churned">Churned</option>
          </Select>
        </Field>
        <Field label="Plan">
          <Input value={form.plan} onChange={set("plan")} />
        </Field>
        <Field label="Seats">
          <Input type="number" min={0} value={form.seats} onChange={set("seats")} />
        </Field>
        <Field label="MRR" hint="monthly, in dollars">
          <Input inputMode="decimal" value={form.mrr} onChange={set("mrr")} placeholder="0" />
        </Field>
        <Field label="Payment status">
          <Select value={form.paymentStatus} onChange={set("paymentStatus")}>
            <option value="unknown">Unknown</option>
            <option value="ok">OK</option>
            <option value="overdue">Overdue</option>
            <option value="failed">Failed</option>
          </Select>
        </Field>
        <Field label="Start date">
          <Input type="date" value={form.startDate} onChange={set("startDate")} />
        </Field>
        <Field label="Renewal date">
          <Input type="date" value={form.renewalDate} onChange={set("renewalDate")} />
        </Field>
        <Field label="NPS" hint="latest response, 0–10">
          <Input type="number" min={0} max={10} value={form.nps} onChange={set("nps")} />
        </Field>
        <Field label="Open support tickets">
          <Input type="number" min={0} value={form.openTickets} onChange={set("openTickets")} />
        </Field>
        {customFields.map((f) => (
          <Field key={f.id} label={f.label}>
            {f.type === "select" ? (
              <Select
                value={form.custom[f.key] ?? ""}
                onChange={(e) => setForm((s) => ({ ...s, custom: { ...s.custom, [f.key]: e.target.value } }))}
              >
                <option value="">—</option>
                {(f.options ?? []).map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </Select>
            ) : (
              <Input
                type={f.type === "number" ? "number" : f.type === "date" ? "date" : "text"}
                value={form.custom[f.key] ?? ""}
                onChange={(e) => setForm((s) => ({ ...s, custom: { ...s.custom, [f.key]: e.target.value } }))}
              />
            )}
          </Field>
        ))}
        {error && (
          <div className="sm:col-span-2">
            <ErrorBox error={{ message: error }} />
          </div>
        )}
      </form>
    </Modal>
  );
}
