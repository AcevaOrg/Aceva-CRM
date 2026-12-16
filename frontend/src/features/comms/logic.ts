/**
 * Pure communication rules (plan §19). Mirrored on the server; unit-test these.
 */
import { formatDistanceStrict } from "date-fns";
import { COMMS_FILE_MAX_BYTES, mentionsAll } from "@aceva/contracts";
import { isLive } from "@/lib/api/http";
import type { Employee } from "@/types";
import { isTopLevelRole } from "@/types";
import { companyDayLabel, formatTime, formatWeekdayLong, isoDay, isSameCompanyDay } from "@/lib/dates";
import type { Meeting, MeetingChanges, Message } from "./types";

/**
 * File sharing limits (plan §19: file-type and size limits). Live: the server's rules (PDF, PNG, JPEG, Word and ZIP, 10 MB,
 * recognised from the content); the demo keeps its wider list.
 */
const LIVE_FILES = isLive("m14");
export const FILE_LIMIT_BYTES = LIVE_FILES ? COMMS_FILE_MAX_BYTES : 25 * 1024 * 1024;
export const ALLOWED_EXTENSIONS = LIVE_FILES ? ["pdf", "png", "jpg", "jpeg", "docx", "zip"] : ["pdf", "docx", "xlsx", "pptx", "csv", "txt", "png", "jpg", "jpeg", "webp", "zip"];

export function checkFile(name: string, size: number): string | null {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (!ALLOWED_EXTENSIONS.includes(ext)) return `“.${ext || "?"}” files can't be shared. Allowed: ${ALLOWED_EXTENSIONS.join(", ")}.`;
  if (size > FILE_LIMIT_BYTES) return `Files must be ${Math.round(FILE_LIMIT_BYTES / 1024 / 1024)} MB or smaller.`;
  return null;
}

/** Pictures the chat shows in its image viewer (with a Download button); every other file is downloaded. */
const VIEWABLE_IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif"];
const VIEWABLE_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
export function isViewableImage(fileName: string, mimeType: string): boolean {
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  const type = mimeType.split(";")[0].trim().toLowerCase();
  return VIEWABLE_IMAGE_TYPES.includes(type) && VIEWABLE_IMAGE_EXTENSIONS.includes(ext);
}

/**
 * The time beside a conversation in the list: the time today, otherwise how long ago ("3 days"). "Today" is the company
 * day, which changes at 2:00 AM (lib/dates.ts). A conversation with no messages yet has no time (the server sends none,
 * and the 1970 placeholder used for sorting would read "57 years").
 */
export function conversationListTime(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime()) || at.getTime() <= 0) return "";
  if (isSameCompanyDay(at, now)) return formatTime(at);
  return formatDistanceStrict(at, now, { addSuffix: true }).replace(" ago", "");
}

export const QUICK_REACTIONS = ["👍", "🎉", "✅", "👀", "🙏", "😂"];

/** The demo's retention notice (live: the policy the comms admins recorded, GET /comms/policy). */
export const RETENTION_TEXT = "Messages and files are kept for 2 years (placeholder until the Director confirms the retention period).";

/** What conversation details say about retention, from the recorded policy. Nothing is removed automatically yet. */
export function retentionNotice(p: { messageRetentionDays: number | null; fileRetentionDays: number | null }): string {
  const period = (days: number | null) => (days === null ? "not set yet" : days % 365 === 0 ? `${days / 365} ${days === 365 ? "year" : "years"}` : `${days} days`);
  if (p.messageRetentionDays === null && p.fileRetentionDays === null) return "Retention: management has not set the periods yet, so messages and files are kept.";
  return `Retention set by management: messages ${period(p.messageRetentionDays)}, files ${period(p.fileRetentionDays)}. Automatic removal is not switched on yet.`;
}

/** "Today", "Yesterday" or "Friday 11 December", by company day: it changes at 2:00 AM, so 1 AM is still the night before. */
export function dayLabel(iso: string, now: Date = new Date()) {
  return companyDayLabel(iso, now, formatWeekdayLong);
}

/** Group top-level messages by company day for the list (one night's work, 7 PM to 2 AM, stays in one group). */
export function groupByDay(messages: Message[], now: Date = new Date()) {
  const groups: { day: string; label: string; items: Message[] }[] = [];
  for (const m of messages) {
    const last = groups[groups.length - 1];
    if (last && isSameCompanyDay(last.items[0].at, m.at)) last.items.push(m);
    else groups.push({ day: m.at, label: dayLabel(m.at, now), items: [m] });
  }
  return groups;
}

