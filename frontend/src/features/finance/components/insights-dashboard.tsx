"use client";
/**
 * The insights dashboard (docs/FINANCE-MODULE.md). Every figure comes from a statement the Finance Manager prepared and
 * finalized. Invoices, bills and subscriptions are not added in, so nothing is counted twice. A period with no final
 * statement is left empty, never shown as zero.
 */
import * as React from "react";
import Link from "next/link";
import { useTheme } from "next-themes";
import { FileText, TriangleAlert } from "lucide-react";
import type { FinanceInsightsBucket, FinanceInsightsViewKind } from "@aceva/contracts";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect, SegmentedControl } from "@/components/ui/controls";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/misc";
import { Tip } from "@/components/ui/overlays";
import { EChart, type EChartOption } from "@/components/shared/echart";
import { StatCard } from "@/components/shared/metrics";
import { CardsSkeleton, EmptyState, ErrorState } from "@/components/shared/states";
import { formatDate } from "@/lib/dates";
import { formatMoney, formatMoneyCompact } from "@/lib/format";
import { useFinanceInsights } from "../hooks";
import { FinancePage } from "./finance-bits";

/** Checked for colour-blind separation on the card colour of each theme. A canvas chart needs real colours. */
const PALETTE = {
  light: { blue: "#3567de", orange: "#f18336", violet: "#9260da", teal: "#0baa92", card: "#ffffff", grid: "#e2e4e9" },
  dark: { blue: "#5686f2", orange: "#db772f", violet: "#9f75e1", teal: "#23a28c", card: "#131720", grid: "#2a2f3b" },
};
type Colours = (typeof PALETTE)["light"];

const VIEWS: Array<{ value: FinanceInsightsViewKind; label: string }> = [
  { value: "month", label: "Monthly" },
  { value: "quarter", label: "Quarterly" },
  { value: "year", label: "Annual" },
];

const NOUN: Record<FinanceInsightsViewKind, string> = { month: "month", quarter: "quarter", year: "year" };

/** The figures of one period, by name. Null = no final statement covers it. */
const FIGURES = {
  revenue: (b: FinanceInsightsBucket) => b.income?.revenue ?? null,
  expenses: (b: FinanceInsightsBucket) => b.income?.expenses ?? null,
  netProfit: (b: FinanceInsightsBucket) => b.income?.netProfit ?? null,
  inflows: (b: FinanceInsightsBucket) => b.cashFlow?.inflows ?? null,
  outflows: (b: FinanceInsightsBucket) => b.cashFlow?.outflows ?? null,
  netCashFlow: (b: FinanceInsightsBucket) => b.cashFlow?.netCashFlow ?? null,
  assets: (b: FinanceInsightsBucket) => b.position?.assets ?? null,
  liabilities: (b: FinanceInsightsBucket) => b.position?.liabilities ?? null,
  equity: (b: FinanceInsightsBucket) => b.position?.equity ?? null,
  closingEquity: (b: FinanceInsightsBucket) => b.equity?.closingEquity ?? null,
} as const;
type Figure = keyof typeof FIGURES;

const hasFigures = (b: FinanceInsightsBucket) => !!(b.income || b.cashFlow || b.position || b.equity);
const asNumber = (v: string | null) => (v === null ? null : Number(v));
const exact = (v: string | null) => (v === null ? "—" : formatMoney(Number(v)));
const axisMoney = (n: number) => formatMoneyCompact(n).replace("PKR ", "");

export function InsightsDashboard() {
  return (
    <FinancePage title="Insights" permission="insights.view">
      <Dashboard />
    </FinancePage>
  );
}

