"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { Card, cn, Empty, HealthBadge, Loading, PageHeader, Select, Stat, Td, Th } from "@/components/ui";
import { arr, daysUntil, formatDate, formatMoney, relativeDays } from "@/lib/format";
import { trpc } from "@/lib/trpc";

export default function RenewalsPage() {
  const [days, setDays] = useState(120);
  const q = trpc.companies.renewals.useQuery({ days });

  const months = useMemo(() => {
    const groups = new Map<string, NonNullable<typeof q.data>>();
    for (const c of q.data ?? []) {
      const key = c.renewalDate!.slice(0, 7);
      groups.set(key, [...(groups.get(key) ?? []), c]);
    }
    return [...groups.entries()];
  }, [q.data]);

  const total = (q.data ?? []).reduce((s, c) => s + c.mrrCents, 0);
  const atRisk = (q.data ?? []).filter((c) => c.healthBand === "red" || c.healthBand === "amber");
  const atRiskMrr = atRisk.reduce((s, c) => s + c.mrrCents, 0);

  return (
    <>
      <PageHeader
        title="Renewals"
        description="Upcoming renewals grouped by month."
        actions={
          <Select className="w-40" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Window">
            <option value={30}>Next 30 days</option>
            <option value={90}>Next 90 days</option>
            <option value={120}>Next 120 days</option>
            <option value={180}>Next 6 months</option>
            <option value={365}>Next 12 months</option>
          </Select>
        }
      />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3">
        <Stat label="Renewing ARR" value={formatMoney(total * 12, "USD", { compact: true })} sub={`${q.data?.length ?? 0} companies`} />
        <Stat
          label="Renewing ARR not green"
          value={formatMoney(atRiskMrr * 12, "USD", { compact: true })}
          sub={`${atRisk.length} companies need attention`}
          tone={atRiskMrr > 0 ? "bad" : undefined}
        />
        <Stat
          label="Next renewal"
          value={q.data?.[0] ? formatDate(q.data[0].renewalDate) : "—"}
          sub={q.data?.[0]?.name}
        />
      </div>
      {!q.data ? (
        <Loading />
      ) : q.data.length === 0 ? (
        <Card>
          <Empty title="No renewals in this window">Set renewal dates on companies to see them here.</Empty>
        </Card>
      ) : (
        <div className="space-y-4">
          {months.map(([month, list]) => (
            <Card
              key={month}
              title={
                <span>
                  {new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })}
                  <span className="ml-2 font-normal text-muted">
                    {list.length} · {formatMoney(list.reduce((s, c) => s + c.mrrCents, 0) * 12, "USD", { compact: true })} ARR
                  </span>
                </span>
              }
            >
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead className="border-b border-line">
                    <tr>
                      <Th>Company</Th>
                      <Th>Date</Th>
                      <Th className="text-right">ARR</Th>
                      <Th>Health</Th>
                      <Th>Owner</Th>
                      <Th>Last touch</Th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {list.map((c) => {
                      const d = daysUntil(c.renewalDate)!;
                      return (
                        <tr key={c.id} className="hover:bg-canvas/60">
                          <Td>
                            <Link href={`/companies/${c.id}`} className="font-medium hover:underline">
                              {c.name}
                            </Link>
                          </Td>
                          <Td className={cn(d <= 30 ? "font-medium text-amber-800" : "text-muted")}>
                            {formatDate(c.renewalDate)} <span className="text-xs">({d}d)</span>
                          </Td>
                          <Td className="tabular text-right">{arr(c.mrrCents, c.currency)}</Td>
                          <Td>
                            <HealthBadge score={c.healthScore} band={c.healthBand} />
                          </Td>
                          <Td className="text-muted">{c.ownerName ?? "Unassigned"}</Td>
                          <Td className="text-muted">{relativeDays(c.lastActivityAt)}</Td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
