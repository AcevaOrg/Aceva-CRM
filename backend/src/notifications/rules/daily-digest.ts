/**
 * The daily summary, 08:30 Pakistan time, Monday to Friday (Module 12, design 4.3 and 6.5). Pure, no Nest and no database.
 *
 *  - Who waits for the summary is decided when a notice is made (`emailDecision`, notification-rules.ts): only the routine notices of
 *    Modules 1 to 12, only for managers who have the summary on, never an approval or a security alert. Their email delivery row says
 *    `daily_summary`.
 *  - `groupHeldByPerson` counts, per person, the notices of the window that were left for the summary.
 *  - `buildDigest` turns the counts of one person into the sections of the summary, and `summaryBody` writes them as the plain text
 *    of the summary notice (the bell shows it and the Module 14 delivery mails it). Counts only: no names and no amounts.
 *  - The Owner's summary carries the audit log anchor line (row count, newest row number and its hash). The mail keeps the hash
 *    OUTSIDE the database, so a rewritten log cannot also rewrite what the Owner already received.
 */
import { isEssentialNotificationType, type NotificationType } from '@aceva/contracts';
import { addDays, isoWeekday, pkDate, pkInstant, pkMinuteOfDay, DAY_PATTERN } from '../../common/pakistan-time';
import { NOTIFICATION_TYPES, NOTIFICATION_TYPE_LABELS } from './notification-rules';
import { countWord, dayText, plainLine, weekdayDayText } from './notification-text';

/** One line of a section: a label and, sometimes, a count or a short value after it. */
export interface SummaryItem {
  label: string;
  value?: string | number | null;
  /** The value goes on its own line (a hash, which must be copied exactly). */
  mono?: boolean;
}

export interface MailSection {
  title: string;
  items: SummaryItem[];
}

/** 08:30 in minutes after midnight. */
export const SUMMARY_MINUTE_OF_DAY = 8 * 60 + 30;

function assertDay(day: string): void {
  if (!DAY_PATTERN.test(day)) throw new RangeError(`Not a day in the form YYYY-MM-DD: ${day}`);
}

/** The summary runs Monday to Friday (Pakistan time). */
export function summaryDue(day: string): boolean {
  assertDay(day);
  return isoWeekday(day) <= 5;
}

/** The instant of 08:30 Pakistan time on a day. */
export function summaryRunAt(day: string): Date {
  assertDay(day);
  return pkInstant(day, SUMMARY_MINUTE_OF_DAY);
}

/** The job key of a day's summary (the job runner's dedupe key). */
export function summaryJobKey(day: string): string {
  assertDay(day);
  return `notifications.daily_summary:${day}`;
}

/** The next 08:30 on a weekday, strictly after `now`. */
export function nextSummaryAt(now: Date): Date {
  let day = pkDate(now);
  for (let guard = 0; guard < 10; guard++) {
    if (summaryDue(day)) {
      const at = summaryRunAt(day);
      if (at.getTime() > now.getTime()) return at;
    }
    day = addDays(day, 1);
  }
  throw new Error('No weekday found within ten days');
}

/** The weekday before a day that had a summary (Friday for a Monday). */
export function previousSummaryDay(day: string): string {
  assertDay(day);
  let previous = addDays(day, -1);
  while (isoWeekday(previous) > 5) previous = addDays(previous, -1);
  return previous;
}

/** The notices a day's summary covers: from the last summary (08:30 on the previous weekday) up to, not including, 08:30 on the day. */
export function digestWindow(day: string): { from: Date; to: Date } {
  return { from: summaryRunAt(previousSummaryDay(day)), to: summaryRunAt(day) };
}

/** A notice that was held back for the person's summary (its email delivery row says `daily_summary`). */
export interface HeldNotice {
  empId: string;
  type: NotificationType;
  createdAt: Date;
}

export type TypeCounts = Partial<Record<NotificationType, number>>;

/**
 * Per person, how many of the notices held back for a summary belong to the summary of `day`, by type: the ones made in the window
 * of that day. An essential notice is never counted (it was mailed at once; the delivery rules never hold one back).
 */