function Dashboard() {
  const [view, setView] = React.useState<FinanceInsightsViewKind>("month");
  const [periodKey, setPeriodKey] = React.useState("");
  const q = useFinanceInsights(view);
  const data = q.data;

  // The period the cards describe: the one chosen, else the newest that has any figure.
  const withFigures = React.useMemo(() => (data?.buckets ?? []).filter(hasFigures), [data]);
  const chosen = withFigures.find((b) => b.key === periodKey) ?? withFigures.at(-1);

  const picker = (
    <div className="flex flex-wrap items-center gap-2">
      <SegmentedControl
        value={view}
        onChange={(v) => {
          setView(v);
          setPeriodKey("");
        }}
        options={VIEWS}
        ariaLabel="Group the figures by"
      />
      {chosen && (
        <NativeSelect value={chosen.key} onChange={(e) => setPeriodKey(e.target.value)} aria-label="Period shown on the cards" className="w-52">
          {[...withFigures].reverse().map((b) => (
            <option key={b.key} value={b.key}>
              {b.label}
            </option>
          ))}
        </NativeSelect>
      )}
    </div>
  );

  return (
    <>
      <PageHeader
        title="Insights"
        description="From the finalized financial statements only. Invoices, bills and subscriptions are not added in, so nothing is counted twice. Amounts are in PKR."
        seal="highly"
        actions={picker}
      />
      {q.isPending ? (
        <CardsSkeleton count={9} className="xl:grid-cols-3" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !data || !chosen ? (
        <EmptyState
          icon={<FileText />}
          title={data?.finalStatements ? "No final statement in these periods" : "No final statement yet"}
          description={
            data?.draftStatements
              ? `There ${data.draftStatements === 1 ? "is 1 draft statement" : `are ${data.draftStatements} draft statements`}. Figures appear here once a statement is finalized.`
              : "Prepare a financial statement and finalize it. Its figures appear here."
          }
          action={
            <Button asChild>
              <Link href="/finance/statements">Open financial statements</Link>
            </Button>
          }
        />
      ) : (
        <Figures buckets={data.buckets} chosen={chosen} view={view} drafts={data.draftStatements} />
      )}
    </>
  );
}

function Figures({ buckets, chosen, view, drafts }: { buckets: FinanceInsightsBucket[]; chosen: FinanceInsightsBucket; view: FinanceInsightsViewKind; drafts: number }) {
  const { resolvedTheme } = useTheme();
  const colours = PALETTE[resolvedTheme === "dark" ? "dark" : "light"];
  const before = buckets.slice(0, buckets.findIndex((b) => b.key === chosen.key));

  const card = (label: string, figure: Figure, missing: string, goodWhen: "up" | "down" = "up") => {
    const value = FIGURES[figure](chosen);
    // Compared with the last earlier period that has this figure; no percentage against zero or a loss.
    const earlier = [...before].reverse().find((b) => FIGURES[figure](b) !== null);
    const previous = earlier ? Number(FIGURES[figure](earlier)) : null;
    const delta = value !== null && previous !== null && previous > 0 ? ((Number(value) - previous) / previous) * 100 : undefined;
    return (
      <StatCard
        label={label}
        value={
          value === null ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            <Tip content={exact(value)}>
              <span tabIndex={0}>{formatMoneyCompact(Number(value))}</span>
            </Tip>
          )
        }
        delta={delta}
        deltaGoodWhen={goodWhen}
        hint={value === null ? missing : delta !== undefined && earlier ? `vs ${earlier.label}` : undefined}
      />
    );
  };

  const unbalanced = buckets.filter((b) => b.position && !b.position.balanced);
  const asAt = chosen.position ? ` · as at ${formatDate(`${chosen.position.asOf}T12:00:00`)}` : "";

  return (
    <div className="grid grid-cols-1 gap-5">
      {unbalanced.length > 0 && (
        <p role="alert" className="flex items-start gap-2 rounded-xl border border-warning/40 bg-warning/10 p-3 text-[13px]">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
          <span>
            The final balance sheet does not balance for {unbalanced.map((b) => b.label).join(", ")}: assets differ from liabilities plus equity.{" "}
            <Link href="/finance/statements?tab=balance-sheet" className="text-primary hover:underline">
              Open the balance sheets
            </Link>
          </span>
        </p>
      )}

      <section aria-label={`Figures for ${chosen.label}`} className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-3">
          {card("Total revenue", "revenue", "No final income statement")}
          {card("Total expenses", "expenses", "No final income statement", "down")}
          {card(Number(chosen.income?.netProfit ?? 0) < 0 ? "Net loss" : "Net profit", "netProfit", "No final income statement")}
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          {card("Cash inflows", "inflows", "No final cash flow statement")}
          {card("Cash outflows", "outflows", "No final cash flow statement", "down")}
          {card("Net cash flow", "netCashFlow", "No final cash flow statement")}
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          {card(`Assets${asAt}`, "assets", "No final balance sheet")}
          {card(`Liabilities${asAt}`, "liabilities", "No final balance sheet", "down")}
          {card(`Equity${asAt}`, "equity", "No final balance sheet")}
        </div>
        {chosen.partial.length > 0 && (
          <p className="text-[12.5px] text-muted-foreground">
            Only part of {chosen.label} is covered. The final statements of this kind do not reach across the whole {NOUN[view]}: {chosen.partial.join(" and ")}.
          </p>
        )}
      </section>

      <Charts buckets={buckets} colours={colours} />

      <Card>
        <CardHeader className="pb-2">
          <CardTitle>Figures by {NOUN[view]}</CardTitle>
          <CardDescription>The same figures as the charts, exact to the paisa. A dash means no final statement covers it.</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <PeriodTable buckets={buckets} />
        </CardContent>
      </Card>

      {drafts > 0 && (
        <p className="text-[12.5px] text-muted-foreground">
          {drafts === 1 ? "1 draft statement is" : `${drafts} draft statements are`} not counted until finalized.
        </p>
      )}
    </div>
  );
}

