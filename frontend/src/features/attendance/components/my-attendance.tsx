"use client";
import * as React from "react";
import { addMonths } from "date-fns";
import { CalendarCheck, CalendarX2, Clock, Hourglass, LogOut, Palmtree, Plus, TimerOff, TimerReset } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { MonthCalendar } from "@/components/shared/month-calendar";
import { StatCard } from "@/components/shared/metrics";
import { DataTable } from "@/components/shared/data-table";
import { StatusBadge } from "@/components/shared/chips";
import { ErrorState } from "@/components/shared/states";
import { Skeleton } from "@/components/ui/misc";
import { companyTodayDate, formatClock, formatDate, formatTime, monthKey } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { useRegularMinutes, useWorkHours } from "../check-in-state";
import { useMonthAttendance } from "../hooks";
import { averageClock, DAY_STATUS, dayTypeLabel, hoursMinutes, hoursTotals, onTimeUntilLabel } from "../logic";
import type { AttendanceDay, DayStatus } from "../types";
import { CheckInCard } from "./check-in-card";
import { DaySheet } from "./day-sheet";
import { HowCheckInWorks } from "./how-check-in-works";
import { useAttendanceToday } from "../today";

const CELL_BG: Partial<Record<DayStatus, string>> = {
  on_time: "bg-success/[0.07]",
  late: "bg-warning/[0.14]",
  missed_checkout: "bg-info/10",
  absent: "bg-danger/10",
  leave: "bg-zone-finance/10",
  holiday: "bg-signal/25",
};

export function StatusLegend({ className }: { className?: string }) {
  const shown: DayStatus[] = ["on_time", "late", "missed_checkout", "absent", "leave", "holiday"];
  return (
    <ul className={cn("flex flex-wrap gap-x-4 gap-y-1.5 text-[12px] text-muted-foreground", className)} aria-label="Legend">
      {shown.map((s) => (
        <li key={s} className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-full" style={{ background: DAY_STATUS[s].color }} aria-hidden />
          {DAY_STATUS[s].label}
        </li>
      ))}
    </ul>
  );
}

