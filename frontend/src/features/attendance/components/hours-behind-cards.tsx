"use client";
import type { ReactNode } from "react";
import { CalendarClock, CalendarRange, Hourglass } from "lucide-react";
import { StatCard } from "@/components/shared/metrics";
import { ErrorState } from "@/components/shared/states";
import { useMyHours } from "../hooks";
import { HOURS_CARD_LABELS, hoursCards, type HoursCardText } from "../hours-behind";

const ICONS: Record<HoursCardText["key"], ReactNode> = {
  week: <CalendarRange />,
  month: <CalendarClock />,
  total: <Hourglass />,
};

/** Weekly hours behind, Monthly hours behind and Total hours this month: always the current week and month. */
export function HoursBehindCards() {
  const q = useMyHours();
  if (q.isError && !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const cards = q.data ? hoursCards(q.data) : null;
  return (
    <section aria-label="Hours" className="grid gap-3 sm:grid-cols-3">
      {(cards ?? (Object.keys(HOURS_CARD_LABELS) as HoursCardText["key"][]).map((key) => ({ key, label: HOURS_CARD_LABELS[key], value: "—", lines: [], behind: false }))).map((c) => (
        <StatCard
          key={c.key}
          label={c.label}
          value={c.value}
          icon={ICONS[c.key]}
          accent={c.key === "total" ? "var(--zone-work)" : c.behind ? "var(--warning)" : "var(--success)"}
          hint={
            c.lines.length ? (
              <span className="grid gap-0.5">
                {c.lines.map((line) => (
                  <span key={line}>{line}</span>
                ))}
              </span>
            ) : undefined
          }
        />
      ))}
    </section>
  );
}