function Charts({ buckets, colours }: { buckets: FinanceInsightsBucket[]; colours: Colours }) {
  const charts = React.useMemo(() => {
    const labels = buckets.map((b) => b.label);
    const axes = {
      tooltip: { valueFormatter: (v: number | null | undefined) => (v === null || v === undefined ? "No final statement" : formatMoney(v)) },
      xAxis: { type: "category", data: labels, axisLabel: { hideOverlap: true } },
      yAxis: { type: "value", axisLabel: { formatter: axisMoney }, splitLine: { lineStyle: { type: "solid", color: colours.grid } } },
    };
    // A rounded end away from the zero line, square on it, whichever side the bar is on.
    const bar = (name: string, figure: Figure, colour: string) => ({
      name,
      type: "bar",
      barMaxWidth: 24,
      barGap: "10%",
      itemStyle: { color: colour },
      data: buckets.map((b) => {
        const value = asNumber(FIGURES[figure](b));
        return { value, itemStyle: { borderRadius: value !== null && value < 0 ? [0, 0, 4, 4] : [4, 4, 0, 0] } };
      }),
    });
    const line = (name: string, figure: Figure, colour: string) => ({
      name,
      type: "line",
      symbol: "circle",
      symbolSize: 8,
      lineStyle: { width: 2, color: colour },
      itemStyle: { color: colour, borderColor: colours.card, borderWidth: 2 },
      data: buckets.map((b) => asNumber(FIGURES[figure](b))),
    });
    const legend = (names: string[]) => ({ data: names });
    return {
      income: { ...axes, legend: legend(["Revenue", "Expenses"]), series: [bar("Revenue", "revenue", colours.blue), bar("Expenses", "expenses", colours.orange)] } as EChartOption,
      profit: { ...axes, legend: { show: false }, series: [bar("Net profit or loss", "netProfit", colours.violet)] } as EChartOption,
      cash: {
        ...axes,
        legend: legend(["Inflows", "Outflows", "Net cash flow"]),
        series: [bar("Inflows", "inflows", colours.blue), bar("Outflows", "outflows", colours.orange), line("Net cash flow", "netCashFlow", colours.violet)],
      } as EChartOption,
      position: {
        ...axes,
        legend: legend(["Assets", "Liabilities", "Equity"]),
        series: [bar("Assets", "assets", colours.blue), bar("Liabilities", "liabilities", colours.orange), bar("Equity", "equity", colours.teal)],
      } as EChartOption,
    };
  }, [buckets, colours]);

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <ChartCard title="Revenue and expenses" empty={!buckets.some((b) => b.income)} missing="income statement">
        <EChart option={charts.income} ariaLabel="Revenue and expenses by period" />
      </ChartCard>
      <ChartCard title="Net profit or loss" empty={!buckets.some((b) => b.income)} missing="income statement">
        <EChart option={charts.profit} ariaLabel="Net profit or loss by period" />
      </ChartCard>
      <ChartCard title="Cash flow" empty={!buckets.some((b) => b.cashFlow)} missing="cash flow statement">
        <EChart option={charts.cash} ariaLabel="Cash inflows, outflows and net cash flow by period" />
      </ChartCard>
      <ChartCard title="Financial position" empty={!buckets.some((b) => b.position)} missing="balance sheet">
        <EChart option={charts.position} ariaLabel="Assets, liabilities and equity by period" />
      </ChartCard>
    </div>
  );
}

function ChartCard({ title, empty, missing, children }: { title: string; empty: boolean; missing: string; children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader className="pb-1">
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>{empty ? <EmptyState compact title={`No final ${missing} yet`} /> : children}</CardContent>
    </Card>
  );
}

const COLUMNS: Array<[Figure, string]> = [
  ["revenue", "Revenue"],
  ["expenses", "Expenses"],
  ["netProfit", "Net profit"],
  ["inflows", "Inflows"],
  ["outflows", "Outflows"],
  ["netCashFlow", "Net cash"],
  ["assets", "Assets"],
  ["liabilities", "Liabilities"],
  ["equity", "Equity"],
  ["closingEquity", "Closing equity"],
];

function PeriodTable({ buckets }: { buckets: FinanceInsightsBucket[] }) {
  return (
    <Table>
      <THead>
        <TR>
          <TH>Period</TH>
          {COLUMNS.map(([key, label]) => (
            <TH key={key} className="text-right">
              {label}
            </TH>
          ))}
        </TR>
      </THead>
      <TBody>
        {/* Newest first, and only the periods that have something. */}
        {[...buckets].reverse().filter(hasFigures).map((b) => (
          <TR key={b.key}>
            <TD className="whitespace-nowrap font-medium">
              {b.label}
              {b.partial.length > 0 && <span className="ml-1 text-muted-foreground">(partly)</span>}
            </TD>
            {COLUMNS.map(([key]) => (
              <TD key={key} className="whitespace-nowrap text-right tabular">
                {exact(FIGURES[key](b))}
              </TD>
            ))}
          </TR>
        ))}
      </TBody>
    </Table>
  );
}
