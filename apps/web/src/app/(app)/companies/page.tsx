"use client";

import { ArrowDown, ArrowUp, Download, Filter, Plus, Save, Search, Trash2, Upload } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import type { SegmentFilter } from "@tendril/core";
import { CompanyFormModal } from "@/components/company-form";
import { describeFilter, FilterBuilder, useFieldDefs } from "@/components/filter-builder";
import { ImportModal } from "@/components/import-modal";
import { useCan } from "@/components/session";
import { useErrorToast, useToast } from "@/components/toast";
import { Badge, Button, Card, cn, Empty, HealthBadge, Input, Loading, Modal, PageHeader, Td, Th } from "@/components/ui";
import { arr, formatDate, formatMoney, relativeDays } from "@/lib/format";
import { trpc, type RouterInputs } from "@/lib/trpc";

type Sort = NonNullable<RouterInputs["companies"]["list"]["sort"]>;
const PAGE_SIZE = 50;

const COLUMNS: { key: string; label: string; sort?: Sort; className?: string }[] = [
  { key: "name", label: "Company", sort: "name" },
  { key: "health", label: "Health", sort: "healthScore" },
  { key: "arr", label: "ARR", sort: "mrrCents", className: "text-right" },
  { key: "plan", label: "Plan" },
  { key: "owner", label: "Owner" },
  { key: "renewal", label: "Renewal", sort: "renewalDate" },
  { key: "activity", label: "Last touch", sort: "lastActivityAt" },
  { key: "status", label: "Status" },
];

