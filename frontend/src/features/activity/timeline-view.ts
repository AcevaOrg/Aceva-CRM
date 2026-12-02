/**
 * What the day's timeline lists. The short view ("Important") is what a manager reads: sign-ins, work, exports, refused
 * and security events, and long idle stretches. Opening a screen and changing the window in front happen all day, so they
 * are only in "Everything" (their time is totalled in "Browser and programs"). This changes only what is listed: every
 * record is still kept as it is.
 */
import { groupEvents, type EventGroup } from "./group";
import type { ActivityAction, ActivityEvent, IdleSpan } from "./types";

const ROUTINE: ReadonlySet<ActivityAction> = new Set<ActivityAction>(["screen_view", "browser"]);

/** Moving around: a screen opened, or the website, program or tab in front changed. */
export const isRoutine = (action: ActivityAction) => ROUTINE.has(action);

/** In the short view an idle stretch is listed from this many minutes. The day bar shows every one. */
export const LONG_IDLE_MINUTES = 15;

export type TimelineRow =
  | { kind: "event"; id: string; at: string; important: boolean; group: EventGroup }
  | { kind: "idle"; id: string; at: string; important: boolean; from: string; to: string; minutes: number };

/** The whole day, newest first: the latest is at the top. Repeats are one row each (see group.ts), placed at their newest time. */
export function timelineRows(events: readonly ActivityEvent[], idle: readonly IdleSpan[] = []): TimelineRow[] {
  const rows: TimelineRow[] = [
    ...groupEvents(events, "desc").map((group): TimelineRow => ({ kind: "event", id: group.id, at: group.event.at, important: !isRoutine(group.event.action), group })),
    ...idle.map((span, k): TimelineRow => {
      const minutes = Math.round((Date.parse(span.to) - Date.parse(span.from)) / 60_000);
      return { kind: "idle", id: `idle_${k}`, at: span.from, important: minutes >= LONG_IDLE_MINUTES, from: span.from, to: span.to, minutes };
    }),
  ];
  return rows.sort((a, b) => b.at.localeCompare(a.at));
}
