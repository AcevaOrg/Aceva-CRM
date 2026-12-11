/**
 * What Module 12 knows about a notice beyond the contract. Pure, no Nest and no database.
 *
 *  - The types, and the five essential ones (approvals and security alerts, which can never be switched off), are the contract's
 *    (`packages/contracts/src/notifications.ts`): there is no second list here.
 *  - `emailDecision`: what happens to the email of a new notice. `NotificationService.create` is the one place that asks it.
 *  - Plain-English names of the types, for the daily summary.
 *  - `isAppLink`: a notice link is an app path, never an outside address.
 */
import { notificationTypeSchema, type NotificationType } from '@aceva/contracts';

/** Every notice type, in the order of the contract. */
export const NOTIFICATION_TYPES: readonly NotificationType[] = notificationTypeSchema.options;

export function isNotificationType(value: unknown): value is NotificationType {
  return typeof value === 'string' && (NOTIFICATION_TYPES as readonly string[]).includes(value);
}

/** Plain-English names, for the "notices since the last summary" lines of the daily summary. */
export const NOTIFICATION_TYPE_LABELS: Readonly<Record<NotificationType, string>> = {
  task_assigned: 'New tasks',
  task_due_soon: 'Tasks due soon',
  task_overdue: 'Overdue tasks',
  task_reviewed: 'Task reviews',
  extension_requested: 'Extension requests',
  extension_answered: 'Extension answers',
  leave_requested: 'Leave requests',
  leave_answered: 'Leave answers',
  correction_answered: 'Attendance correction answers',
  approval_waiting: 'Approvals waiting',
  payroll_ready: 'Payroll ready',
  payslip_available: 'Payslips',
  scorecard_released: 'Scorecards',
  security_alert: 'Security alerts',
  sales_reply: 'Sales replies',
  sales_follow_up: 'Sales follow-ups',
  sales_tool_problem: 'Sales tool problems',
  sales_daily_report: 'Daily sales reports',
  sales_proof_requested: 'Requests for sales proof',
  sales_commission_decided: 'Commission decisions',
  message_mention: 'Mentions',
  message_new: 'New messages',
  message_reply: 'Replies',
  meeting_invited: 'Meeting invitations',
  meeting_cancelled: 'Cancelled meetings',
  announcement: 'Announcements',
  renewal_due: 'Renewals due',
  invoice_overdue: 'Overdue invoices',
  invoice_due: 'Invoices coming due',
  invoice_draft_ready: 'Invoice drafts ready',
  usage_alert: 'Usage alerts',
  daily_summary: 'Daily summaries',
};

// ---------- the email of a notice ----------

/** The mailers older than the notification core that send their own email for some notices: the core sends no second one. */
export type SentElsewhere = 'tasks.mail' | 'performance.mail' | 'activity.alert-mail' | 'scorecard.monthly';

/** The delivery note of a notice the person reads in the app only (an employee, and not one of the kinds employees are emailed). */
export const APP_ONLY_NOTE = 'app_only';
/** The delivery note of a notice whose type the person switched off. */
export const TURNED_OFF_NOTE = 'turned_off';
/** The delivery note of a notice that waits for the person's daily summary (the summary counts the rows with this note). */
export const HELD_FOR_SUMMARY_NOTE = 'daily_summary';

export const sentByNote = (sender: SentElsewhere): string => `sent_by:${sender}`;

export interface EmailDecisionInput {
  /** An employee reads this kind of notice in the app only (`NotificationPrefsService.staysInApp`). */
  appOnly?: boolean;
  /** An approval or a security alert. */
  essential: boolean;
  /** The person switched the email of this type off. */
  turnedOff: boolean;
  /** This notice may wait for the daily summary (the routine notices of Modules 1 to 12; everything else is mailed at once). */
  mayWait: boolean;
  /** A manager with the daily summary on. Only looked up for a notice that may wait. */
  summaryReader: boolean;
  /** Another mailer sends the email of this notice. */
  sentElsewhere?: SentElsewhere | null;
}

export interface EmailDecision {
  status: 'pending' | 'skipped';
  note: string | null;
}

/**
 * What happens to the email of a new notice, in this order:
 *  1. an employee reads this kind in the app only: skipped `app_only`;
 *  2. not essential and the type is switched off: skipped `turned_off`;
 *  3. not essential, it may wait, and the person reads the daily summary: skipped `daily_summary`;
 *  4. another mailer sends it: skipped `sent_by:<name>` (never a second email);
 *  5. else it is waiting to be sent.
 * An essential notice can only be skipped by rules 1 and 4: no choice of the person ever holds it back.
 */
export function emailDecision(input: EmailDecisionInput): EmailDecision {
  if (input.appOnly) return { status: 'skipped', note: APP_ONLY_NOTE };
  if (!input.essential && input.turnedOff) return { status: 'skipped', note: TURNED_OFF_NOTE };
  if (!input.essential && input.mayWait && input.summaryReader) return { status: 'skipped', note: HELD_FOR_SUMMARY_NOTE };
  if (input.sentElsewhere) return { status: 'skipped', note: sentByNote(input.sentElsewhere) };
  return { status: 'pending', note: null };
}

// ---------- links ----------

/** An app path made only of these characters (the same characters as the contract's `notificationLinkSchema`). */
const APP_LINK = /^\/[A-Za-z0-9/_?=&%.#-]*$/;

/**
 * True only for an internal app path: it starts with ONE slash, carries no scheme or host, no "//" and no ".." segment, uses only
 * those characters and is at most 200 long. "/approvals" and "/tasks?tab=1" pass; "//evil.example", "https://x", "javascript:x" and
 * "/a/../b" do not.
 */
export function isAppLink(link: unknown): link is string {
  if (typeof link !== 'string' || link.length === 0 || link.length > 200) return false;
  if (!APP_LINK.test(link)) return false;
  if (link.startsWith('//')) return false;
  const path = link.split(/[?#]/, 1)[0];
  return !path.includes('//') && !path.split('/').includes('..');
}
