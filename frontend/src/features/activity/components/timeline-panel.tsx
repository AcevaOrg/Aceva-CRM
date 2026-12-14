"use client";
import * as React from "react";
import { Moon, TriangleAlert, UserSearch } from "lucide-react";
import { SegmentedControl } from "@/components/ui/controls";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { EmployeeSelect } from "@/components/shared/pickers";
import { EmpChip } from "@/components/shared/emp-chip";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/shared/states";
import { useLookup } from "@/hooks/use-directory";
import { useUrlState } from "@/hooks/use-url-state";
import { descendantsOf } from "@/lib/auth/scope";
import { useViewer } from "@/lib/auth/viewer";
import { companyToday, formatHour, formatTime, formatWeekdayLong, hoursIntoCompanyDay } from "@/lib/dates";
import { minutesLabel } from "@/lib/format";
import { useTimeline } from "../hooks";
import type { EventGroup } from "../group";
import { LONG_IDLE_MINUTES, timelineRows, type TimelineRow } from "../timeline-view";
import type { ActivityEvent, BrowserDay, DailySummary } from "../types";
import { ACTION_META, SourceChip, TimesList } from "./activity-bits";
import { ActivityList, type ActivityRow } from "./activity-list";

/** One person, one day, the latest at the top (plan §8 "Employee timeline"). */
export function TimelinePanel() {
  const viewer = useViewer();
  const lookup = useLookup();
  const [emp, setEmp] = useUrlState<string>("emp", "");
  const [date, setDate] = useUrlState<string>("date", companyToday());
  const query = useTimeline(emp, date);
  if (!viewer) return null;
  const team = new Set(descendantsOf(viewer.employee.empId, lookup.employees));

  return (
    <div className="grid grid-cols-1 gap-5">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Person" htmlFor="tl-emp" className="w-full grid-cols-[minmax(0,1fr)] sm:w-80">
          <EmployeeSelect id="tl-emp" value={emp} onChange={setEmp} filter={(e) => team.has(e.empId)} placeholder="Choose someone in your team" />
        </Field>
        <Field label="Day" htmlFor="tl-date">
          <Input id="tl-date" type="date" value={date} max={companyToday()} onChange={(e) => setDate(e.target.value || companyToday())} />
        </Field>
      </div>

      {!emp ? (
        <EmptyState icon={<UserSearch />} title="Choose a person" description="See their logins, screens, actions and idle time for one day, the latest first." />
      ) : query.isPending ? (
        <ListSkeleton rows={6} />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => query.refetch()} />
      ) : (
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]">
          <div className="grid grid-cols-1 content-start gap-4">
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
          {/* A new person or day starts again at the short view. */}
          <TimelineCard key={`${emp}:${date}`} events={query.data.events} summary={query.data.summary} />
        </div>
      )}
    </div>
  );
}

type View = "important" | "all";

