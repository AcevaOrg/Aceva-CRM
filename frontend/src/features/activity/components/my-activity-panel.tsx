"use client";
import * as React from "react";
import Link from "next/link";
import { Activity, AppWindow, ArrowRight, MonitorSmartphone, Moon, Timer } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useCompanion } from "@/lib/companion";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { StatCard } from "@/components/shared/metrics";
import { CardsSkeleton, EmptyState, QueryState } from "@/components/shared/states";
import { Timeline } from "@/components/shared/timeline";
import { useLoginHistory } from "@/features/auth/hooks";
import { isLive } from "@/lib/api/http";
import { formatDateTime, formatTime, isoDay } from "@/lib/dates";
import { minutesToHours } from "@/lib/format";
import { useMyActivity } from "../hooks";
import { groupEvents, groupScreens } from "../group";
import { CountBadge, TimesList } from "./activity-bits";
import { SummaryBlock, eventItem } from "./timeline-panel";

/** Is the Aceva browser companion installed and connected, and what exactly it last reported (so the person sees what is sent). */
function CompanionCard() {
  const companion = useCompanion();
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle className="flex items-center gap-2">
            <AppWindow className="size-4" /> Browser companion
            <Badge tone={companion.installed ? "success" : "neutral"} dot>
              {companion.installed ? "Connected" : "Not installed"}
            </Badge>
          </CardTitle>
          <CardDescription>
            A small browser extension that tells the system the name of the website that is in front, for example github.com, while you are signed in to Aceva. With its optional Windows helper it also reports the name of the program in front, for example Microsoft Excel, and that window&apos;s title. A web page cannot see other tabs or programs by itself.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="grid gap-2 text-[13px]">
        {companion.installed ? (
          <p>
            Version {companion.version ?? "unknown"}.{" "}
            {companion.host === undefined
              ? "Nothing reported yet in this session."
              : companion.host === null
                ? "Last report: another app, or a browser page that is not a website."
                : `Last report: ${companion.host}${companion.at ? ` at ${formatTime(new Date(companion.at).toISOString())}` : ""}.`}
          </p>
        ) : (
          <p className="text-muted-foreground">Not installed on this browser, so only the Aceva tab itself is tracked. Ask the CTO to install it on your work computer.</p>
        )}
        {companion.installed && (
          <p>
            <span className="font-medium">Windows helper:</span>{" "}
            {companion.helper
              ? companion.app === undefined
                ? "connected. Nothing reported yet in this session."
                : companion.app === null
                  ? "connected. Last report: no program (the screen is locked, or a system window)."
                  : `connected. Last report: ${companion.app}${companion.appTitle ? ` (window title: ${companion.appTitle})` : ""}${companion.appAt ? ` at ${formatTime(new Date(companion.appAt).toISOString())}` : ""}.`
              : "not installed, so only websites are reported, not other programs."}
          </p>
        )}
        <p className="text-muted-foreground">It sends only the site&apos;s name and, with the Windows helper, the program&apos;s name and its window title (for example a document name): never a page title or the content of any window, nothing from private windows, and no title at all for browsers and password managers. Email addresses, links and long numbers in a title are hidden before anything is stored. It sends nothing when no Aceva tab is signed in. Each report is recorded as &quot;In front: …&quot; and you can see all of them in your own activity history.</p>
      </CardContent>
    </Card>
  );
}

/** "My activity": what the system recorded about you (everyone can see their own). */
export function MyActivityPanel() {
  const query = useMyActivity();
  const history = useLoginHistory();
  return (
    <QueryState query={query} skeleton={<CardsSkeleton count={3} />}>
      {(d) => {
        const today = isoDay(new Date());
        const todayEvents = d.events.filter((e) => isoDay(e.at) === today);
        // Mock: `today` is the seeded summary, so this tab's own heartbeats are added on top. Live (Module 4): the
        // server works `today` out from every heartbeat already, so adding them again would count them twice.
        const beats = isLive("m4") ? [] : d.heartbeats;
        const activeBeats = beats.filter((b) => b.active).length;
        return (
          <div className="grid gap-6">
            <div className="grid gap-4 sm:grid-cols-3">
              <StatCard label="Active today" value={minutesToHours((d.today?.activeMinutes ?? 0) + activeBeats)} icon={<Activity />} accent="var(--signal)" hint="mouse or keyboard used" />
              <StatCard label="Idle today" value={minutesToHours((d.today?.idleMinutes ?? 0) + (beats.length - activeBeats))} icon={<Moon />} accent="var(--warning)" hint="5 min or more without input" />
              <StatCard label="Screens opened this session" value={d.liveScreens.length} icon={<MonitorSmartphone />} accent="var(--zone-control)" hint="recorded live as you click" />
            </div>

            <div className="grid gap-6 lg:grid-cols-2">
              <Card>
                <CardHeader>
                  <div>
                    <CardTitle>This session, live</CardTitle>
                    <CardDescription>Every screen you open sends one small event. Nothing else is read.</CardDescription>
                  </div>
                </CardHeader>
                <CardContent>
                  {d.liveScreens.length ? (
                    // A screen opened again and again is ONE row: how many times, when it was opened last, and every time.
                    <Timeline
                      items={groupScreens(d.liveScreens).slice(0, 10).map((s, i) => ({
                        id: `live_${s.screen}`,
                        icon: <MonitorSmartphone />,
                        color: i === 0 ? "var(--signal-foreground)" : "var(--zone-control)",
                        title: (
                          <>
                            Opened {s.screen}
                            <CountBadge count={s.count} />
                          </>
                        ),
                        meta:
                          s.count > 1 ? (
                            <span>
                              {i === 0 && "Now · "}opened at <TimesList times={s.times} />
                            </span>
                          ) : i === 0 ? (
                            "Now"
                          ) : undefined,
                        time: s.count > 1 ? `last ${formatTime(s.last)}` : formatTime(s.last),
                      }))}
                    />
                  ) : (
                    <EmptyState compact title="Nothing yet" description="Open a few pages; they appear here." />
                  )}
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <div>
                    <CardTitle>Today</CardTitle>
                    <CardDescription>Your check-in next to your first login, and the day so far.</CardDescription>
                  </div>
                </CardHeader>
                <CardContent className="grid gap-5">
                  {d.today ? <SummaryBlock s={d.today} /> : <p className="text-[13px] text-muted-foreground">No summary yet for today. It is built every night.</p>}
                  {todayEvents.length > 0 && <Timeline items={groupEvents(todayEvents, "desc").slice(0, 6).map(eventItem)} />}
                </CardContent>
              </Card>
            </div>

            <CompanionCard />

            <Card>
              <CardHeader>
                <div>
                  <CardTitle>Recent logins</CardTitle>
                  <CardDescription>Spot anything you don&apos;t recognise? Sign out that device and tell the CTO (security).</CardDescription>
                </div>
                <Button asChild variant="outline" size="sm">
                  <Link href="/account?tab=devices">
                    <Timer /> My devices <ArrowRight />
                  </Link>
                </Button>
              </CardHeader>
              <CardContent>
                <ul className="divide-y divide-border">
                  {(history.data ?? []).slice(0, 5).map((h) => (
                    <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-[13px]">
                      <span className="tabular">{formatDateTime(h.at)}</span>
                      <span className="text-muted-foreground">
                        {h.success ? "Signed in" : "Wrong password"} · {h.device} · {h.city}
                      </span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          </div>
        );
      }}
    </QueryState>
  );
}
