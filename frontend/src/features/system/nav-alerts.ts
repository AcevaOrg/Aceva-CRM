/**
 * The red numbers in the side bar: which entry a notification belongs to, and when it has been seen (kept apart from the
 * screen so it can be tested).
 *
 * A notification belongs to the page its link opens. That entry shows a number while it is unread, and it is marked read
 * when the person opens the page. Messages are the exception: their number is the unread messages themselves (channels too,
 * which send no notification), and a message notice is seen only when its own conversation is opened.
 */
import type { Conversation } from "@/features/comms/types";
import { matchNav } from "@/lib/nav";
import type { Notification } from "./types";

const MESSAGES = "/messages";
/** Query parameters that pick what a page shows: a link that names one is seen only there. */
const VIEW_KEYS = ["tab", "section"];

const parse = (link: string) => new URL(link, "http://link.invalid");

/** The side bar entry of a notification's link; null for no link, the Home page, or an address outside the app. */
export function sectionOf(link: string | undefined): string | null {
  if (!link?.startsWith("/")) return null;
  const { pathname } = parse(link);
  return pathname === "/" ? null : (matchNav(pathname)?.href ?? null);
}

/** Unread notifications per side bar entry. */
export function unreadBySection(list: readonly Notification[]): Record<string, number> {
  const count: Record<string, number> = {};
  for (const n of list) {
    const section = n.read ? null : sectionOf(n.link);
    if (section) count[section] = (count[section] ?? 0) + 1;
  }
  return count;
}

/** Whether the page the person is on shows what the link points to. `search` is the page's query without the "?". */
export function seenHere(link: string | undefined, pathname: string, search: string): boolean {
  const section = sectionOf(link);
  if (!section) return false;
  const target = parse(link!);
  const here = new URLSearchParams(search);
  if (VIEW_KEYS.some((k) => target.searchParams.has(k) && target.searchParams.get(k) !== here.get(k))) return false;
  // The page itself, or the section's own page, which lists what is under it. A conversation has to be opened.
  return pathname === target.pathname || (pathname === section && section !== MESSAGES);
}

export function unreadMessages(conversations: readonly Pick<Conversation, "unread">[]): number {
  return conversations.reduce((total, c) => total + c.unread, 0);
}

export interface NavAlertSources {
  /** Unread notifications per entry. */
  notices?: Record<string, number>;
  /** Unread messages in all conversations. */
  messages?: number;
  /** Items waiting for this person's decision. */
  approvals?: number;
  /** All unread notifications, as the server counts them. */
  total?: number;
}

/** The number on one side bar entry (0 = none). */
export function navBadge(href: string, { notices, messages, approvals, total }: NavAlertSources): number {
  if (href === "/notifications") return total ?? 0;
  if (href === MESSAGES && messages) return messages;
  if (href === "/approvals" && approvals) return approvals;
  return notices?.[href] ?? 0;
}

export const badgeText = (count: number) => (count > 99 ? "99+" : String(count));
