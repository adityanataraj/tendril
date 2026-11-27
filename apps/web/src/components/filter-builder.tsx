"use client";

import { Plus, X } from "lucide-react";
import { COMPANY_FIELDS, OP_LABELS, opsForType, type FieldDef, type FieldType, type FilterOp, type SegmentFilter } from "@tendril/core";
import { trpc } from "@/lib/trpc";
import { Button, Input, Select } from "./ui";

const NO_VALUE: FilterOp[] = ["is_empty", "not_empty"];
const DAY_OPS: FilterOp[] = ["within_next_days", "within_last_days", "older_than_days"];

export function useFieldDefs(): FieldDef[] {
  const custom = trpc.settings.customFields.useQuery();
  const extra: FieldDef[] = (custom.data ?? [])
    .filter((f) => f.entity === "company")
    .map((f) => ({
      key: `custom.${f.key}`,
      label: f.label,
      type: (f.type === "number" ? "number" : f.type === "date" ? "date" : f.type === "select" ? "enum" : "text") as FieldType,
      options: f.options ?? undefined,
    }));
  return [...COMPANY_FIELDS, ...extra];
}

export function describeFilter(f: SegmentFilter, defs: FieldDef[], users: { id: string; name: string }[]) {
  const def = defs.find((d) => d.key === f.field);
  const label = def?.label ?? f.field;
  if (NO_VALUE.includes(f.op)) return `${label} ${OP_LABELS[f.op]}`;
  if (DAY_OPS.includes(f.op)) {
    const n = f.value;
    return f.op === "within_next_days" ? `${label} in next ${n}d` : f.op === "within_last_days" ? `${label} in last ${n}d` : `${label} > ${n}d ago`;
  }
  const show = (v: unknown) => (def?.type === "user" ? users.find((u) => u.id === v)?.name ?? "?" : def?.type === "money" ? `$${v}` : String(v));
  const value = Array.isArray(f.value) ? f.value.map(show).join(", ") : show(f.value);
  return `${label} ${OP_LABELS[f.op]} ${value}`;
}

export function FilterBuilder({ value, onChange }: { value: SegmentFilter[]; onChange: (v: SegmentFilter[]) => void }) {
  const defs = useFieldDefs();
  const users = trpc.users.list.useQuery().data ?? [];

  const update = (i: number, patch: Partial<SegmentFilter>) => onChange(value.map((f, j) => (j === i ? { ...f, ...patch } : f)));

  return (
    <div className="space-y-2">
      {value.map((f, i) => {
        const def = defs.find((d) => d.key === f.field) ?? defs[0];
        const ops = opsForType(def.type);
        return (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <Select
              className="w-44"
              value={f.field}
              aria-label="Field"
              onChange={(e) => {
                const nd = defs.find((d) => d.key === e.target.value)!;
                const op = opsForType(nd.type)[0];
                onChange(value.map((x, j) => (j === i ? { field: nd.key, op, value: defaultValue(nd, op) } : x)));
              }}
            >
              {defs.map((d) => (
                <option key={d.key} value={d.key}>
                  {d.label}
                </option>
              ))}
            </Select>
            <Select
              className="w-48"
              value={f.op}
              aria-label="Condition"
              onChange={(e) => {
                const op = e.target.value as FilterOp;
                update(i, { op, value: defaultValue(def, op, f.value) });
              }}
            >
              {ops.map((o) => (
                <option key={o} value={o}>
                  {OP_LABELS[o]}
                </option>
              ))}
            </Select>
            <ValueInput def={def} filter={f} users={users} onChange={(v) => update(i, { value: v })} />
            <button
              onClick={() => onChange(value.filter((_, j) => j !== i))}
              className="rounded p-1.5 text-muted hover:bg-canvas hover:text-ink"
              aria-label="Remove filter"
            >
              <X className="size-4" />
            </button>
          </div>
        );
      })}
      <Button
        variant="ghost"
        size="sm"
        onClick={() => onChange([...value, { field: "healthBand", op: "eq", value: "red" }])}
      >
        <Plus className="size-3.5" /> Add filter
      </Button>
    </div>
  );
}

function defaultValue(def: FieldDef, op: FilterOp, current?: SegmentFilter["value"]): SegmentFilter["value"] {
  if (NO_VALUE.includes(op)) return undefined;
  if (DAY_OPS.includes(op)) return typeof current === "number" ? current : 30;
  if (op === "in") return [];
  if (def.type === "enum") return def.options?.[0] ?? "";
  if (def.type === "number" || def.type === "money") return typeof current === "number" ? current : 0;
  return typeof current === "string" ? current : "";
}

function ValueInput({
  def,
  filter,
  users,
  onChange,
}: {
  def: FieldDef;
  filter: SegmentFilter;
  users: { id: string; name: string }[];
  onChange: (v: SegmentFilter["value"]) => void;
}) {
  if (NO_VALUE.includes(filter.op)) return null;
  if (DAY_OPS.includes(filter.op)) {
    return (
      <div className="flex items-center gap-1.5">
        <Input type="number" min={0} className="w-20" value={Number(filter.value ?? 0)} onChange={(e) => onChange(Number(e.target.value))} aria-label="Days" />
        <span className="text-sm text-muted">days</span>
      </div>
    );
  }
  const options =
    def.type === "user" ? users.map((u) => ({ value: u.id, label: u.name })) : (def.options ?? []).map((o) => ({ value: o, label: o }));
  if (filter.op === "in") {
    const selected = Array.isArray(filter.value) ? filter.value : [];
    return (
      <div className="flex flex-wrap gap-1">
        {options.map((o) => {
          const on = selected.includes(o.value);
          return (
            <button
              key={o.value}
              onClick={() => onChange(on ? selected.filter((s) => s !== o.value) : [...selected, o.value])}
              className={`rounded-md border px-2 py-1 text-xs ${on ? "border-leaf-500 bg-leaf-50 text-leaf-900" : "border-line text-muted"}`}
            >
              {o.label}
            </button>
          );
        })}
      </div>
    );
  }
  if (def.type === "enum" || def.type === "user") {
    return (
      <Select className="w-44" value={String(filter.value ?? "")} onChange={(e) => onChange(e.target.value)} aria-label="Value">
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
    );
  }
  if (def.type === "number" || def.type === "money") {
    return (
      <div className="flex items-center gap-1.5">
        {def.type === "money" && <span className="text-sm text-muted">$</span>}
        <Input type="number" className="w-28" value={Number(filter.value ?? 0)} onChange={(e) => onChange(Number(e.target.value))} aria-label="Value" />
        {def.type === "money" && <span className="text-xs text-muted">/mo</span>}
      </div>
    );
  }
  return <Input className="w-44" value={String(filter.value ?? "")} onChange={(e) => onChange(e.target.value)} aria-label="Value" />;
}
