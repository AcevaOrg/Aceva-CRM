/**
 * Pop-ups for new notifications (the rules, kept apart from the screen so they can be tested).
 *
 * A pop-up is shown for a notification that arrives while the person is signed in with the tab open: not for the ones that were
 * already there when the page opened (the bell counts those), and not for one the person has already read.
 */
import type { Notification } from "./types";

/** How often the bell looks for new notifications while the tab is open (milliseconds). */
export const NOTIFICATION_POLL_MS = 30_000;

/** One pop-up each for up to this many new notifications; more than that become a single "N new notifications" pop-up. */
export const MAX_SEPARATE_POPUPS = 3;

/** The unread notifications whose ids were not there at the last look, oldest first (so the newest ends up on top). */
export function newArrivals(seen: ReadonlySet<string>, list: readonly Notification[]): Notification[] {
  return list.filter((n) => !n.read && !seen.has(n.id)).sort((a, b) => a.at.localeCompare(b.at));
}

export type PopupPlan = { kind: "none" } | { kind: "each"; items: Notification[] } | { kind: "summary"; count: number };

/**
 * What to show for a batch of arrivals. `here` is the page the person is on (path and query): a notification whose link is that
 * very page needs no pop-up, the person is already looking at it (a new message in the conversation that is open).
 */
export function popupPlan(arrivals: readonly Notification[], here: string): PopupPlan {
  const worth = arrivals.filter((n) => !n.link || n.link !== here);
  if (worth.length === 0) return { kind: "none" };
  if (worth.length <= MAX_SEPARATE_POPUPS) return { kind: "each", items: worth };
  return { kind: "summary", count: worth.length };
}