export function groupHeldByPerson(held: readonly HeldNotice[], day: string): Map<string, TypeCounts> {
  const { from, to } = digestWindow(day);
  const grouped = new Map<string, TypeCounts>();
  for (const notice of held) {
    if (isEssentialNotificationType(notice.type)) continue;
    const at = notice.createdAt.getTime();
    if (at < from.getTime() || at >= to.getTime()) continue;
    const counts = grouped.get(notice.empId) ?? {};
    counts[notice.type] = (counts[notice.type] ?? 0) + 1;
    grouped.set(notice.empId, counts);
  }
  return grouped;
}

// ---------- the content ----------

/** What a person has waiting for a decision, by kind. */
export type ApprovalKind = 'task_review' | 'extension' | 'leave' | 'attendance_correction' | 'journal_entry' | 'month_close' | 'payroll' | 'scorecard' | 'dispute' | 'won_deal' | 'commission';

const APPROVAL_WORDS: ReadonlyArray<readonly [ApprovalKind, string, string]> = [
  ['leave', 'leave request', 'leave requests'],
  ['attendance_correction', 'attendance correction', 'attendance corrections'],
  ['task_review', 'task review', 'task reviews'],
  ['extension', 'extension request', 'extension requests'],
  ['journal_entry', 'journal entry', 'journal entries'],
  ['month_close', 'month close', 'month closes'],
  ['payroll', 'payroll run', 'payroll runs'],
  ['scorecard', 'scorecard batch', 'scorecard batches'],
  ['dispute', 'rating dispute', 'rating disputes'],
  ['won_deal', 'won deal', 'won deals'],
  ['commission', 'commission line', 'commission lines'],
];

export interface DigestAudit {
  ok: boolean;
  checkedAt: Date | null;
  rows: number;
  /** The number and the hash of the newest chained row (null while nothing is chained). */
  headSeq: number | null;
  headHash: string | null;
}

export interface DigestBackup {
  lastBackupAt: Date | null;
  lastBackupOk: boolean;
  /** Null when no restore test has been recorded. */
  lastRestoreTestOk: boolean | null;
}

export interface DigestInput {
  day: string;
  recipientName?: string | null;
  isOwner: boolean;
  /** Waiting for this person's decision, by kind. */
  approvals?: Partial<Record<ApprovalKind, number>>;
  /**
   * Their team's overdue tasks, and how many had not checked in for yesterday's work day by 08:30 (managers). The work day runs
   * noon to noon, so it is still open at 08:30: the line says "not checked in by 08:30", not "absent". Null or missing: not shown.
   */
  teamOverdueTasks?: number | null;
  absencesYesterday?: number | null;
  /** Notices left for the summary (from `groupHeldByPerson`). */
  suppressed?: TypeCounts;
  /** Open security alerts (holders of `activity.security`). */
  openSecurityAlerts?: number | null;
  /** The audit chain status (Owner, Director and CTO) and the backup status (holders of `backup.view`). */
  audit?: DigestAudit | null;
  backup?: DigestBackup | null;
}

export interface DigestContent {
  /** The title of the summary notice (the mail's subject is "[Aceva] <title>"). */
  title: string;
  intro: string;
  sections: MailSection[];
  /** False when there is nothing to say: the service makes no summary then. */
  hasContent: boolean;
}

