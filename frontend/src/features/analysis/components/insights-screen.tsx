"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { Banknote, CircleDollarSign, FileWarning, TrendingDown, TrendingUp } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect, SegmentedControl } from "@/components/ui/controls";
import { SkeletonText } from "@/components/ui/misc";
import { Tip } from "@/components/ui/overlays";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { RequireAccess } from "@/components/shared/can";
import { DataTable } from "@/components/shared/data-table";
import { EChart, type EChartOption } from "@/components/shared/echart";
import { StatCard } from "@/components/shared/metrics";
import { Mono } from "@/components/shared/money";
import { CardsSkeleton, EmptyState, ErrorState } from "@/components/shared/states";
import { formatDate, formatMonthKey } from "@/lib/dates";
import { todayInPakistan } from "@/lib/finance-year";
import { formatMoney, formatMoneyCompact } from "@/lib/format";
import type { Currency, Money } from "@/types";
import { useDrill, useFinanceYearStartMonth, useInsights } from "../hooks";
import { formatMoneyText, insightRanges } from "../logic";
import type { DrillKind, InsightsParams, ProfitBy } from "../types";

const compact = (n: number) => {
  const a = Math.abs(n);
  const s = a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : a >= 1e3 ? `${Math.round(a / 1e3)}K` : String(Math.round(a));
  return `${n < 0 ? "−" : ""}${s}`;
};

/** Canvas charts need real colours, not CSS variables. */
function css(name: string) {
  if (typeof window === "undefined") return "#888";
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "#888";
}

interface Drill {
  kind: DrillKind;
  key: string;
  title: string;
}

export function InsightsScreen() {
  return (
    <RequireAccess permission="insights.view" mode="404">
      <Insights />
    </RequireAccess>
  );
}