/** The day, newest first: the important events to begin with, everything when asked. */
function TimelineCard({ events, summary }: { events: ActivityEvent[] | null; summary?: DailySummary }) {
  const [view, setView] = React.useState<View>("important");
  const rows = timelineRows(events ?? [], summary?.idleSpans);
  const important = rows.filter((r) => r.important);
  const hidden = rows.length - important.length;
  const shown = view === "all" ? rows : important;

  return (
    <Card>
      <CardHeader className="flex-wrap gap-3">
        <div>
          <CardTitle>Timeline</CardTitle>
          <p className="text-[12px] text-muted-foreground">Latest at the top</p>
        </div>
        {!!events?.length && (
          <SegmentedControl<View>
            size="sm"
            ariaLabel="What the timeline lists"
            value={view}
            onChange={setView}
            options={[
              { value: "important", label: `Important (${important.length})` },
              { value: "all", label: `Everything (${rows.length})` },
            ]}
          />
        )}
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-2">
        {events === null ? (
          <p className="rounded-lg bg-muted px-3 py-3 text-[13px] text-muted-foreground">You see the daily summary. The full timeline of screens and actions is visible to the managers above this person (CTO, Director) and the CEO / Founder / Owner.</p>
        ) : events.length === 0 ? (
          <EmptyState compact title="No events" description="Nothing was recorded for this person on this day." />
        ) : (
          <>
            {view === "important" && hidden > 0 && (
              <p className="text-[12px] text-muted-foreground">
                Sign-ins, work, refused or security events and idle time of {LONG_IDLE_MINUTES} min or more. {hidden} screen changes, window changes and short breaks are under Everything.
              </p>
            )}
            {shown.length ? (
              <ActivityList key={view} label="Timeline" rows={shown.map(timelineRow)} />
            ) : (
              <EmptyState compact title="Nothing important" description="Only screen and window changes were recorded. Choose Everything to see them." />
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function timelineRow(row: TimelineRow): ActivityRow {
  if (row.kind === "event") return eventRow(row.group);
  const length = minutesLabel(row.minutes);
  return {
    id: row.id,
    time: formatTime(row.from),
    icon: <Moon />,
    color: "var(--warning)",
    text: `Idle ${length}`,
    details: <p>No mouse or keyboard from {formatTime(row.from)} to {formatTime(row.to)}.</p>,
    muted: true,
  };
}

/** Day summary + the check-in vs first-login comparison (plan §11 link with tracking). */
export function SummaryBlock({ s }: { s: DailySummary }) {
  const gap = s.checkIn && s.firstLogin ? Math.round((new Date(s.firstLogin).getTime() - new Date(s.checkIn).getTime()) / 60_000) : 0;
  return (
    <div className="grid gap-4">
      <dl className="grid grid-cols-3 gap-x-3 gap-y-2.5 text-[13px] sm:grid-cols-4">
        {[
          ["Check-in", s.checkIn ? formatTime(s.checkIn) : "—"],
          ["First login", s.firstLogin ? formatTime(s.firstLogin) : "—"],
          ["Last logout", s.lastLogout ? formatTime(s.lastLogout) : "Not yet"],
          ["Actions", String(s.actions)],
          ["Active", minutesLabel(s.activeMinutes)],
          ["Idle", minutesLabel(s.idleMinutes)],
          ["Tasks touched", String(s.tasksTouched)],
        ].map(([k, v]) => (
          <div key={k}>
            <dt className="text-[11.5px] text-muted-foreground">{k}</dt>
            <dd className="font-semibold tabular">{v}</dd>
          </div>
        ))}
      </dl>
      <DayStrip s={s} />
      {gap > 30 && (
        <p className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/12 px-3 py-2 text-[12.5px]">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-[oklch(0.6_0.14_70)]" />
          Checked in at {formatTime(s.checkIn!)} but first logged in at {formatTime(s.firstLogin!)}: a gap of {minutesLabel(gap)}.
        </p>
      )}
    </div>
  );
}

/** The lines of one list under "Browser and programs". */
interface Usage {
  key: string;
  label: string;
  minutes: number;
  color: string;
  /** Window titles of a program: folded away until asked for. */
  titles?: { title: string; minutes: number }[];
}

type UsageList = "screens" | "sites" | "apps";
const TOP = 5;

function UsageBar({ u, most, duration }: { u: Usage; most: number; duration: (m: number) => string }) {
  return (
    <div className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_4.5rem] items-center gap-2 text-[12.5px]">
      <span className="truncate" title={u.label}>{u.label}</span>
      <span className="h-2 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${u.label}: ${duration(u.minutes)}`}>
        <span className={`block h-full rounded-full ${u.color}`} style={{ width: `${Math.max(4, (u.minutes / most) * 100)}%` }} />
      </span>
      <span className="text-right text-muted-foreground tabular">{duration(u.minutes)}</span>
    </div>
  );
}

/** Where the Aceva tab spent the day: time in the background, and about how long each screen, website and program was in front. */
export function BrowserDayBlock({ b }: { b: BrowserDay }) {
  // A short absence rounds to 0 minutes: say "under 1 min" rather than "0m" next to "away 1 time".
  const away = (m: number) => (m === 0 && b.awayCount > 0 ? "under 1 min" : minutesLabel(m));
  const duration = (m: number) => (m === 0 ? "under 1 min" : minutesLabel(m));
  const hasSites = Boolean(b.sites?.length || b.elsewhereMinutes);
  const hasApps = Boolean(b.apps?.length);

  const lists: Record<UsageList, Usage[]> = {
    screens: b.screens.map((x) => ({ key: x.screen, label: x.screen, minutes: x.minutes, color: "bg-zone-control" })),
    sites: [
      ...(b.sites ?? []).map((x) => ({ key: x.host, label: x.own ? "Aceva" : x.host, minutes: x.minutes, color: x.own ? "bg-zone-control" : "bg-warning" })),
      ...(b.elsewhereMinutes ? [{ key: "elsewhere", label: "Another app or browser page", minutes: b.elsewhereMinutes, color: "bg-muted-foreground/50" }] : []),
    ].sort((x, y) => y.minutes - x.minutes),
    apps: (b.apps ?? []).map((x) => ({ key: x.app, label: x.app, minutes: x.minutes, color: "bg-zone-sales", titles: x.titles })),
  };
  const tabs = (
    [
      { value: "screens", label: "Screens" },
      { value: "sites", label: "Websites" },
      { value: "apps", label: "Programs" },
    ] as const
  ).filter((t) => lists[t.value].length > 0);

  const [chosen, setChosen] = React.useState<UsageList>("screens");
  const [all, setAll] = React.useState(false);
  const current = tabs.find((t) => t.value === chosen)?.value ?? tabs[0]?.value;
  const items = current ? lists[current] : [];
  const most = Math.max(1, ...items.map((u) => u.minutes));

  return (
    <div className="grid gap-3">
      <p className="text-[12.5px]">
        Away from the Aceva tab: <span className="font-semibold tabular">{away(b.awayMinutes)}</span>
        <span className="text-muted-foreground">
          {" "}
          · {b.awayCount} {b.awayCount === 1 ? "time" : "times"} · longest {away(b.longestAwayMinutes)}
        </span>
      </p>
      {current && (
        <>
          {tabs.length > 1 && (
            <SegmentedControl<UsageList>
              size="sm"
              ariaLabel="Time in front, by"
              className="w-full"
              value={current}
              onChange={(v) => {
                setChosen(v);
                setAll(false);
              }}
              options={[...tabs]}
            />
          )}
          <ul className="grid grid-cols-1 gap-1.5" aria-label={tabs.find((t) => t.value === current)?.label}>
            {(all ? items : items.slice(0, TOP)).map((u) => (
              <li key={u.key} className="grid grid-cols-1 gap-1">
                <UsageBar u={u} most={most} duration={duration} />
                {!!u.titles?.length && (
                  <details className="pl-4 text-[12px] text-muted-foreground">
                    <summary className="w-fit cursor-pointer hover:text-foreground">
                      {u.titles.length} window {u.titles.length === 1 ? "title" : "titles"}
                    </summary>
                    <ul className="mt-1 grid grid-cols-1 gap-0.5">
                      {u.titles.map((t) => (
                        <li key={t.title} className="grid grid-cols-[minmax(0,1fr)_4.5rem] gap-2">
                          <span className="truncate" title={t.title}>{t.title}</span>
                          <span className="text-right tabular">{duration(t.minutes)}</span>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            ))}
          </ul>
          {items.length > TOP && (
            <button type="button" className="w-fit text-[12.5px] font-medium text-primary hover:underline" aria-expanded={all} onClick={() => setAll((v) => !v)}>
              {all ? `Show top ${TOP}` : `Show all ${items.length}`}
            </button>
          )}
        </>
      )}
      <details className="text-[11.5px] text-muted-foreground">
        <summary className="w-fit cursor-pointer font-medium hover:text-foreground">What is recorded here?</summary>
        <div className="mt-1.5 grid gap-1.5">
          {hasApps && (
            <p>Program names and window titles come from the Windows helper on this person&apos;s computer. Email addresses, links and long numbers in a title are hidden, and browsers and password managers never have a title. Never the content of a window.</p>
          )}
          <p>
            {hasSites
              ? "Websites come from the Aceva browser companion on this person's computer. Only the site's name is recorded: never the page, its title or what was typed. Time is approximate."
              : "Without the Aceva browser companion on this person's computer, the page can only report that the Aceva tab was in the background, not which site was in front. Time on screens is approximate."}
          </p>
        </div>
      </details>
    </div>
  );
}

/**
 * 8 AM to 2 AM strip of the company day (Pakistan time; the evening shift runs 7 PM to 2 AM): signed-in time in the zone
 * colour, idle spans hatched.
 */
function DayStrip({ s }: { s: DailySummary }) {
  const [now] = React.useState(() => Date.now());
  if (!s.firstLogin) return null;
  const from = new Date(s.firstLogin).getTime();
  const start = from - (hoursIntoCompanyDay(from) - 8) * 3_600_000; // 8 AM of the first sign-in's company day
  const end = start + 18 * 3_600_000; // 2 AM the morning after
  const span = end - start;
  const pos = (t: number) => Math.max(0, Math.min(100, ((t - start) / span) * 100));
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
        {[8, 14, 20, 26].map((h) => (
          <span key={h}>{formatHour(h)}</span>
        ))}
      </div>
      <p className="mt-1 flex items-center gap-3 text-[11.5px] text-muted-foreground">
        <span className="inline-flex items-center gap-1"><span className="size-2 rounded-sm bg-zone-control" /> Signed in</span>
        <span className="inline-flex items-center gap-1"><span className="size-2 rounded-sm bg-warning" /> Idle</span>
      </p>
    </div>
  );
}

/**
 * One line of a list of activity. Something done several times that day is ONE line: "×N", the time of the newest one, and
 * every time listed when the line is opened.
 */
export function eventRow(g: EventGroup): ActivityRow {
  const e = g.event;
  const m = ACTION_META[e.action];
  const Icon = m.icon;
  return {
    id: g.id,
    time: formatTime(e.at),
    icon: <Icon />,
    color: m.color,
    text: e.description,
    count: g.count,
    badge: e.source !== "aceva" ? <SourceChip source={e.source} /> : undefined,
    details: (
      <>
        <p>{[m.label, e.module !== m.label ? e.module : "", e.city, e.device].filter(Boolean).join(" · ")}</p>
        {!!e.changes?.length && (
          <p className="flex flex-wrap gap-2">
            {e.changes.map((c) => (
              <span key={c.field} className="rounded-md bg-muted px-2 py-1 font-mono text-[11.5px] text-foreground">
                {c.field}: <span className="text-muted-foreground line-through">{c.from}</span> → {c.to}
              </span>
            ))}
          </p>
        )}
        {g.count > 1 && (
          <p>
            <span className="font-medium text-foreground">{g.count} times</span> at <TimesList times={g.times} max={30} />
          </p>
        )}
      </>
    ),
  };
}