/** A count that is safe to print: a whole number, never negative. */
function whole(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/** "24 Nov 2026 02:00" in Pakistan time. */
function pkDateTimeText(at: Date): string {
  const minutes = pkMinuteOfDay(at);
  return `${dayText(at)} ${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

const HASH = /^[0-9a-f]{64}$/;

/**
 * The anchor of the audit chain as one line: "row 120 of 120 rows, hash <64 hex>". Null when nothing is chained or the hash is not
 * a SHA-256 in hex (a mail never prints anything else in its place).
 */
export function anchorLine(audit: Pick<DigestAudit, 'rows' | 'headSeq' | 'headHash'>): string | null {
  if (audit.headSeq === null || audit.headHash === null || !HASH.test(audit.headHash) || !Number.isInteger(audit.headSeq) || audit.headSeq < 1) return null;
  return `row ${audit.headSeq} of ${countWord(whole(audit.rows), 'row')}, hash ${audit.headHash}`;
}

/** The sections and words of one person's daily summary. */
export function buildDigest(input: DigestInput): DigestContent {
  const sections: MailSection[] = [];

  const waiting = APPROVAL_WORDS.flatMap(([kind, singular, plural]) => {
    const count = whole(input.approvals?.[kind]);
    return count > 0 ? [{ label: countWord(count, singular, plural) }] : [];
  });
  if (waiting.length > 0) sections.push({ title: 'Waiting for your decision', items: waiting });

  const team: MailSection['items'] = [];
  if (whole(input.teamOverdueTasks) > 0) team.push({ label: countWord(whole(input.teamOverdueTasks), 'overdue task') });
  if (whole(input.absencesYesterday) > 0) team.push({ label: countWord(whole(input.absencesYesterday), 'person not checked in', 'people not checked in'), value: 'yesterday, by 08:30' });
  if (team.length > 0) sections.push({ title: 'Your team', items: team });

  const left = NOTIFICATION_TYPES.flatMap((type) => {
    const count = whole(input.suppressed?.[type]);
    return count > 0 && !isEssentialNotificationType(type) ? [{ label: NOTIFICATION_TYPE_LABELS[type], value: count }] : [];
  });
  if (left.length > 0) sections.push({ title: 'Notices since the last summary', items: left });

  if (whole(input.openSecurityAlerts) > 0) {
    sections.push({ title: 'Security', items: [{ label: countWord(whole(input.openSecurityAlerts), 'open security alert') }] });
  }

  const system: MailSection['items'] = [];
  if (input.audit) {
    system.push({
      label: input.audit.ok ? 'Audit log: no change found' : 'Audit log: FAILED its last check, look into it today',
      value: input.audit.checkedAt ? `checked ${pkDateTimeText(input.audit.checkedAt)}` : null,
    });
  }
  if (input.backup) {
    system.push({
      label: input.backup.lastBackupAt ? `Last backup ${input.backup.lastBackupOk ? 'succeeded' : 'FAILED'}` : 'No backup has run yet',
      value: input.backup.lastBackupAt ? pkDateTimeText(input.backup.lastBackupAt) : null,
    });
    if (input.backup.lastRestoreTestOk !== null) system.push({ label: `Last restore test ${input.backup.lastRestoreTestOk ? 'passed' : 'FAILED'}` });
  }
  if (system.length > 0) sections.push({ title: 'System', items: system });

  const anchor = input.isOwner && input.audit ? anchorLine(input.audit) : null;
  if (anchor) {
    sections.push({
      title: 'Audit log anchor',
      items: [{ label: 'Keep this line somewhere outside the database. If the log is ever changed, it will no longer match.' }, { label: 'Newest row', value: anchor, mono: true }],
    });
  }

  return {
    title: summaryTitle(input.day),
    intro: 'Counts only, no names and no amounts. Open Aceva for the details.',
    sections,
    hasContent: sections.length > 0,
  };
}

/** "Daily summary: Tuesday 24 Nov 2026". */
export function summaryTitle(day: string): string {
  return `Daily summary: ${weekdayDayText(day)}`;
}

/**
 * The summary as the plain text of one notice: the sentence about counts, then each section under its title in capitals, one line per
 * item ("- label: value"; a value that must be copied exactly goes on its own line). Every label and value is one line of plain text,
 * so nothing in them can break the layout. Several lines: the bell shows the line breaks, and the mail is plain text.
 */
export function summaryBody(digest: Pick<DigestContent, 'intro' | 'sections'>): string {
  const lines = [plainLine(digest.intro)];
  for (const section of digest.sections) {
    if (section.items.length === 0) continue;
    lines.push('', plainLine(section.title).toUpperCase());
    for (const item of section.items) {
      const label = plainLine(item.label);
      const value = item.value === undefined || item.value === null || item.value === '' ? '' : plainLine(String(item.value));
      if (!value) lines.push(`- ${label}`);
      else if (item.mono) lines.push(`- ${label}`, `  ${value}`);
      else lines.push(`- ${label}: ${value}`);
    }
  }
  return lines.join('\n');
}