function Insights() {
  const fy = useFinanceYearStartMonth();
  const today = React.useMemo(() => todayInPakistan(), []);
  const R = React.useMemo(() => insightRanges(today, fy.data ?? 7), [today, fy.data]);
  const [rangeKey, setRangeKey] = React.useState("6m");
  // Amounts are PKR. USD is only an optional display conversion at one saved rate (the server says which rate and day).
  const [currency, setCurrency] = React.useState<Currency>("PKR");
  const [by, setBy] = React.useState<ProfitBy>("project");
  const range = R.find((r) => r.key === rangeKey) ?? R[0];
  const params: InsightsParams = { from: range.from, to: range.to, currency, by };
  // Nothing here reloads on a timer: these are finance screens with a 10-minute idle limit. The page is read once and again when you change a choice.
  const q = useInsights(params);
  const [drill, setDrill] = React.useState<Drill | null>(null);
  const router = useRouter();
  const d = q.data;
  const shownCurrency: Currency = d?.kpis.currency ?? currency;
  const fmt = (n: number) => formatMoney(n, { currency: shownCurrency });

  const { resolvedTheme } = useTheme();
  const charts = React.useMemo(() => {
    if (!d) return null;
    const s = d.series;
    const money = (n: number) => formatMoney(n, { currency: d.kpis.currency });
    const tip = { valueFormatter: (v: number) => money(v) };
    const revExp: EChartOption = {
      tooltip: tip,
      legend: { data: ["Revenue", "Expenses"] },
      xAxis: { type: "category", data: s.labels },
      yAxis: { type: "value", axisLabel: { formatter: compact } },
      series: [
        { name: "Revenue", type: "bar", data: s.revenue, itemStyle: { borderRadius: [5, 5, 0, 0] }, barMaxWidth: 26 },
        { name: "Expenses", type: "bar", data: s.expenses, itemStyle: { borderRadius: [5, 5, 0, 0], color: css("--chart-3") }, barMaxWidth: 26 },
      ],
    };
    const profit: EChartOption = {
      tooltip: tip,
      xAxis: { type: "category", data: s.labels, boundaryGap: false },
      yAxis: { type: "value", axisLabel: { formatter: compact } },
      series: [
        {
          name: "Net profit",
          type: "line",
          data: s.profit,
          smooth: 0.3,
          symbolSize: 8,
          lineStyle: { width: 3 },
          markLine: { silent: true, symbol: "none", data: [{ yAxis: 0 }], lineStyle: { type: "dashed" }, label: { show: false } },
        },
      ],
    };
    const cash: EChartOption = {
      tooltip: tip,
      xAxis: { type: "category", data: s.labels, boundaryGap: false },
      yAxis: { type: "value", axisLabel: { formatter: compact } },
      series: [{ name: "Cash and bank", type: "line", data: s.cash, smooth: 0.3, symbolSize: 7, areaStyle: { opacity: 0.18 }, lineStyle: { width: 2.5 }, itemStyle: { color: css("--chart-2") } }],
    };
    const donut: EChartOption = {
      tooltip: { trigger: "item", valueFormatter: (v: number) => money(v) },
      legend: { orient: "vertical", left: 0, top: "middle", type: "scroll" },
      series: [
        {
          name: "Expenses",
          type: "pie",
          radius: ["52%", "78%"],
          center: ["68%", "50%"],
          avoidLabelOverlap: true,
          itemStyle: { borderColor: css("--card"), borderWidth: 2, borderRadius: 4 },
          label: { show: false },
          data: d.expenseBreakdown.map((x) => ({ name: x.name, value: x.value, key: x.key, ...(x.key === "other" ? { itemStyle: { color: css("--muted-foreground") } } : {}) })),
        },
      ],
    };
    // Unpaid invoices by days since the issue date: four buckets, from calm to red.
    const agingColours = [css("--chart-2"), css("--warning"), css("--chart-3"), css("--danger")];
    const aging: EChartOption = {
      tooltip: tip,
      xAxis: { type: "category", data: d.aging.map((a) => a.label) },
      yAxis: { type: "value", axisLabel: { formatter: compact } },
      series: [
        {
          name: "Unpaid",
          type: "bar",
          barMaxWidth: 42,
          data: d.aging.map((a, i) => ({ value: a.value, key: a.key, itemStyle: { borderRadius: [5, 5, 0, 0], color: agingColours[i] ?? css("--danger") } })),
        },
      ],
    };
    const projects = [...d.projects].reverse();
    const proj: EChartOption = {
      tooltip: { ...tip, axisPointer: { type: "shadow" } },
      grid: { left: 8, right: 16, top: 8, bottom: 4, containLabel: true },
      xAxis: { type: "value", axisLabel: { formatter: compact } },
      yAxis: { type: "category", data: projects.map((p) => p.name), axisLabel: { width: 150, overflow: "truncate" } },
      series: [{ name: "Profit", type: "bar", barMaxWidth: 18, data: projects.map((p) => ({ value: p.profit, key: p.key, itemStyle: { borderRadius: [0, 5, 5, 0], color: p.profit < 0 ? css("--danger") : css("--chart-4") } })) }],
    };
    return { revExp, profit, cash, donut, aging, proj };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d, resolvedTheme]);

  const k = d?.kpis;
  const usd = !!d && d.kpis.currency === "USD";
  const noun = by === "client" ? "client" : "project";

  return (
    <>
      <PageHeader
        title="Insights"
        description="Graphs drawn from the same ledger as the statements. Amounts are in PKR. Click a bar or a slice to see the entries behind it."
        seal="highly"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect value={rangeKey} onChange={(e) => setRangeKey(e.target.value)} aria-label="Date range" className="w-48">
              {R.map((r) => (
                <option key={r.key} value={r.key}>
                  {r.label}
                </option>
              ))}
            </NativeSelect>
            <SegmentedControl value={currency} onChange={setCurrency} options={[{ value: "PKR", label: "PKR" }, { value: "USD", label: "USD" }]} ariaLabel="Display currency" />
          </div>
        }
      />
      {usd && d && (
        <p className="-mt-2 mb-4 text-[12.5px] text-muted-foreground">
          Shown in USD at PKR {d.rate} per USD{d.rateDate ? ` (the rate saved on ${formatDate(`${d.rateDate}T12:00:00`)})` : ""}. The books are in PKR: switch back to PKR for the exact figures.
        </p>
      )}

      {q.isPending ? (
        <CardsSkeleton count={5} className="xl:grid-cols-5" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        k &&
        d &&
        charts && (
          <>
            <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
              <StatCard label="Cash in bank" value={<Exact money={k.cash} />} delta={k.cashDelta ?? undefined} hint="vs end of last month" icon={<Banknote />} accent="var(--chart-2)" />
              <StatCard label="Revenue this month" value={<Exact money={k.revenue} />} delta={k.revenueDelta ?? undefined} hint="vs same days" icon={<TrendingUp />} accent="var(--chart-1)" />
              <StatCard label="Expenses this month" value={<Exact money={k.expenses} />} delta={k.expensesDelta ?? undefined} deltaGoodWhen="down" hint="vs same days" icon={<TrendingDown />} accent="var(--chart-3)" />
              <StatCard label="Profit this month" value={<Exact money={k.profit} />} delta={k.profitDelta ?? undefined} hint="month to date" icon={<CircleDollarSign />} accent="var(--chart-4)" />
              <StatCard
                label="Unpaid invoices"
                value={<Exact money={k.unpaidInvoices} />}
                hint={`${k.unpaidCount} invoices · ${k.overdueCount} overdue`}
                icon={<FileWarning />}
                accent={k.overdueCount ? css("--danger") : undefined}
                onClick={() => router.push("/billing?tab=invoices")}
              />
            </div>

            <div className="grid gap-5 lg:grid-cols-2">
              <ChartCard title="Revenue vs expenses by month" question="Is Aceva earning more than it spends?">
                <EChart
                  option={charts.revExp}
                  ariaLabel="Revenue and expenses by month"
                  onClick={(p) => {
                    const m = d.series.months[p.dataIndex];
                    const rev = p.seriesName === "Revenue";
                    setDrill({ kind: rev ? "revenue-month" : "expense-month", key: m, title: `${rev ? "Revenue" : "Expenses"} in ${formatMonthKey(m)}` });
                  }}
                />
              </ChartCard>
              <ChartCard title="Net profit trend" question="Is profit growing?">
                <EChart option={charts.profit} ariaLabel="Net profit by month" onClick={(p) => setDrill({ kind: "profit-month", key: d.series.months[p.dataIndex], title: `Profit and loss lines in ${formatMonthKey(d.series.months[p.dataIndex])}` })} />
              </ChartCard>
              <ChartCard title="Cash balance over time" question="How much cash is available?">
                <EChart option={charts.cash} ariaLabel="Cash and bank at each month end" onClick={(p) => setDrill({ kind: "cash-month", key: d.series.months[p.dataIndex], title: `Cash movements in ${formatMonthKey(d.series.months[p.dataIndex])}` })} />
              </ChartCard>
              <ChartCard title="Expense breakdown by category" question="Where does the money go?">
                {d.expenseBreakdown.length ? (
                  <EChart option={charts.donut} ariaLabel="Expenses by category" onClick={(p) => setDrill({ kind: "expense-account", key: (p.data as { key: string }).key, title: `${p.name} (${range.label.toLowerCase()})` })} />
                ) : (
                  <EmptyState compact title="No expenses in this range" />
                )}
              </ChartCard>
              <ChartCard title="Unpaid invoices by age" question={`Which client payments are late? Counted from the invoice date, as at ${formatDate(`${d.agingAsOf}T12:00:00`)}.`}>
                <EChart option={charts.aging} ariaLabel="Unpaid invoices by age" onClick={(p) => setDrill({ kind: "aging-bucket", key: (p.data as { key: string }).key, title: `Unpaid invoices: ${p.name}` })} />
              </ChartCard>
              <ChartCard
                title={`Profit by ${noun}`}
                question="Which work earns the most?"
                actions={
                  <SegmentedControl
                    value={by}
                    onChange={setBy}
                    options={[{ value: "project", label: "Project" }, { value: "client", label: "Client" }]}
                    ariaLabel="Group the profit by"
                  />
                }
              >
                {d.projects.length ? (
                  <EChart option={charts.proj} ariaLabel={`Profit by ${noun}`} onClick={(p) => setDrill({ kind: by, key: (p.data as { key: string }).key, title: `${p.name}: revenue and direct costs` })} />
                ) : (
                  <EmptyState compact title={`No lines are tagged to a ${noun} in this range`} />
                )}
                {d.untagged && (
                  <button
                    type="button"
                    className="mt-2 text-left text-[12.5px] text-muted-foreground underline-offset-2 hover:underline"
                    onClick={() => setDrill({ kind: by, key: "none", title: `Not tagged to a ${noun}` })}
                  >
                    Not tagged to a {noun}: revenue {fmt(d.untagged.revenue)}, costs {fmt(d.untagged.costs)}, profit {fmt(d.untagged.profit)}
                  </button>
                )}
              </ChartCard>
            </div>
          </>
        )
      )}
      {drill && <DrillSheet drill={drill} params={params} onClose={() => setDrill(null)} />}
    </>
  );
}