function CompaniesView() {
  const router = useRouter();
  const params = useSearchParams();
  const can = useCan();
  const toast = useToast();
  const onError = useErrorToast();
  const utils = trpc.useUtils();
  const defs = useFieldDefs();
  const users = trpc.users.list.useQuery().data ?? [];
  const segments = trpc.segments.list.useQuery();

  const initialFilters = useMemo<SegmentFilter[]>(() => {
    const h = params.get("health");
    return h ? [{ field: "healthBand", op: "eq", value: h }] : [];
  }, [params]);
  const [filters, setFilters] = useState<SegmentFilter[]>(initialFilters);
  const [segmentId, setSegmentId] = useState<string | null>(params.get("segment"));
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [sort, setSort] = useState<Sort>("name");
  const [dir, setDir] = useState<"asc" | "desc">("asc");
  const [page, setPage] = useState(1);
  const [showFilters, setShowFilters] = useState(initialFilters.length > 0);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [segmentName, setSegmentName] = useState("");

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 250);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => setPage(1), [debouncedQ, filters, sort, dir]);
  useEffect(() => {
    if (!segmentId || !segments.data) return;
    const s = segments.data.find((x) => x.id === segmentId);
    if (s) {
      setFilters(s.filters);
      setShowFilters(false);
    }
  }, [segmentId, segments.data]);

  const list = trpc.companies.list.useQuery(
    { q: debouncedQ || undefined, filters, sort, dir, page, pageSize: PAGE_SIZE },
    { placeholderData: (prev) => prev },
  );
  const saveSegment = trpc.segments.create.useMutation({
    onSuccess: (s) => {
      utils.segments.invalidate();
      setSegmentId(s.id);
      setSaving(false);
      setSegmentName("");
      toast(`Saved segment “${s.name}”`);
    },
    onError,
  });
  const deleteSegment = trpc.segments.delete.useMutation({
    onSuccess: () => {
      utils.segments.invalidate();
      setSegmentId(null);
      setFilters([]);
    },
    onError,
  });

  const toggleSort = (s: Sort) => {
    if (sort === s) setDir(dir === "asc" ? "desc" : "asc");
    else {
      setSort(s);
      setDir(s === "name" || s === "renewalDate" ? "asc" : "desc");
    }
  };
  const exportUrl = `/v1/export/companies.csv?${new URLSearchParams({
    ...(debouncedQ ? { q: debouncedQ } : {}),
    ...(filters.length ? { filters: JSON.stringify(filters) } : {}),
  })}`;
  const activeSegment = segments.data?.find((s) => s.id === segmentId);
  const filtersDirty = activeSegment ? JSON.stringify(activeSegment.filters) !== JSON.stringify(filters) : filters.length > 0;
  const data = list.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <>
      <PageHeader
        title="Companies"
        description={data ? `${data.total} companies · ${formatMoney(data.totalMrrCents * 12, "USD", { compact: true })} ARR` : " "}
        actions={
          <>
            <a href={exportUrl} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-white px-3.5 text-sm font-medium hover:bg-canvas">
              <Download className="size-4" /> Export
            </a>
            {can.write && (
              <>
                <Button variant="secondary" onClick={() => setImporting(true)}>
                  <Upload className="size-4" /> Import
                </Button>
                <Button onClick={() => setCreating(true)}>
                  <Plus className="size-4" /> New company
                </Button>
              </>
            )}
          </>
        }
      />

      {/* Segments */}
      <div className="mb-3 flex flex-wrap items-center gap-1.5">
        <button
          onClick={() => {
            setSegmentId(null);
            setFilters([]);
          }}
          className={cn(
            "rounded-full border px-3 py-1 text-xs font-medium",
            !segmentId && filters.length === 0 ? "border-ink bg-ink text-white" : "border-line bg-white text-muted hover:text-ink",
          )}
        >
          All companies
        </button>
        {segments.data?.map((s) => (
          <button
            key={s.id}
            onClick={() => setSegmentId(s.id)}
            className={cn(
              "rounded-full border px-3 py-1 text-xs font-medium",
              segmentId === s.id ? "border-ink bg-ink text-white" : "border-line bg-white text-muted hover:text-ink",
            )}
          >
            {s.name}
          </button>
        ))}
      </div>

      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
          <div className="relative min-w-52 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted" />
            <Input className="pl-8" placeholder="Search name, domain or account ID" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <Button variant={showFilters ? "secondary" : "ghost"} onClick={() => setShowFilters((s) => !s)}>
            <Filter className="size-4" /> Filters{filters.length > 0 && ` (${filters.length})`}
          </Button>
          {filtersDirty && can.write && (
            <Button variant="ghost" onClick={() => setSaving(true)}>
              <Save className="size-4" /> Save as segment
            </Button>
          )}
          {activeSegment && can.write && (
            <Button variant="ghost" onClick={() => confirm(`Delete segment “${activeSegment.name}”?`) && deleteSegment.mutate({ id: activeSegment.id })}>
              <Trash2 className="size-4" />
            </Button>
          )}
        </div>
        {showFilters ? (
          <div className="border-b border-line bg-canvas/50 p-3">
            <FilterBuilder value={filters} onChange={setFilters} />
          </div>
        ) : (
          filters.length > 0 && (
            <div className="flex flex-wrap gap-1.5 border-b border-line px-3 py-2">
              {filters.map((f, i) => (
                <Badge key={i}>{describeFilter(f, defs, users)}</Badge>
              ))}
            </div>
          )
        )}
        {list.error && <div className="p-4 text-sm text-red-700">{list.error.message}</div>}
        {!data ? (
          <Loading />
        ) : data.rows.length === 0 ? (
          <Empty
            title={filters.length || debouncedQ ? "No companies match" : "No companies yet"}
            action={
              !filters.length && !debouncedQ && can.write ? (
                <div className="flex gap-2">
                  <Button variant="secondary" onClick={() => setImporting(true)}>
                    Import a CSV
                  </Button>
                  <Button onClick={() => setCreating(true)}>Add a company</Button>
                </div>
              ) : undefined
            }
          >
            {filters.length || debouncedQ ? "Try removing a filter." : "Import from a CSV, connect HubSpot, or send events from your product."}
          </Empty>
        ) : (
          <div className={cn("overflow-x-auto", list.isFetching && "opacity-70")}>
            <table className="w-full">
              <thead className="border-b border-line bg-canvas/40">
                <tr>
                  {COLUMNS.map((c) => (
                    <Th key={c.key} className={c.className}>
                      {c.sort ? (
                        <button onClick={() => toggleSort(c.sort!)} className="inline-flex items-center gap-1 hover:text-ink">
                          {c.label}
                          {sort === c.sort && (dir === "asc" ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
                        </button>
                      ) : (
                        c.label
                      )}
                    </Th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {data.rows.map((c) => (
                  <tr key={c.id} className="cursor-pointer hover:bg-canvas/60" onClick={() => router.push(`/companies/${c.id}`)}>
                    <Td>
                      <Link href={`/companies/${c.id}`} className="font-medium hover:underline" onClick={(e) => e.stopPropagation()}>
                        {c.name}
                      </Link>
                      {c.domain && <div className="text-xs text-muted">{c.domain}</div>}
                    </Td>
                    <Td>
                      <HealthBadge score={c.healthScore} band={c.healthBand} />
                    </Td>
                    <Td className="tabular text-right">{c.mrrCents ? arr(c.mrrCents, c.currency) : "—"}</Td>
                    <Td className="text-muted">{c.plan ?? "—"}</Td>
                    <Td className="text-muted">{c.ownerName ?? "Unassigned"}</Td>
                    <Td className="text-muted">{formatDate(c.renewalDate)}</Td>
                    <Td className="text-muted">{relativeDays(c.lastActivityAt)}</Td>
                    <Td>
                      <Badge tone={c.status === "active" ? "green" : c.status === "trial" ? "blue" : "neutral"}>{c.status}</Badge>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && data.total > PAGE_SIZE && (
          <div className="flex items-center justify-between border-t border-line px-3 py-2 text-sm text-muted">
            <span>
              Page {page} of {pages}
            </span>
            <div className="flex gap-1">
              <Button variant="secondary" size="sm" disabled={page === 1} onClick={() => setPage(page - 1)}>
                Previous
              </Button>
              <Button variant="secondary" size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>
                Next
              </Button>
            </div>
          </div>
        )}
      </Card>

      {creating && <CompanyFormModal open onClose={() => setCreating(false)} onSaved={(id) => router.push(`/companies/${id}`)} />}
      <ImportModal open={importing} onClose={() => setImporting(false)} />
      <Modal
        open={saving}
        onClose={() => setSaving(false)}
        title="Save segment"
        footer={
          <>
            <Button variant="secondary" onClick={() => setSaving(false)}>
              Cancel
            </Button>
            <Button
              loading={saveSegment.isPending}
              disabled={!segmentName.trim()}
              onClick={() => saveSegment.mutate({ name: segmentName, filters })}
            >
              Save
            </Button>
          </>
        }
      >
        <Input autoFocus placeholder="e.g. Enterprise renewing this quarter" value={segmentName} onChange={(e) => setSegmentName(e.target.value)} />
        <p className="mt-2 text-xs text-muted">Segments are shared with your whole team.</p>
      </Modal>
    </>
  );
}

export default function CompaniesPage() {
  return (
    <Suspense fallback={<Loading />}>
      <CompaniesView />
    </Suspense>
  );
}
