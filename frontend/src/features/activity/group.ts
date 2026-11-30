/**
 * Repeated activity is shown as ONE row that says how many times it happened and when (the Activity screens: My activity,
 * Timeline, Search). This changes only what is listed: every record is still kept as it is (tracking data is insert-only), and
 * the day's totals (active time, actions) are not affected.
 *
 * Two records are "the same thing" when they are on the same day and have the same person, action, module, target, words,
 * source and place (city and device). A record that carries a change (old and new value) or is a security event is never
 * merged: each of those stands alone.
 */
import { isoDay } from "@/lib/dates";
import type { ActivityAction, ActivityEvent } from "./types";

export interface EventGroup {
  /** The id of the newest record of the group: a stable key for lists. */
  id: string;
  /** The newest record of the group: its words, place and device are the ones shown. */
  event: ActivityEvent;
  /** How many times it happened that day (1 when it happened once). */
  count: number;
  /** Every time it happened, oldest first (ISO). */
  times: string[];
}

const NEVER_GROUPED: ReadonlySet<ActivityAction> = new Set<ActivityAction>(["security"]);

/** What makes two records "the same thing", or null when this record is never merged with another. */
function sameThing(e: ActivityEvent): string | null {
  if (NEVER_GROUPED.has(e.action) || e.changes?.length) return null;
  return [isoDay(e.at), e.empId, e.action, e.module, e.target ?? "", e.description, e.source, e.city ?? "", e.device ?? "", e.how ?? ""].join("\u0000");
}

/**
 * Merges repeats. `order` is how the list is read: "desc" newest first (My activity, Search), "asc" oldest first (the day's
 * timeline). A merged row sits where its NEWEST record is, and shows that record's time; every time is in `times`.
 */
export function groupEvents(events: readonly ActivityEvent[], order: "asc" | "desc" = "desc"): EventGroup[] {
  const known = new Map<string, EventGroup>();
  const rows: EventGroup[] = [];
  for (const e of events) {
    const key = sameThing(e);
    const group = key ? known.get(key) : undefined;
    if (group) {
      group.count += 1;
      group.times.push(e.at);
      if (e.at > group.event.at) {
        group.event = e;
        group.id = e.id;
      }
      continue;
    }
    const created: EventGroup = { id: e.id, event: e, count: 1, times: [e.at] };
    if (key) known.set(key, created);
    rows.push(created);
  }
  for (const r of rows) r.times.sort();
  rows.sort((a, b) => (order === "asc" ? a.event.at.localeCompare(b.event.at) : b.event.at.localeCompare(a.event.at)));
  return rows;
}

/** The same idea for plain screen openings ("Opened Tasks" in this session): one row per screen, with how many times and when. */
export interface ScreenGroup {
  screen: string;
  count: number;
  /** Every time it was opened, oldest first (ISO). */
  times: string[];
  /** The newest time. */
  last: string;
}

export function groupScreens(opened: readonly { at: string; screen: string }[]): ScreenGroup[] {
  const known = new Map<string, ScreenGroup>();
  for (const o of opened) {
    const g = known.get(o.screen) ?? { screen: o.screen, count: 0, times: [], last: o.at };
    g.count += 1;
    g.times.push(o.at);
    if (o.at > g.last) g.last = o.at;
    known.set(o.screen, g);
  }
  const rows = [...known.values()];
  for (const r of rows) r.times.sort();
  return rows.sort((a, b) => b.last.localeCompare(a.last));
}
