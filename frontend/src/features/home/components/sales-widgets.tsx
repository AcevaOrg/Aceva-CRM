"use client";
/**
 * Home widgets from Sales and CRM (M15).
 * Live (HOME_LIVE): the home data has only a placeholder for these cards; see LaterModuleSlot. With Module 15 live the module's own
 * widget is shown, with its own calls.
 */
import { SquareKanban, Target } from "lucide-react";
import { Money } from "@/components/shared/money";
import { formatMoneyCompact } from "@/lib/format";
import { MySalesDayWidget as SalesMySalesDayWidget } from "@/features/sales/components/my-sales-day-widget";
import { usePipelineSummary } from "@/features/sales/hooks";
import { OPEN_STAGES, STAGE_META } from "@/features/sales/logic";
import { PHASE2_ENABLED } from "@/lib/nav";
import { HOME_LIVE } from "../live";
import { cardFrame, LaterModuleSlot } from "./live-slot";
import { Widget, WidgetEmpty, WidgetSkeleton } from "./widget";

const SALES_DAY_CARD = { title: "Sales day", icon: <Target />, href: "/sales" };
const PIPELINE_CARD = { title: "Sales pipeline", icon: <SquareKanban />, href: "/sales/pipeline", seal: "confidential" as const };

export function MySalesDayWidget(props: React.ComponentProps<typeof SalesMySalesDayWidget>) {
  return HOME_LIVE ? (
    <LaterModuleSlot widgetKey="my_sales_day" moduleNumber={15} frame={cardFrame(SALES_DAY_CARD)} emptyText="Nothing to show for the sales day." moduleWidget={<SalesMySalesDayWidget {...props} />} />
  ) : (
    <SalesMySalesDayWidget {...props} />
  );
}

export function PipelineWidget() {
  if (!PHASE2_ENABLED) return null;
  return HOME_LIVE ? (
    <LaterModuleSlot widgetKey="pipeline" moduleNumber={15} frame={cardFrame(PIPELINE_CARD)} emptyText="The pipeline is empty." moduleWidget={<PipelineFromModule />} />
  ) : (
    <PipelineFromModule />
  );
}

function PipelineFromModule() {
  const q = usePipelineSummary();
  const s = q.data;
  // Live mode: totals per original currency (never converted); the bars then compare the number of deals, not values.
  const live = !!s?.totals;
  const barOf = (x: { count: number; valuePkr: number }) => (live ? x.count : x.valuePkr);
  const max = Math.max(1, ...(s?.stages.filter((x) => OPEN_STAGES.includes(x.stage)).map(barOf) ?? [1]));
  const perCurrency = (totals: { amount: string; currency: "USD" | "PKR" }[]) => totals.map((t) => formatMoneyCompact(t)).join(" · ") || "0";
  return (
    <Widget {...PIPELINE_CARD}>
      {q.isPending ? (
        <WidgetSkeleton rows={4} />
      ) : !s ? (
        <WidgetEmpty>The pipeline isn&apos;t available to you.</WidgetEmpty>
      ) : (
        <div className="grid gap-4">
          <div className="grid grid-cols-3 gap-3 text-[12px]">
            <div className="rounded-lg bg-muted/50 px-3 py-2">
              <p className="text-muted-foreground">Open ({s.openCount})</p>
              <p className="text-[16px] font-semibold">{s.totals ? perCurrency(s.totals.open) : <Money value={s.openValuePkr} currency="PKR" compact />}</p>
            </div>
            <div className="rounded-lg bg-muted/50 px-3 py-2">
              <p className="text-muted-foreground">Won this month ({s.wonThisMonthCount})</p>
              <p className="text-[16px] font-semibold text-success">{s.totals ? perCurrency(s.totals.wonThisMonth) : <Money value={s.wonThisMonthPkr} currency="PKR" compact />}</p>
            </div>
            <div className="rounded-lg bg-muted/50 px-3 py-2">
              <p className="text-muted-foreground">Lost this month</p>
              <p className="text-[16px] font-semibold tabular">{s.lostThisMonthCount}</p>
            </div>
          </div>
          <ul className="grid gap-1.5">
            {s.stages
              .filter((x) => OPEN_STAGES.includes(x.stage))
              .map((x) => (
                <li key={x.stage} className="grid grid-cols-[110px_1fr_70px] items-center gap-2 text-[12.5px]">
                  <span className="truncate text-muted-foreground">{STAGE_META[x.stage].label}</span>
                  <span className="h-2 overflow-hidden rounded-full bg-muted">
                    <span className="block h-full rounded-full" style={{ width: `${(barOf(x) / max) * 100}%`, background: STAGE_META[x.stage].color }} />
                  </span>
                  <span className="text-right tabular">{x.count}</span>
                </li>
              ))}
          </ul>
          {s.pendingWonCount > 0 && <p className="text-[12.5px] text-muted-foreground">{s.pendingWonCount} won deal(s) waiting for manager confirmation.</p>}
        </div>
      )}
    </Widget>
  );
}