/** A card figure in the short form ("PKR 4.8M"); the exact amount, added up from the exact text, shows on hover and focus. */
function Exact({ money }: { money: Money }) {
  return (
    <Tip content={formatMoneyText(money.amount, money.currency)}>
      <span tabIndex={0}>{formatMoneyCompact(money)}</span>
    </Tip>
  );
}

function ChartCard({ title, question, actions, children }: { title: string; question: string; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader className="pb-1">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>{title}</CardTitle>
            <CardDescription>{question}</CardDescription>
          </div>
          {actions}
        </div>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function DrillSheet({ drill, params, onClose }: { drill: Drill; params: InsightsParams; onClose: () => void }) {
  const router = useRouter();
  const q = useDrill(drill.kind, drill.key, params);
  const v = q.data;
  const usd = !!v && v.currency === "USD";
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent size="xl">
        <SheetHeader>
          <SheetTitle>{drill.title}</SheetTitle>
          <SheetDescription>
            {v ? (
              <>
                {v.truncated ? `The newest ${v.lines.length.toLocaleString("en-PK")} of ${v.count.toLocaleString("en-PK")} lines` : `${v.count.toLocaleString("en-PK")} lines`} · total{" "}
                <Mono>{formatMoneyText(v.total.display, v.currency)}</Mono>
                {usd && (
                  <>
                    {" "}
                    = <Mono>{formatMoneyText(v.total.pkr, "PKR")}</Mono> at PKR {v.rate} per USD{v.rateDate ? ` (rate of ${formatDate(`${v.rateDate}T12:00:00`)})` : ""}. The lines below are in PKR so they add up exactly.
                  </>
                )}
              </>
            ) : (
              <SkeletonText className="w-40" />
            )}
          </SheetDescription>
        </SheetHeader>
        <SheetBody>
          {q.isError ? (
            <ErrorState error={q.error} onRetry={() => q.refetch()} />
          ) : (
            <DataTable
              rows={v?.lines}
              loading={q.isPending}
              rowKey={(l) => l.key}
              onRowClick={(l) => l.entryId && router.push(`/finance/ledger/${l.entryId}`)}
              pageSize={12}
              dense
              columns={[
                { key: "number", header: "Entry", cell: (l) => <Mono className="whitespace-nowrap text-[12.5px]">{l.number}</Mono>, sortValue: (l) => l.number },
                { key: "date", header: "Date", cell: (l) => formatDate(l.date), sortValue: (l) => l.date },
                { key: "label", header: "Account or client", cell: (l) => l.label, hideOnMobile: true },
                { key: "desc", header: "Description", cell: (l) => <span className="line-clamp-1">{l.description}</span> },
                { key: "amount", header: "Amount (PKR)", align: "right", cell: (l) => <Mono className={l.amount.startsWith("-") ? "whitespace-nowrap text-danger" : "whitespace-nowrap"}>{formatMoneyText(l.amount, "PKR")}</Mono>, sortValue: (l) => Number(l.amount) },
              ]}
              empty={<EmptyState compact title="Nothing behind this point" />}
            />
          )}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
