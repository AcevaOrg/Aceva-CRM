"use client";
/**
 * Home widgets from Insights (M11): company finance KPIs and revenue vs expenses. Amounts are in PKR.
 *
 * They are never part of GET /dashboard/home. On the live Home they come from Module 11's two finance endpoints (when m11 is live),
 * read when the card appears and never on a timer; only people with insights.view get them. Demo figures never stand in for live ones.
 */
import { useRouter } from "next/navigation";
import { ChartColumn, Landmark, Receipt, TrendingDown, TrendingUp, Wallet } from "lucide-react";
import { CardsSkeleton } from "@/components/shared/states";
import { EChart } from "@/components/shared/echart";
import { StatCard } from "@/components/shared/metrics";
import { Money } from "@/components/shared/money";
import { useFinanceKpis, useRevenueExpenseSeries } from "@/features/analysis/hooks";
import type { FinanceKpis, MonthlySeries } from "@/features/analysis/types";
import { formatMoneyCompact } from "@/lib/format";
import { useCan } from "@/lib/auth/viewer";
import { useHomeFinanceKpis, useHomeRevenueExpense } from "../hooks";
import { HOME_FINANCE_LIVE, HOME_LIVE } from "../live";
import { Widget, WidgetEmpty, WidgetSkeleton } from "./widget";

const KPI_CARD = { title: "Company finances", icon: <Landmark /> };
const CHART_CARD = { title: "Revenue vs expenses", icon: <ChartColumn />, href: "/finance/insights", linkLabel: "Insights", seal: "highly" as const };
const NOT_SWITCHED_ON = "Available when Module 11 is switched on";
const KPI_SKELETON = <CardsSkeleton count={5} className="xl:grid-cols-5" />;

/** A calm line when the finance figures can't be read: no alarm on the Home page. Trying again is the person's own choice. */
function FinanceQuiet({ onRetry }: { onRetry: () => void }) {
  return (
    <WidgetEmpty>
      Finance figures can&apos;t be shown right now.{" "}
      <button type="button" onClick={onRetry} className="font-medium text-primary hover:underline">
        Try again
      </button>
    </WidgetEmpty>
  );
}

function KpiCards({ k }: { k: FinanceKpis }) {
  const router = useRouter();
  const go = () => router.push("/finance/insights");
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
      <StatCard label="Cash in bank" value={<Money value={k.cash} compact />} delta={k.cashDelta ?? undefined} icon={<Landmark />} accent="var(--zone-finance)" onClick={go} />
      <StatCard label="Revenue this month" value={<Money value={k.revenue} compact />} delta={k.revenueDelta ?? undefined} icon={<TrendingUp />} accent="var(--success)" onClick={go} />
      <StatCard label="Expenses this month" value={<Money value={k.expenses} compact />} delta={k.expensesDelta ?? undefined} deltaGoodWhen="down" icon={<TrendingDown />} accent="var(--warning)" onClick={go} />
      <StatCard label="Profit this month" value={<Money value={k.profit} compact />} delta={k.profitDelta ?? undefined} icon={<Wallet />} accent="var(--primary)" onClick={go} />
      <StatCard
        label="Unpaid invoices"
        value={<Money value={k.unpaidInvoices} compact />}
        hint={`${k.unpaidCount} open · ${k.overdueCount} overdue`}
        icon={<Receipt />}
        accent={k.overdueCount ? "var(--danger)" : "var(--zone-finance)"}
        onClick={() => router.push("/billing?tab=invoices")}
      />
    </div>
  );
}

export function FinanceKpiRow() {
  const allowed = useCan("insights.view");
  if (!allowed) return null;
  if (!HOME_LIVE) return <FinanceKpiDemo />;
  return HOME_FINANCE_LIVE ? (
    <FinanceKpiLive />
  ) : (
    <Widget {...KPI_CARD}>
      <WidgetEmpty>{NOT_SWITCHED_ON}</WidgetEmpty>
    </Widget>
  );
}

function FinanceKpiLive() {
  const q = useHomeFinanceKpis();
  if (q.data) return <KpiCards k={q.data} />;
  if (q.isPending) return KPI_SKELETON;
  return (
    <Widget {...KPI_CARD}>
      <FinanceQuiet onRetry={() => void q.refetch()} />
    </Widget>
  );
}

function FinanceKpiDemo() {
  const q = useFinanceKpis();
  if (q.isPending) return KPI_SKELETON;
  return q.data ? <KpiCards k={q.data} /> : null;
}

function RevenueExpenseChart({ s }: { s: MonthlySeries }) {
  return (
    <EChart
      height={240}
      ariaLabel="Revenue and expenses for the last six months"
      option={{
        tooltip: { trigger: "axis", valueFormatter: (v: unknown) => formatMoneyCompact(Number(v), s.currency) },
        legend: { data: ["Revenue", "Expenses", "Profit"] },
        xAxis: { type: "category", data: s.labels },
        yAxis: { type: "value", axisLabel: { formatter: (v: number) => formatMoneyCompact(v, s.currency).replace(`${s.currency} `, "") } },
        series: [
          { name: "Revenue", type: "bar", data: s.revenue, barMaxWidth: 18, itemStyle: { borderRadius: [4, 4, 0, 0] } },
          { name: "Expenses", type: "bar", data: s.expenses, barMaxWidth: 18, itemStyle: { borderRadius: [4, 4, 0, 0] } },
          { name: "Profit", type: "line", data: s.profit, smooth: true, symbolSize: 6 },
        ],
      }}
    />
  );
}

export function RevenueExpenseWidget() {
  const allowed = useCan("insights.view");
  if (!allowed) return null;
  if (!HOME_LIVE) return <RevenueExpenseDemo />;
  return HOME_FINANCE_LIVE ? (
    <RevenueExpenseLive />
  ) : (
    <Widget {...CHART_CARD} href={undefined}>
      <WidgetEmpty>{NOT_SWITCHED_ON}</WidgetEmpty>
    </Widget>
  );
}

function RevenueExpenseLive() {
  const q = useHomeRevenueExpense();
  return (
    <Widget {...CHART_CARD}>
      {q.data ? (
        <>
          <p className="text-[12px] text-muted-foreground">Amounts in {q.data.currency}</p>
          <RevenueExpenseChart s={q.data} />
        </>
      ) : q.isPending ? (
        <WidgetSkeleton rows={5} />
      ) : (
        <FinanceQuiet onRetry={() => void q.refetch()} />
      )}
    </Widget>
  );
}

function RevenueExpenseDemo() {
  const q = useRevenueExpenseSeries();
  return <Widget {...CHART_CARD}>{q.isPending || !q.data ? <WidgetSkeleton rows={5} /> : <RevenueExpenseChart s={q.data} />}</Widget>;
}