export function MyAttendance() {
  const [month, setMonth] = React.useState(() => companyTodayDate());
  const key = monthKey(month);
  const q = useMonthAttendance(key);
  const [selected, setSelected] = React.useState<AttendanceDay | null>(null);
  const today = useAttendanceToday(); // the server's work day (at 1 AM, the evening's date)
  const hours = useWorkHours();
  // The regular hours of a day under today's schedule (each day keeps the value fixed at its first check-in).
  const regular = hoursMinutes(useRegularMinutes());

  const days = q.data ?? [];
  const counted = days.filter((d) => !["future", "weekend", "holiday"].includes(d.status));
  const present = counted.filter((d) => ["on_time", "late", "missed_checkout"].includes(d.status)).length;
  const late = counted.filter((d) => d.status === "late").length;
  const leave = counted.filter((d) => d.status === "leave").length;
  const absent = counted.filter((d) => d.status === "absent").length;
  const avgIn = averageClock(counted.filter((d) => d.checkIn).map((d) => d.checkIn!));
  // Hours count on every day (weekends and holidays too): the month's totals are the sum of the stored day totals.
  const totals = hoursTotals(days);
  const withHours = days.filter((d) => d.sessions?.length || d.hours);

  return (
    <div className="grid gap-6">
      <CheckInCard />
      <HowCheckInWorks />

      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
        <StatCard label="Days present" value={q.isPending ? "—" : present} hint={`of ${counted.length} working days this month`} icon={<CalendarCheck />} accent="var(--success)" />
        <StatCard label="Late days" value={q.isPending ? "—" : late} hint={hours ? `checked in after ${onTimeUntilLabel(hours)}` : "after the grace period"} icon={<TimerReset />} accent="var(--warning)" />
        <StatCard label="Leave days" value={q.isPending ? "—" : leave} hint="approved leave" icon={<Palmtree />} accent="var(--zone-finance)" />
        <StatCard label="Usual check-in time" value={q.isPending ? "—" : avgIn ? formatClock(avgIn) : "—"} hint={absent ? `${absent} absent day${absent > 1 ? "s" : ""}` : "no absences"} icon={<Clock />} accent="var(--zone-work)" />
      </div>

      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
        <StatCard label="Worked" value={q.isPending ? "—" : hoursMinutes(totals.workedMinutes)} hint="closed sessions this month" icon={<Hourglass />} accent="var(--zone-work)" />
        <StatCard label="Regular" value={q.isPending ? "—" : hoursMinutes(totals.regularMinutes)} hint={`the regular hours of each day (now ${regular})`} icon={<Clock />} accent="var(--success)" />
        <StatCard label="Additional" value={q.isPending ? "—" : hoursMinutes(totals.additionalMinutes)} hint="above that · information only" icon={<Plus />} accent="var(--info)" />
        <StatCard label="Checked out automatically" value={q.isPending ? "—" : totals.autoCheckouts} hint="after 30 minutes without activity" icon={<TimerOff />} accent="var(--muted-foreground)" />
      </div>

      <Card>
        <CardHeader className="flex-wrap">
          <div>
            <CardTitle>My month</CardTitle>
            <p className="text-[13px] text-muted-foreground">Click a day to see its details. If a past day is wrong or missing, you can ask for a correction there.</p>
          </div>
          <StatusLegend />
        </CardHeader>
        <CardContent>
          {q.isError ? (
            <ErrorState error={q.error} onRetry={() => q.refetch()} />
          ) : q.isPending ? (
            <Skeleton className="h-[520px] w-full rounded-xl" />
          ) : (
            <MonthCalendar
              month={month}
              onMonthChange={(d) => setMonth(monthKey(d) > monthKey(addMonths(new Date(), 2)) ? month : d)}
              minRowHeight={84}
              selected={selected?.date}
              onSelect={(iso) => {
                const d = days.find((x) => x.date === iso);
                if (d && iso <= today && (d.status !== "weekend" || d.sessions?.length) && d.status !== "future") setSelected(d);
                else if (d && iso === today) setSelected(d);
              }}
              dayClassName={(_, iso) => {
                const d = days.find((x) => x.date === iso);
                return d ? CELL_BG[d.status] : undefined;
              }}
              renderDay={(_, iso) => {
                const d = days.find((x) => x.date === iso);
                if (!d || d.status === "future" || (d.status === "weekend" && !d.sessions?.length)) return null;
                return (
                  <div className="mt-1 grid gap-0.5">
                    <span className="flex items-center gap-1">
                      <span className="size-1.5 shrink-0 rounded-full" style={{ background: DAY_STATUS[d.status].color }} aria-hidden />
                      <span className="hidden truncate text-[11px] font-medium sm:inline">{d.note && (d.status === "holiday" || d.status === "leave") ? d.note : DAY_STATUS[d.status].label}</span>
                    </span>
                    {d.checkIn && (
                      <span className="hidden text-[11px] leading-[1.35] text-muted-foreground tabular lg:grid">
                        <span className="whitespace-nowrap">In {formatTime(d.checkIn)}</span>
                        <span className="whitespace-nowrap">Out {d.checkOut ? formatTime(d.checkOut) : "…"}</span>
                      </span>
                    )}
                    {d.hours && d.hours.workedMinutes > 0 && <span className="hidden text-[11px] font-medium tabular sm:inline">{hoursMinutes(d.hours.workedMinutes)}</span>}
                    {!!d.autoCheckouts && <TimerOff className="hidden size-3 text-info sm:block" aria-label={`Checked out automatically × ${d.autoCheckouts}`} />}
                    {d.status === "missed_checkout" && <LogOut className="hidden size-3 text-info sm:block" aria-label="Closed automatically" />}
                    {d.status === "absent" && <CalendarX2 className="hidden size-3 text-danger sm:block" aria-hidden />}
                  </div>
                );
              }}
            />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div>
            <CardTitle>Hours by day</CardTitle>
            <p className="text-[13px] text-muted-foreground">Worked time is the sum of the day&apos;s closed sessions. The regular hours of each day (now {regular}, fixed for a day at its first check-in) count as regular; anything above is additional, for information only. The same rule applies on weekends and holidays.</p>
          </div>
        </CardHeader>
        <CardContent>
          <DataTable
            rows={q.isPending ? undefined : withHours}
            loading={q.isPending}
            rowKey={(d) => d.date}
            onRowClick={(d) => setSelected(d)}
            dense
            empty={<p className="py-6 text-center text-[13px] text-muted-foreground">No sessions this month yet.</p>}
            columns={[
              { key: "date", header: "Day", cell: (d) => <span className="whitespace-nowrap">{formatDate(d.date)}</span>, sortValue: (d) => d.date },
              {
                key: "type",
                header: "Day type",
                cell: (d) => {
                  const type = dayTypeLabel(d);
                  return type ? <span className="text-[12.5px] text-muted-foreground">{type}</span> : <StatusBadge label={DAY_STATUS[d.status].label} tone={DAY_STATUS[d.status].tone} />;
                },
              },
              { key: "sessions", header: "Sessions", align: "right", hideOnMobile: true, cell: (d) => <span className="tabular">{d.sessions?.length ?? 0}</span> },
              { key: "worked", header: "Worked", align: "right", cell: (d) => <span className="tabular">{hoursMinutes(d.hours?.workedMinutes ?? 0)}</span>, sortValue: (d) => d.hours?.workedMinutes ?? 0 },
              { key: "regular", header: "Regular", align: "right", cell: (d) => <span className="tabular">{hoursMinutes(d.hours?.regularMinutes ?? 0)}</span> },
              { key: "additional", header: "Additional", align: "right", cell: (d) => <span className="tabular">{hoursMinutes(d.hours?.additionalMinutes ?? 0)}</span> },
              { key: "auto", header: "Auto check-outs", align: "right", hideOnMobile: true, cell: (d) => <span className="tabular">{d.autoCheckouts ?? 0}</span> },
            ]}
            footer={
              <div className="flex flex-wrap justify-end gap-x-5 gap-y-1 px-3 py-2 text-[12.5px] tabular">
                <span>
                  <span className="text-muted-foreground">Month: worked</span> {hoursMinutes(totals.workedMinutes)}
                </span>
                <span>
                  <span className="text-muted-foreground">regular</span> {hoursMinutes(totals.regularMinutes)}
                </span>
                <span>
                  <span className="text-muted-foreground">additional</span> {hoursMinutes(totals.additionalMinutes)}
                </span>
                <span>
                  <span className="text-muted-foreground">auto check-outs</span> {totals.autoCheckouts}
                </span>
              </div>
            }
          />
        </CardContent>
      </Card>

      <DaySheet day={selected} onClose={() => setSelected(null)} />
    </div>
  );
}
