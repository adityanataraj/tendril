"use client";

import Link from "next/link";
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { pct } from "@tendril/core";
import { useMe } from "@/components/session";
import { Card, Empty, HealthBadge, Loading, PageHeader, Stat, Td, Th } from "@/components/ui";
import { arr, daysUntil, formatMoney } from "@/lib/format";
import { trpc } from "@/lib/trpc";

const BAND_COLORS: Record<string, string> = { green: "#2f9e5f", amber: "#d99a1e", red: "#d64545", unscored: "#c9cfcb" };
const BAND_LABELS: Record<string, string> = { green: "Healthy", amber: "Needs attention", red: "At risk", unscored: "Not scored" };

export default function DashboardPage() {
  const me = useMe();
  const q = trpc.dashboard.overview.useQuery();
  if (q.isLoading || !q.data) return <Loading />;
  const d = q.data;
  const r = d.revenue.retention;
  const movements = d.revenue.movements.map((m) => ({
    month: new Date(`${m.month}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }),
    New: (m.new + m.reactivation) / 100,
    Expansion: m.expansion / 100,
    Contraction: m.contraction / 100,
    Churn: m.churn / 100,
  }));
  const totalCompanies = d.health.reduce((s, h) => s + h.count, 0);

  return (
    <>
      <PageHeader
        title={`Good ${new Date().getHours() < 12 ? "morning" : new Date().getHours() < 18 ? "afternoon" : "evening"}, ${me.name.split(" ")[0]}`}
        description={
          d.myTasks.open > 0 ? (
            <>
              You have{" "}
              <Link href="/tasks" className="font-medium text-leaf-700 hover:underline">
                {d.myTasks.open} open task{d.myTasks.open === 1 ? "" : "s"}
              </Link>
              {d.myTasks.overdue > 0 && <span className="text-red-700">, {d.myTasks.overdue} overdue</span>}.
            </>
          ) : (
            "You're all caught up."
          )
        }
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="ARR" value={formatMoney(d.revenue.arrCents, "USD", { compact: true })} sub={`${d.revenue.payingCustomers} paying customers`} />
        <Stat
          label="Net revenue retention"
          value={pct(r.nrr, 0)}
          sub="Trailing 12 months"
          tone={r.nrr === null ? undefined : r.nrr >= 1 ? "good" : "bad"}
        />
        <Stat label="Gross revenue retention" value={pct(r.grr, 0)} sub={`${r.churnedCompanies} churned in 12 months`} />
        <Stat
          label="ARR at risk"
          value={formatMoney(d.atRiskMrrCents * 12, "USD", { compact: true })}
          sub="Red health score"
          tone={d.atRiskMrrCents > 0 ? "bad" : undefined}
        />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card title="MRR movements" className="lg:col-span-2">
          <div className="h-64 p-3">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={movements} stackOffset="sign" margin={{ left: 8, right: 8, top: 8 }}>
                <CartesianGrid vertical={false} stroke="#eef1ef" />
                <XAxis dataKey="month" tickLine={false} axisLine={false} fontSize={12} />
                <YAxis
                  tickLine={false}
                  axisLine={false}
                  fontSize={12}
                  width={56}
                  tickFormatter={(v: number) => formatMoney(v * 100, "USD", { compact: true })}
                />
                <Tooltip formatter={(v) => formatMoney(Number(v) * 100)} cursor={{ fill: "#f6f7f5" }} />
                <Bar dataKey="New" stackId="a" fill="#2f9e5f" />
                <Bar dataKey="Expansion" stackId="a" fill="#7cc79b" />
                <Bar dataKey="Contraction" stackId="a" fill="#f0b45a" />
                <Bar dataKey="Churn" stackId="a" fill="#d64545" />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="grid grid-cols-4 border-t border-line text-center text-xs">
            {[
              ["New", r.newMrrCents],
              ["Expansion", r.expansionCents],
              ["Contraction", -r.contractionCents],
              ["Churn", -r.churnCents],
            ].map(([label, v]) => (
              <div key={label as string} className="px-2 py-2.5">
                <div className="text-muted">{label} (12 mo, MRR)</div>
                <div className="tabular mt-0.5 font-semibold">{formatMoney(v as number, "USD", { compact: true })}</div>
              </div>
            ))}
          </div>
        </Card>

        <Card title="Customer health">
          {totalCompanies === 0 ? (
            <Empty title="No customers yet" />
          ) : (
            <div className="p-4">
              <div className="h-40">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={d.health} dataKey="count" nameKey="band" innerRadius={45} outerRadius={70} paddingAngle={2} stroke="none" isAnimationActive={false}>
                      {d.health.map((h) => (
                        <Cell key={h.band} fill={BAND_COLORS[h.band]} />
                      ))}
                    </Pie>
                    <Tooltip formatter={(v, n) => [`${v} companies`, BAND_LABELS[n as string]]} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <ul className="mt-2 space-y-1.5">
                {(["green", "amber", "red", "unscored"] as const).map((band) => {
                  const h = d.health.find((x) => x.band === band);
                  if (!h) return null;
                  return (
                    <li key={band}>
                      <Link
                        href={band === "unscored" ? "/companies" : `/companies?health=${band}`}
                        className="flex items-center justify-between rounded-md px-1.5 py-1 text-sm hover:bg-canvas"
                      >
                        <span className="flex items-center gap-2">
                          <span className="size-2.5 rounded-full" style={{ background: BAND_COLORS[band] }} />
                          {BAND_LABELS[band]}
                        </span>
                        <span className="tabular text-muted">
                          {h.count} · {arr(h.mrrCents)}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </Card>
      </div>

      <Card
        className="mt-4"
        title={`Renewals in the next 90 days · ${formatMoney(d.renewingMrrCents * 12, "USD", { compact: true })} ARR`}
        action={
          <Link href="/renewals" className="text-xs font-medium text-leaf-700 hover:underline">
            View all
          </Link>
        }
      >
        {d.upcomingRenewals.length === 0 ? (
          <Empty title="No renewals in the next 90 days" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="border-b border-line">
                <tr>
                  <Th>Company</Th>
                  <Th>Renews</Th>
                  <Th className="text-right">ARR</Th>
                  <Th>Health</Th>
                  <Th>Owner</Th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {d.upcomingRenewals.map((c) => {
                  const days = daysUntil(c.renewalDate);
                  return (
                    <tr key={c.id} className="hover:bg-canvas/60">
                      <Td>
                        <Link href={`/companies/${c.id}`} className="font-medium hover:underline">
                          {c.name}
                        </Link>
                      </Td>
                      <Td className={days !== null && days <= 30 ? "font-medium text-amber-800" : "text-muted"}>
                        {days === 0 ? "Today" : `${days} days`}
                      </Td>
                      <Td className="tabular text-right">{arr(c.mrrCents, c.currency)}</Td>
                      <Td>
                        <HealthBadge score={c.healthScore} band={c.healthBand} />
                      </Td>
                      <Td className="text-muted">{c.ownerName ?? "Unassigned"}</Td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