/** Consecutive messages by the same person within 5 minutes are shown compactly. */
export function isContinuation(prev: Message | undefined, m: Message) {
  return !!prev && prev.author === m.author && !prev.deleted && new Date(m.at).getTime() - new Date(prev.at).getTime() < 5 * 60_000;
}

export const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * "@Mariam Khan" (full name) or "@Mariam" (first name) → that employee (case-insensitive). "@all" → every person given
 * except the author.
 */
export function parseMentions(body: string, people: Pick<Employee, "empId" | "name">[], authorEmpId?: string) {
  if (mentionsAll(body)) return people.filter((p) => p.empId !== authorEmpId).map((p) => p.empId);
  const lower = body.toLowerCase();
  const names = Array.from(body.matchAll(/@([A-Za-z]+)/g)).map((m) => m[1].toLowerCase());
  return people
    .filter((p) => new RegExp(`@${escapeRegExp(p.name.toLowerCase())}(?![A-Za-z])`).test(lower) || names.includes(p.name.split(" ")[0].toLowerCase()))
    .map((p) => p.empId);
}

/**
 * Split a body into text and mention parts for rendering. Full names given in `names` are kept in one part
 * ("@Mariam Khan"), longest first; any other "@word" is a part of its own, as before.
 */
export function splitMentions(body: string, names: string[] = []) {
  const full = Array.from(new Set(names.map((n) => n.trim()).filter((n) => n.includes(" "))))
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp);
  if (!full.length) return body.split(/(@[A-Za-z]+)/g).filter(Boolean);
  return body.split(new RegExp(`(@(?:${full.join("|")})(?![A-Za-z])|@[A-Za-z]+)`, "gi")).filter(Boolean);
}

/** Whether part `i` of splitMentions is an "@all" the server counts (not inside "ops@all.example" or "@all-hands"). */
export function isMentionAllPart(parts: string[], i: number) {
  return parts[i].toLowerCase() === "@all" && mentionsAll(`${(parts[i - 1] ?? "").slice(-1)}@all${(parts[i + 1] ?? "").slice(0, 1)}`);
}

/**
 * People who manage others day to day: the Director and the CTO.
 * The CEO / Founder / Owner oversees everything but manages nothing; Sales, Finance and Development don't manage.
 */
export function managesPeople(e: Pick<Employee, "role">) {
  return e.role === "director" || e.role === "cto";
}

/**
 * Who can create channels, and pin in any channel: comms admins (comms.admin) and managers (Director, CTO).
 * The CEO / Founder / Owner reads and posts in the channels he belongs to, but doesn't create or moderate them.
 */
export function canCreateChannel(e: Pick<Employee, "role">, isAdmin: boolean) {
  return isAdmin || managesPeople(e);
}

/** Who sees every announcement, including team-only ones: the CEO / Founder / Owner (oversight) and the Director. */
export function seesAllAnnouncements(e: Pick<Employee, "role">) {
  return isTopLevelRole(e.role) || e.role === "director";
}

/** Meetings not cancelled and not yet finished, soonest first. */
export function upcomingMeetings<T extends { start: string; durationMin: number; cancelled?: boolean }>(list: T[], now: number) {
  return list.filter((m) => !m.cancelled && new Date(m.start).getTime() + m.durationMin * 60_000 > now).sort((a, b) => a.start.localeCompare(b.start));
}

/** What the meeting edit form opens with: the start as the computer's own date and time, as the new meeting form reads them. */
export function meetingFormValues(m: Meeting) {
  const start = new Date(m.start);
  const two = (n: number) => String(n).padStart(2, "0");
  return {
    title: m.title,
    date: isoDay(start),
    time: `${two(start.getHours())}:${two(start.getMinutes())}`,
    duration: String(m.durationMin),
    location: m.location,
    agenda: m.agenda,
  };
}

/** Only what the organizer changed. An untouched date and time is never sent, so nobody is asked to reply again. */
export function meetingChanges(meeting: Meeting, values: ReturnType<typeof meetingFormValues>): MeetingChanges {
  const before = meetingFormValues(meeting);
  const changes: MeetingChanges = {};
  if (values.title.trim() !== before.title.trim()) changes.title = values.title.trim();
  if (values.date !== before.date || values.time !== before.time) changes.start = new Date(`${values.date}T${values.time}`).toISOString();
  if (Number(values.duration) !== meeting.durationMin) changes.durationMin = Number(values.duration);
  if (values.location.trim() !== before.location.trim()) changes.location = values.location.trim();
  if (values.agenda.trim() !== before.agenda.trim()) changes.agenda = values.agenda.trim();
  return changes;
}

export function initialsOfChannel(name: string) {
  return name.replace(/[^a-z0-9]/gi, "").slice(0, 2).toUpperCase();
}
