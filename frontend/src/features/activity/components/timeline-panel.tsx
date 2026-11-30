"use client";
import * as React from "react";
import { Moon, TriangleAlert, UserSearch } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { EmployeeSelect } from "@/components/shared/pickers";
import { EmpChip } from "@/components/shared/emp-chip";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/shared/states";
import { Timeline, type TimelineItem } from "@/components/shared/timeline";
import { useLookup } from "@/hooks/use-directory";
import { useUrlState } from "@/hooks/use-url-state";
import { descendantsOf } from "@/lib/auth/scope";
import { useViewer } from "@/lib/auth/viewer";
import { formatTime, formatWeekdayLong, isoDay } from "@/lib/dates";
import { minutesToHours } from "@/lib/format";
import { useTimeline } from "../hooks";
import { groupEvents, type EventGroup } from "../group";
import type { ActivityEvent, BrowserDay, DailySummary } from "../types";
import { ACTION_META, CountBadge, SourceChip, TimesList } from "./activity-bits";

/** One person, one day, in order (plan §8 "Employee timeline"). */
export function TimelinePanel() {
  const viewer = useViewer();
  const lookup = useLookup();
  const [emp, setEmp] = useUrlState<string>("emp", "");
  const [date, setDate] = useUrlState<string>("date", isoDay(new Date()));
  const query = useTimeline(emp, date);
  if (!viewer) return null;
  const team = new Set(descendantsOf(viewer.employee.empId, lookup.employees));

  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Person" htmlFor="tl-emp" className="w-full sm:w-80">
          <EmployeeSelect id="tl-emp" value={emp} onChange={setEmp} filter={(e) => team.has(e.empId)} placeholder="Choose someone in your team" />
        </Field>
        <Field label="Day" htmlFor="tl-date">
          <Input id="tl-date" type="date" value={date} max={isoDay(new Date())} onChange={(e) => setDate(e.target.value || isoDay(new Date()))} />
        </Field>
      </div>

      {!emp ? (
        <EmptyState icon={<UserSearch />} title="Choose a person" description="See their logins, screens, actions and idle time for one day, in order." />
      ) : query.isPending ? (
        <ListSkeleton rows={6} />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => query.refetch()} />
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]">
          <div className="grid content-start gap-4">
            <Card>
              <CardHeader>
                <div className="min-w-0">
                  <EmpChip empId={emp} />
                  <p className="mt-1 text-[12.5px] text-muted-foreground">{formatWeekdayLong(`${date}T12:00`)}</p>
                </div>
              </CardHeader>
              <CardContent>
                {query.data.summary ? <SummaryBlock s={query.data.summary} /> : <p className="text-[13px] text-muted-foreground">No activity on this day.</p>}
              </CardContent>
            </Card>
            {query.data.browser && (
              <Card>
                <CardHeader>
                  <CardTitle>Browser and programs</CardTitle>
                </CardHeader>
                <CardContent>
                  <BrowserDayBlock b={query.data.browser} />
                </CardContent>
              </Card>
            )}
          </div>
          <Card>
            <CardHeader>
              <CardTitle>Timeline</CardTitle>
            </CardHeader>
            <CardContent>
              {query.data.events === null ? (
                <p className="rounded-lg bg-muted px-3 py-3 text-[13px] text-muted-foreground">You see the daily summary. The full timeline of screens and actions is visible to the managers above this person (CTO, Director) and the CEO / Founder / Owner.</p>
              ) : query.data.events.length === 0 ? (
                <EmptyState compact title="No events" description="Nothing was recorded for this person on this day." />
              ) : (
                <Timeline items={buildItems(query.data.events, query.data.summary)} />
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

/** Day summary + the check-in vs first-login comparison (plan §11 link with tracking). */
export function SummaryBlock({ s }: { s: DailySummary }) {
  const gap = s.checkIn && s.firstLogin ? Math.round((new Date(s.firstLogin).getTime() - new Date(s.checkIn).getTime()) / 60_000) : 0;
  return (
    <div className="grid gap-4">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-[13px]">
        {[
          ["Check-in", s.checkIn ? formatTime(s.checkIn) : "—"],
          ["First login", s.firstLogin ? formatTime(s.firstLogin) : "—"],
          ["Last logout", s.lastLogout ? formatTime(s.lastLogout) : "Still signed in"],
          ["Actions", String(s.actions)],
          ["Active", minutesToHours(s.activeMinutes)],
          ["Idle", minutesToHours(s.idleMinutes)],
          ["Tasks touched", String(s.tasksTouched)],
        ].map(([k, v]) => (
          <div key={k}>
            <dt className="text-[11.5px] font-medium uppercase tracking-wider text-muted-foreground">{k}</dt>
            <dd className="font-mono tabular">{v}</dd>
          </div>
        ))}
      </dl>
      <DayStrip s={s} />
      {gap > 30 && (
        <p className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/12 px-3 py-2 text-[12.5px]">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-[oklch(0.6_0.14_70)]" />
          Checked in at {formatTime(s.checkIn!)} but first logged in at {formatTime(s.firstLogin!)}: a gap of {minutesToHours(gap)}.
        </p>
      )}
    </div>
  );
}

/** Where the Aceva tab spent the day: time in the background, and about how long each screen was in front. */
export function BrowserDayBlock({ b }: { b: BrowserDay }) {
  const most = Math.max(1, ...b.screens.map((x) => x.minutes));
  // A short absence rounds to 0 minutes: say "under 1 min" rather than "0m" next to "Times away: 1".
  const away = (m: number) => (m === 0 && b.awayCount > 0 ? "under 1 min" : minutesToHours(m));
  const durationLabel = (m: number) => (m === 0 ? "under 1 min" : minutesToHours(m));
  const mostSite = Math.max(1, b.elsewhereMinutes ?? 0, ...(b.sites ?? []).map((x) => x.minutes));
  const hasSites = Boolean(b.sites?.length || b.elsewhereMinutes);
  const hasApps = Boolean(b.apps?.length);
  const mostApp = Math.max(1, ...(b.apps ?? []).map((x) => x.minutes));
  return (
    <div className="grid gap-4">
      <dl className="grid grid-cols-3 gap-x-4 gap-y-3 text-[13px]">
        {[
          ["Away from the tab", away(b.awayMinutes)],
          ["Times away", String(b.awayCount)],
          ["Longest away", away(b.longestAwayMinutes)],
        ].map(([k, v]) => (
          <div key={k}>
            <dt className="text-[11.5px] font-medium uppercase tracking-wider text-muted-foreground">{k}</dt>
            <dd className="font-mono tabular">{v}</dd>
          </div>
        ))}
      </dl>
      {b.screens.length > 0 && (
        <div>
          <p className="mb-2 text-[11.5px] font-medium uppercase tracking-wider text-muted-foreground">Time on each screen (tab in front)</p>
          <ul className="grid gap-1.5">
            {b.screens.slice(0, 8).map((x) => (
              <li key={x.screen} className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_3.5rem] items-center gap-2 text-[12.5px]">
                <span className="truncate">{x.screen}</span>
                <span className="h-2 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${x.screen}: ${minutesToHours(x.minutes)}`}>
                  <span className="block h-full rounded-full bg-zone-control" style={{ width: `${Math.max(4, (x.minutes / most) * 100)}%` }} />
                </span>
                <span className="text-right font-mono tabular text-muted-foreground">{minutesToHours(x.minutes)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {hasSites && (
        <div>
          <p className="mb-2 text-[11.5px] font-medium uppercase tracking-wider text-muted-foreground">Websites in front (browser companion)</p>
          <ul className="grid gap-1.5">
            {(b.sites ?? []).slice(0, 8).map((x) => (
              <li key={x.host} className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_4.5rem] items-center gap-2 text-[12.5px]">
                <span className="truncate">{x.own ? "Aceva" : x.host}</span>
                <span className="h-2 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${x.own ? "Aceva" : x.host}: ${durationLabel(x.minutes)}`}>
                  <span className={`block h-full rounded-full ${x.own ? "bg-zone-control" : "bg-warning"}`} style={{ width: `${Math.max(4, (x.minutes / mostSite) * 100)}%` }} />
                </span>
                <span className="text-right font-mono tabular text-muted-foreground">{durationLabel(x.minutes)}</span>
              </li>
            ))}
            {b.elsewhereMinutes ? (
              <li className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_4.5rem] items-center gap-2 text-[12.5px]">
                <span className="truncate text-muted-foreground">Another app or browser page</span>
                <span className="h-2 overflow-hidden rounded-full bg-muted" role="img" aria-label={`Another app or browser page: ${durationLabel(b.elsewhereMinutes)}`}>
                  <span className="block h-full rounded-full bg-muted-foreground/50" style={{ width: `${Math.max(4, (b.elsewhereMinutes / mostSite) * 100)}%` }} />
                </span>
                <span className="text-right font-mono tabular text-muted-foreground">{durationLabel(b.elsewhereMinutes)}</span>
              </li>
            ) : null}
          </ul>
        </div>
      )}
      {hasApps && (
        <div>
          <p className="mb-2 text-[11.5px] font-medium uppercase tracking-wider text-muted-foreground">Programs in front (Windows helper)</p>
          <ul className="grid gap-1.5">
            {(b.apps ?? []).slice(0, 8).map((x) => (
              <li key={x.app} className="grid gap-1">
                <div className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_4.5rem] items-center gap-2 text-[12.5px]">
                  <span className="truncate">{x.app}</span>
                  <span className="h-2 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${x.app}: ${durationLabel(x.minutes)}`}>
                    <span className="block h-full rounded-full bg-zone-sales" style={{ width: `${Math.max(4, (x.minutes / mostApp) * 100)}%` }} />
                  </span>
                  <span className="text-right font-mono tabular text-muted-foreground">{durationLabel(x.minutes)}</span>
                </div>
                {x.titles?.map((t) => (
                  <div key={t.title} className="grid grid-cols-[minmax(0,1fr)_4.5rem] gap-2 pl-4 text-[12px] text-muted-foreground">
                    <span className="truncate" title={t.title}>{t.title}</span>
                    <span className="text-right font-mono tabular">{durationLabel(t.minutes)}</span>
                  </div>
                ))}
              </li>
            ))}
          </ul>
          <p className="mt-1.5 text-[11.5px] text-muted-foreground">Program names and window titles come from the Windows helper on this person&apos;s computer. Email addresses, links and long numbers in a title are hidden, and browsers and password managers never have a title. Never the content of a window.</p>
        </div>
      )}
      <p className="text-[11.5px] text-muted-foreground">
        {hasSites
          ? "Websites come from the Aceva browser companion on this person's computer. Only the site's name is recorded: never the page, its title or what was typed. Time is approximate."
          : "Without the Aceva browser companion on this person's computer, the page can only report that the Aceva tab was in the background, not which site was in front. Time on screens is approximate."}
      </p>
    </div>
  );
}

/** 08:00–20:00 strip: signed-in time in the zone colour, idle spans hatched. */
function DayStrip({ s }: { s: DailySummary }) {
  const [now] = React.useState(() => Date.now());
  if (!s.firstLogin) return null;
  const day = new Date(s.firstLogin);
  const start = new Date(day).setHours(8, 0, 0, 0);
  const end = new Date(day).setHours(20, 0, 0, 0);
  const span = end - start;
  const pos = (t: number) => Math.max(0, Math.min(100, ((t - start) / span) * 100));
  const from = new Date(s.firstLogin).getTime();
  const to = s.lastLogout ? new Date(s.lastLogout).getTime() : Math.min(now, end);
  return (
    <div>
      <div className="relative h-3 overflow-hidden rounded-full bg-muted" role="img" aria-label={`Signed in ${formatTime(from)} to ${s.lastLogout ? formatTime(to) : "now"}`}>
        <span className="absolute inset-y-0 bg-zone-control" style={{ left: `${pos(from)}%`, width: `${pos(to) - pos(from)}%` }} />
        {s.idleSpans?.map((i, k) => (
          <span
            key={k}
            className="absolute inset-y-0 bg-warning/80"
            style={{
              left: `${pos(new Date(i.from).getTime())}%`,
              width: `${pos(new Date(i.to).getTime()) - pos(new Date(i.from).getTime())}%`,
              backgroundImage: "repeating-linear-gradient(45deg, transparent 0 3px, oklch(1 0 0 / 0.4) 3px 6px)",
            }}
          />
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[10.5px] text-muted-foreground tabular">
        <span>08:00</span>
        <span>12:00</span>
        <span>16:00</span>
        <span>20:00</span>
      </div>
      <p className="mt-1 flex items-center gap-3 text-[11.5px] text-muted-foreground">
        <span className="inline-flex items-center gap-1"><span className="size-2 rounded-sm bg-zone-control" /> Signed in</span>
        <span className="inline-flex items-center gap-1"><span className="size-2 rounded-sm bg-warning" /> Idle</span>
      </p>
    </div>
  );
}

/**
 * One row of a list of activity. Something done several times that day is ONE row: "N times" next to its words, the time of
 * the newest one on the right, and every time listed under it.
 */
export function eventItem(g: EventGroup): TimelineItem {
  const e = g.event;
  const m = ACTION_META[e.action];
  const Icon = m.icon;
  return {
    id: g.id,
    icon: <Icon />,
    color: m.color,
    title: (
      <>
        {e.description}
        <CountBadge count={g.count} />
      </>
    ),
    meta: (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        {m.label}{e.module !== m.label ? ` · ${e.module}` : ""}
        {e.source !== "aceva" && <SourceChip source={e.source} />}
        {e.city && <span>· {e.city}</span>}
        {e.device && <span>· {e.device}</span>}
      </span>
    ),
    body: e.changes?.length ? (
      <span className="flex flex-wrap gap-2">
        {e.changes.map((c) => (
          <span key={c.field} className="rounded-md bg-muted px-2 py-1 font-mono text-[11.5px]">
            {c.field}: <span className="text-muted-foreground line-through">{c.from}</span> → {c.to}
          </span>
        ))}
      </span>
    ) : g.count > 1 ? (
      <span className="text-[12.5px] text-muted-foreground">
        <span className="font-medium text-foreground">{g.count} times</span> at <TimesList times={g.times} />
      </span>
    ) : undefined,
    // The newest time (a repeated item also lists every time under it).
    time: g.count > 1 ? `last ${formatTime(e.at)}` : formatTime(e.at),
  };
}

function buildItems(events: ActivityEvent[], s?: DailySummary): TimelineItem[] {
  const idle: (TimelineItem & { at: string })[] = (s?.idleSpans ?? []).map((i, k) => ({
    id: `idle_${k}`,
    at: i.from,
    icon: <Moon />,
    color: "var(--warning)",
    title: `Idle ${minutesToHours(Math.round((new Date(i.to).getTime() - new Date(i.from).getTime()) / 60_000))}`,
    meta: `${formatTime(i.from)} to ${formatTime(i.to)} · no mouse or keyboard`,
    time: formatTime(i.from),
    muted: true,
  }));
  // Repeats are one row each (see ../group.ts), placed at their newest time.
  return [...groupEvents(events, "asc").map((g) => ({ ...eventItem(g), at: g.event.at })), ...idle].sort((a, b) => a.at.localeCompare(b.at));
}
