/**
 * Event to notification mapping (Module 12, design 6.2 as changed by RECONCILIATION A.13 and A.14). Pure, no Nest and no database.
 *
 * This file IS the specification of the mappers: `MAPPING_TABLE` lists every row (who is told what, because of which event, and who
 * sends the email), `mapEvent` implements them, and the test has one case per row. The outbox reader `m12-notifications` turns each
 * draft into notices: it resolves the recipient RULES to people, drops people who left and the person who did it, and writes one
 * notice per person with the dedupe key through the Module 14 core (`NotificationService.create`), which queues the email.
 *
 * Leave requests and answers, attendance correction answers, payroll ready, payslips and a reopened finance month are made by Module
 * 14's reader `notifications` (`notification-events.consumer.ts`) and are NOT mapped here (rows R09, R10, R12, R16, R17 and R18 of
 * the first design; the other rows keep their ids). A notice never comes from both readers.
 *
 * Rules of the texts (plan 16: nothing highly confidential in a bell row or a mail):
 *  - no amount, salary, score, rating, bank detail or secret, and no internal id (UUID). People by Emp-ID or by the name the caller
 *    looked up; entries by their number; months and days in words;
 *  - plain text, stored exactly as written (never HTML-escaped here; escaping happens when a mail is drawn);
 *  - a link is an internal path (`isAppLink`).
 * Only the keys named below are read from a payload, so a field added later can never leak into a text by accident.
 */
import { isEssentialNotificationType, type NotificationType } from '@aceva/contracts';
import { NOTIFICATION_MAX_EVENT_AGE_HOURS, isStaleEvent } from '../../events/event-age';
import { auditChainPrefix, businessKeyTemplate, eventKeyTemplate, scorecardDraftsPrefix } from './notification-dedupe';
import { isAppLink, type SentElsewhere } from './notification-rules';
import { bodyText, clip, dayText, monthText, plainLine, titleText } from './notification-text';

// ---------- types ----------

/** An outbox event as the consumers receive it (the envelope of `packages/contracts/src/events.ts`). */
export interface MapperEvent {
  id: string;
  type: string;
  version: number;
  occurredAt: Date | string;
  /** An Emp-ID, or "system". */
  actor: string;
  payload: Record<string, unknown>;
}

/**
 * Who is told, as a rule. The service resolves each rule to people (and always drops the people in `excludeEmpIds` and anyone who
 * left):
 *  - person: that Emp-ID;
 *  - task_reviewer: `TaskWorkflowService.reviewerOf(taskId)` (stand-in aware, never the assignee, never the Owner);
 *  - task_assigner: `actingAssignerOf(task)`, or `fallbackEmpId` (the person who assigned it) when there is none;
 *  - entry_approvers: employees holding `finance.entry_approve` whose level equals `level` (2 = the Director, 1 = the Owner);
 *  - month_close_approvers: employees holding `finance.close_approve`;
 *  - role: the holder of the role key `owner`, `director` or `cto`.
 */
export type RecipientRule =
  | { kind: 'person'; empId: string }
  | { kind: 'task_reviewer'; taskId: string }
  | { kind: 'task_assigner'; taskId: string; fallbackEmpId: string }
  | { kind: 'entry_approvers'; level: 1 | 2 }
  | { kind: 'month_close_approvers' }
  | { kind: 'role'; role: 'owner' | 'director' | 'cto' };

/**
 * Who sends the email for a notice:
 *  - `notifications.mail`: the Module 14 core queues and sends it (it is not sent anywhere else);
 *  - `tasks.mail`, `performance.mail`, `activity.alert-mail`, `scorecard.monthly`: an older mailer sends its own mail, so the core
 *    queues none (`sentElsewhereOf`);
 *  - `none`: no older mailer sends it, so the core does (Module 14 always emails a security alert, also to the Owner).
 */
export type EmailBy = 'notifications.mail' | 'tasks.mail' | 'performance.mail' | 'activity.alert-mail' | 'scorecard.monthly' | 'none';

/** The older mailer that sends the email of a notice, or undefined when the notification core sends it. */
export function sentElsewhereOf(emailBy: EmailBy): SentElsewhere | undefined {
  return emailBy === 'notifications.mail' || emailBy === 'none' ? undefined : emailBy;
}

/** The ids of the rows (the numbers of the first design are kept; the six missing ones are Module 14's). */
export const MAPPING_ROW_IDS = [
  'R01', 'R02', 'R03', 'R04', 'R05', 'R06', 'R07', 'R08', 'R11', 'R13',
  'R14', 'R15', 'R19', 'R20', 'R21', 'R22', 'R23', 'R24', 'R25', 'R26',
] as const;
export type MappingRowId = (typeof MAPPING_ROW_IDS)[number];

export interface NoticeDraft {
  /** The row of `MAPPING_TABLE` this draft comes from. */
  row: MappingRowId;
  sourceEvent: string;
  eventId: string;
  recipients: RecipientRule[];
  /** Never notify these Emp-IDs (the person who did it, the maker, the person the alert is about). */
  excludeEmpIds: string[];
  type: NotificationType;
  essential: boolean;
  /** Plain text, 1 to 160 characters. */
  title: string;
  /** Plain text, at most 500 characters, or null. */
  body: string | null;
  /** An internal path. */
  link: string;
  /** A template with the token `{emp}`: see `resolveDedupeKey`. */
  dedupeKey: string;
  emailBy: EmailBy;
}

/** What the consumer looked up and the event does not carry. All optional; without them the texts use Emp-IDs and task numbers. */
export interface MapperFacts {
  /** Emp-ID to display name. */
  names?: Readonly<Record<string, string>>;
  /** Task number to task title. */
  taskTitles?: Readonly<Record<string, string>>;
  /** The details text of a security alert (the payload only carries its kind and severity). */
  alertDetails?: string | null;
}

export interface MapContext {
  now: Date;
  facts?: MapperFacts;
}

export type SkipReason = 'stale' | 'not_mapped' | 'unsupported_version' | 'invalid_payload' | 'no_notice';

export interface MapResult {
  drafts: NoticeDraft[];
  /** Null when at least one draft was made. */
  skipped: SkipReason | null;
}

// ---------- the specification table (design 6.2) ----------

export interface MappingRow {
  row: MappingRowId;
  type: NotificationType;
  sourceEvent: string;
  when: string;
  recipients: string;
  essential: boolean;
  emailBy: EmailBy;
  producer: string;
}

export const MAPPING_TABLE: readonly MappingRow[] = [
  { row: 'R01', type: 'task_assigned', sourceEvent: 'task.created', when: 'a work task (not personal) is created', recipients: 'the assignee, unless the assignee made it or assigned it to themselves', essential: false, emailBy: 'tasks.mail', producer: 'M5' },
  { row: 'R02', type: 'task_due_soon', sourceEvent: 'task.reminder.due', when: 'kind half_time, day_before or deadline', recipients: 'the people named in the event (the assignee)', essential: false, emailBy: 'tasks.mail', producer: 'M5' },
  { row: 'R03', type: 'task_overdue', sourceEvent: 'task.reminder.due', when: 'kind overdue', recipients: 'the people named in the event (assignee, assigner, assignee\'s manager)', essential: false, emailBy: 'tasks.mail', producer: 'M5' },
  { row: 'R04', type: 'task_reviewed', sourceEvent: 'task.status_changed', when: 'to approved, rework, on_hold or cancelled (also hand-over closes)', recipients: 'the assignee, unless the assignee did it', essential: false, emailBy: 'tasks.mail', producer: 'M5' },
  { row: 'R05', type: 'approval_waiting', sourceEvent: 'task.status_changed', when: 'to submitted (task review waiting)', recipients: 'the task reviewer (stand-in aware), never the assignee', essential: true, emailBy: 'tasks.mail', producer: 'M5' },
  { row: 'R06', type: 'extension_requested', sourceEvent: 'task.extension_requested', when: 'more time was asked', recipients: 'the acting assigner, else the person who assigned the task', essential: true, emailBy: 'tasks.mail', producer: 'M5' },
  { row: 'R07', type: 'extension_answered', sourceEvent: 'task.extension_decided', when: 'the request was approved or declined', recipients: 'the person who asked', essential: false, emailBy: 'tasks.mail', producer: 'M5' },
  { row: 'R08', type: 'message_mention', sourceEvent: 'task.comment_added', when: 'a comment mentions people', recipients: 'the people mentioned, minus the author', essential: false, emailBy: 'tasks.mail', producer: 'M5' },
  { row: 'R11', type: 'approval_waiting', sourceEvent: 'attendance.correction.requested', when: 'an attendance correction is asked', recipients: 'the approver named in the event', essential: true, emailBy: 'notifications.mail', producer: 'M7' },
  { row: 'R13', type: 'approval_waiting', sourceEvent: 'ledger.entry.submitted', when: 'a journal entry is submitted for approval (any source); the entries a CSV import submits make one notice per import', recipients: 'holders of finance.entry_approve at the required level, not the maker', essential: true, emailBy: 'notifications.mail', producer: 'M9' },
  { row: 'R14', type: 'approval_waiting', sourceEvent: 'ledger.entry.submitted', when: 'ownerNotice is set and the Director (not the Owner) must approve; one notice per CSV import', recipients: 'the Owner, for information only, no amount', essential: true, emailBy: 'notifications.mail', producer: 'M9' },
  { row: 'R15', type: 'approval_waiting', sourceEvent: 'finance.period.close_requested', when: 'Finance asks for a month to be closed', recipients: 'holders of finance.close_approve, not the person who asked', essential: true, emailBy: 'notifications.mail', producer: 'M9' },
  { row: 'R19', type: 'scorecard_released', sourceEvent: 'scorecard.released', when: 'a scorecard is released', recipients: 'the employee; no score in the text', essential: false, emailBy: 'performance.mail', producer: 'M6' },
  { row: 'R20', type: 'approval_waiting', sourceEvent: 'scorecard.drafted', when: 'a draft scorecard has a reviewer', recipients: 'the reviewer, one notice per reviewer per month', essential: true, emailBy: 'scorecard.monthly', producer: 'M6' },
  { row: 'R21', type: 'approval_waiting', sourceEvent: 'scorecard.dispute_raised', when: 'an employee disputes a rating', recipients: 'the decider', essential: true, emailBy: 'performance.mail', producer: 'M6' },
  { row: 'R22', type: 'scorecard_released', sourceEvent: 'scorecard.dispute_decided', when: 'a dispute is decided', recipients: 'the employee; no rating or score in the text', essential: false, emailBy: 'performance.mail', producer: 'M6' },
  { row: 'R23', type: 'security_alert', sourceEvent: 'activity.alert.raised', when: 'a security alert is raised', recipients: 'the Director, the CTO and the Owner, not the person the alert is about (the older alert mail goes to the Director and the CTO; the Owner is mailed by the notification core)', essential: true, emailBy: 'activity.alert-mail', producer: 'M4' },
  { row: 'R24', type: 'security_alert', sourceEvent: 'audit.integrity.checked', when: 'a check of the audit chain failed', recipients: 'the Owner, the Director and the CTO, once per distinct break', essential: true, emailBy: 'notifications.mail', producer: 'M12' },
  { row: 'R25', type: 'security_alert', sourceEvent: 'backup.completed', when: 'a backup run failed', recipients: 'the CTO and the Director', essential: true, emailBy: 'notifications.mail', producer: 'M12' },
  { row: 'R26', type: 'security_alert', sourceEvent: 'backup.restore_tested', when: 'a restore test failed (event added after design 6.2)', recipients: 'the CTO and the Director', essential: true, emailBy: 'notifications.mail', producer: 'M12' },
];

/**
 * The event types the reader `m12-notifications` registers for (version 1). NEVER add a type that the reader `notifications` handles
 * (it would notify twice). A reader sees every event of its types written since it was FIRST registered, so a type added here later
 * also reaches the events of that type written in between: the 48 hour cut-off of `mapEvent` keeps the old ones quiet. (Module 14's
 * reader has no such cut-off, which is why no type is added to it.)
 */
export const HANDLED_EVENT_TYPES: readonly string[] = Array.from(new Set(MAPPING_TABLE.map((row) => row.sourceEvent)));

const BY_MODULE_14 = 'handled by reader "notifications" (Module 14), which notifies for it';

/** Events that exist and are NOT turned into notices, each with the reason (a test makes every contract event appear in one list). */
export const UNMAPPED_EVENTS: Readonly<Record<string, string>> = {
  'auth.login': 'Module 4 records it as activity; a login is not news for anyone else',
  'auth.login_failed': 'Module 4 records it and raises alerts (row R23)',
  'auth.logout': 'Module 4 records it as activity',
  'auth.security': 'Module 4 consumes it; telling the person about an admin change is deferred (design 1.2)',
  'activity.flagged': 'internal to the alert rules of Module 4',
  'attendance.auto_checked_out': 'information for the attendance views and later consumers; the person sees it on the attendance card, no notice planned',
  'employee.offboarded': 'consumed by Modules 5 and 8; no notice planned',
  'task.transfer.requested': 'consumed by the Module 5 hand-over',
  'payroll.final_settlement.requested': 'consumed by Module 8',
  'task.approved': 'feeds Module 6; the assignee is told by the status change (row R04)',
  'task.reworked': 'feeds Module 6; the assignee is told by the status change (row R04)',
  'task.deadline_changed': 'a "deadline changed" notice is deferred (design 1.2)',
  'task.transferred': 'the new owner gets reminders (Module 5); no notice planned',
  'scorecard.acknowledged': 'information for the reviewer only; no notice planned',
  'score_weights.created': 'no notice planned',
  'payroll.run.approved': 'a "payroll approved" notice to the preparer is deferred (design 1.2)',
  'ledger.entry.posted': 'no notice planned',
  'finance.period.closed': 'consumed by the Module 10 statement snapshot',
  // Module 14's reader tells people about these six: mapping them here too would notify twice.
  'leave.requested': BY_MODULE_14,
  'leave.decided': BY_MODULE_14,
  'attendance.correction.decided': BY_MODULE_14,
  'payroll.run.ready': BY_MODULE_14,
  'payslip.issued': BY_MODULE_14,
  'finance.period.reopened': BY_MODULE_14,
  // Modules 13 to 15 notify through their own code, or make no notice.
  'sales.deal.won_confirmed': 'Module 13 consumes it to make the invoice draft or subscription',
  'billing.invoice.issued': 'Module 13 notifies from its own code where a person must know',
  'billing.invoice.paid': 'Module 15 reads it for the commission; no notice planned',
  'billing.invoice.overdue': 'Module 13 notifies from its own daily run',
  'billing.subscription.renewal_due': 'Module 13 notifies from its own daily run',
  'sales.commission.approved': 'Module 15 notifies the earner from its own code',
  'comms.mention': 'Module 14 notifies it in its reader "comms-notifications"',
  'comms.announcement.published': 'Module 14 notifies it in its reader "comms-notifications"',
  'comms.message.created': 'Module 14 notifies it in its reader "comms-notifications"',
  'comms.message.changed': 'internal to the Module 14 live updates',
  'comms.member.removed': 'internal to the Module 14 live updates',
  'comms.meeting.invited': 'Module 14 notifies it in its reader "comms-notifications"',
  'comms.meeting.cancelled': 'Module 14 notifies it in its reader "comms-notifications"',
};

// ---------- reading a payload ----------

/** A payload that is not what its contract says. The event is skipped, never retried (a retry could not fix it). */
class InvalidPayload extends Error {}

const EMP_ID = /^ACV-\d{4,}$/;

function isEmpId(value: unknown): value is string {
  return typeof value === 'string' && EMP_ID.test(value);
}

/** Reads named keys of a payload and nothing else. */
class Reader {
  constructor(private readonly payload: Record<string, unknown>) {}

  text(key: string): string {
    const value = this.payload[key];
    if (typeof value !== 'string' || value.length === 0) throw new InvalidPayload(`missing ${key}`);
    return value;
  }

  optText(key: string): string | null {
    const value = this.payload[key];
    return typeof value === 'string' && value.length > 0 ? value : null;
  }

  emp(key: string): string {
    const value = this.payload[key];
    if (!isEmpId(value)) throw new InvalidPayload(`missing ${key}`);
    return value;
  }

  optEmp(key: string): string | null {
    const value = this.payload[key];
    if (value === null || value === undefined) return null;
    if (!isEmpId(value)) throw new InvalidPayload(`bad ${key}`);
    return value;
  }

  empList(key: string): string[] {
    const value = this.payload[key];
    if (!Array.isArray(value)) throw new InvalidPayload(`missing ${key}`);
    if (!value.every(isEmpId)) throw new InvalidPayload(`bad ${key}`);
    return Array.from(new Set(value as string[]));
  }

  flag(key: string): boolean {
    const value = this.payload[key];
    if (typeof value !== 'boolean') throw new InvalidPayload(`missing ${key}`);
    return value;
  }
}

// ---------- building drafts ----------

interface Spec {
  row: MappingRowId;
  type: NotificationType;
  recipients: RecipientRule[];
  exclude?: Array<string | null>;
  title: string;
  body?: string | null;
  link: string;
  emailBy: EmailBy;
  /** The dedupe template; default is the per-event key "<event id>:{emp}:<type>". */
  dedupeKey?: string;
}

function person(empId: string): RecipientRule {
  return { kind: 'person', empId };
}

function people(empIds: readonly string[]): RecipientRule[] {
  return empIds.map(person);
}

function sameRule(a: RecipientRule, b: RecipientRule): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function make(event: MapperEvent, spec: Spec): NoticeDraft | null {
  if (!isAppLink(spec.link)) throw new Error(`The mapper for ${event.type} produced a link that is not an app path: ${spec.link}`);
  const exclude = Array.from(new Set([...(isEmpId(event.actor) ? [event.actor] : []), ...(spec.exclude ?? []).filter((id): id is string => id !== null)]));
  const recipients: RecipientRule[] = [];
  for (const rule of spec.recipients) {
    if (rule.kind === 'person' && exclude.includes(rule.empId)) continue;
    if (!recipients.some((seen) => sameRule(seen, rule))) recipients.push(rule);
  }
  if (recipients.length === 0) return null;
  return {
    row: spec.row,
    sourceEvent: event.type,
    eventId: event.id,
    recipients,
    excludeEmpIds: exclude,
    type: spec.type,
    essential: isEssentialNotificationType(spec.type),
    title: titleText(spec.title),
    body: bodyText(spec.body ?? null),
    link: spec.link,
    dedupeKey: spec.dedupeKey ?? eventKeyTemplate(event.id, spec.type),
    emailBy: spec.emailBy,
  };
}

interface Helpers {
  who(empId: string): string;
  /** "TSK-0142" or `TSK-0142 "Build the widget"`. */
  taskLabel(number: string): string;
  /** Who did it: a name, or "The system". */
  byWhom(actor: string): string;
}

function helpersFor(facts: MapperFacts | undefined): Helpers {
  return {
    who: (empId) => plainLine(facts?.names?.[empId]) || empId,
    taskLabel: (number) => {
      const title = plainLine(facts?.taskTitles?.[number]);
      return title ? `${number} "${clip(title, 80)}"` : number;
    },
    byWhom: (actor) => (isEmpId(actor) ? plainLine(facts?.names?.[actor]) || actor : 'The system'),
  };
}

type Handler = (event: MapperEvent, r: Reader, h: Helpers, facts: MapperFacts | undefined) => Array<NoticeDraft | null>;

/** A reason somebody typed, as a short sentence part ("Reason: ..."), or an empty string. */
function reasonPart(reason: string | null): string {
  const clean = plainLine(reason);
  return clean ? ` Reason: ${clip(clean, 200)}` : '';
}

// ---------- the mappers, one per event type ----------

const HANDLERS: Readonly<Record<string, Handler>> = {
  // R01
  'task.created': (event, r, h) => {
    if (r.flag('personal')) return [];
    const number = r.text('number');
    const assignedBy = r.emp('assignedBy');
    return [
      make(event, {
        row: 'R01',
        type: 'task_assigned',
        recipients: [person(r.emp('assignee'))],
        exclude: [assignedBy],
        title: `New task ${h.taskLabel(number)}`,
        body: `${h.who(assignedBy)} assigned you a ${r.text('size')} task, due ${dayText(r.text('deadline'))}.`,
        link: '/tasks',
        emailBy: 'tasks.mail',
      }),
    ];
  },

  // R02, R03
  'task.reminder.due': (event, r, h) => {
    const number = r.text('number');
    const label = h.taskLabel(number);
    const deadline = dayText(r.text('deadline'));
    const kind = r.text('kind');
    const recipients = people(r.empList('recipients'));
    switch (kind) {
      case 'half_time':
        return [make(event, { row: 'R02', type: 'task_due_soon', recipients, title: `Half the time has passed: ${label}`, body: `It has not been started yet. Deadline: ${deadline}.`, link: '/tasks', emailBy: 'tasks.mail' })];
      case 'day_before':
        return [make(event, { row: 'R02', type: 'task_due_soon', recipients, title: `Due in 24 hours: ${label}`, body: `Deadline: ${deadline}.`, link: '/tasks', emailBy: 'tasks.mail' })];
      case 'deadline':
        return [make(event, { row: 'R02', type: 'task_due_soon', recipients, title: `Due now: ${label}`, body: `The deadline is ${deadline}.`, link: '/tasks', emailBy: 'tasks.mail' })];
      case 'overdue':
        return [make(event, { row: 'R03', type: 'task_overdue', recipients, title: `Overdue: ${label}`, body: `The deadline was ${deadline}.`, link: '/tasks', emailBy: 'tasks.mail' })];
      default:
        throw new InvalidPayload('unknown reminder kind');
    }
  },

  // R04, R05
  'task.status_changed': (event, r, h) => {
    if (r.flag('personal')) return [];
    const number = r.text('number');
    const label = h.taskLabel(number);
    const assignee = r.emp('assignee');
    const to = r.text('to');
    const reason = r.optText('reason');
    if (to === 'submitted') {
      return [
        make(event, {
          row: 'R05',
          type: 'approval_waiting',
          recipients: [{ kind: 'task_reviewer', taskId: r.text('taskId') }],
          exclude: [assignee],
          title: `Waiting for your review: ${label}`,
          body: `${h.who(assignee)} handed it in.`,
          link: '/approvals',
          emailBy: 'tasks.mail',
        }),
      ];
    }
    const by = h.byWhom(event.actor);
    const base = { row: 'R04' as const, type: 'task_reviewed' as const, recipients: [person(assignee)], link: '/tasks', emailBy: 'tasks.mail' as const };
    switch (to) {
      case 'approved':
        return [make(event, { ...base, title: `Task approved: ${label}`, body: `Approved by ${by}.` })];
      case 'rework':
        return [make(event, { ...base, title: `Sent back for rework: ${label}`, body: `Sent back by ${by}.${reasonPart(reason)}` })];
      case 'on_hold':
        return [make(event, { ...base, title: `Put on hold: ${label}`, body: `Put on hold by ${by}.${reasonPart(reason)}` })];
      case 'cancelled':
        return [make(event, { ...base, title: `Task cancelled: ${label}`, body: `Cancelled by ${by}.${reasonPart(reason)}` })];
      default:
        return [];
    }
  },

  // R06
  'task.extension_requested': (event, r, h) => {
    const assignee = r.emp('assignee');
    const label = h.taskLabel(r.text('number'));
    return [
      make(event, {
        row: 'R06',
        type: 'extension_requested',
        recipients: [{ kind: 'task_assigner', taskId: r.text('taskId'), fallbackEmpId: r.emp('assignedBy') }],
        exclude: [assignee],
        title: `Extension asked: ${label}`,
        body: `${h.who(assignee)} asked for more time${r.flag('late') ? ' after the deadline' : ''}. Deadline wanted: ${dayText(r.text('requestedDeadline'))}.`,
        link: '/approvals',
        emailBy: 'tasks.mail',
      }),
    ];
  },

  // R07
  'task.extension_decided': (event, r, h) => {
    const decidedBy = r.emp('decidedBy');
    const approved = r.text('decision') === 'approved';
    const newDeadline = r.optText('newDeadline');
    return [
      make(event, {
        row: 'R07',
        type: 'extension_answered',
        recipients: [person(r.emp('requestedBy'))],
        exclude: [decidedBy],
        title: `Extension ${approved ? 'approved' : 'declined'}: ${h.taskLabel(r.text('number'))}`,
        body: approved ? `Approved by ${h.who(decidedBy)}.${newDeadline ? ` New deadline: ${dayText(newDeadline)}.` : ''}` : `Declined by ${h.who(decidedBy)}.`,
        link: '/tasks',
        emailBy: 'tasks.mail',
      }),
    ];
  },

  // R08
  'task.comment_added': (event, r, h) => {
    const mentions = r.empList('mentions');
    return [
      make(event, {
        row: 'R08',
        type: 'message_mention',
        recipients: people(mentions),
        exclude: [event.actor],
        title: `${h.byWhom(event.actor)} mentioned you on ${h.taskLabel(r.text('number'))}`,
        body: null,
        link: '/tasks',
        emailBy: 'tasks.mail',
      }),
    ];
  },

  // R11
  'attendance.correction.requested': (event, r, h) => {
    const employee = r.emp('empId');
    return [
      make(event, {
        row: 'R11',
        type: 'approval_waiting',
        recipients: [person(r.emp('approverEmpId'))],
        exclude: [employee],
        title: `Attendance correction waiting: ${h.who(employee)}`,
        body: `For ${dayText(r.text('date'))}. Waiting for your decision.`,
        link: '/approvals',
        emailBy: 'notifications.mail',
      }),
    ];
  },

  // R13, R14
  'ledger.entry.submitted': (event, r, h) => {
    const entryNumber = r.text('entryNumber');
    const source = r.text('source');
    const maker = r.emp('makerEmpId');
    const level = requiredLevel(event.payload.requiredLevel);
    const ownerNotice = event.payload.ownerNotice;
    if (ownerNotice !== null && ownerNotice !== undefined && ownerNotice !== 'capital_or_loan' && ownerNotice !== 'large_amount') throw new InvalidPayload('bad ownerNotice');
    // Set by the commit of a CSV import: all the entries it submits share ONE dedupe key per person, so the first one makes the notice
    // (and its mail) and the others add nothing. Every notice is essential, so thousands of them would also delay the security alerts.
    const importRef = event.payload.importRef;
    if (importRef !== undefined && (typeof importRef !== 'string' || !IMPORT_REF.test(importRef))) throw new InvalidPayload('bad importRef');
    const prepared = source === 'manual' ? `Prepared by ${h.who(maker)}.` : `Posting from ${plainLine(source.replace(/[_-]+/g, ' ')).slice(0, 40)}, prepared by ${h.who(maker)}.`;
    const drafts: Array<NoticeDraft | null> = [
      make(event, {
        row: 'R13',
        type: 'approval_waiting',
        recipients: [{ kind: 'entry_approvers', level }],
        exclude: [maker],
        title: importRef ? 'Imported journal entries need your approval' : `Journal entry ${entryNumber} needs your approval`,
        body: importRef ? `${h.who(maker)} submitted them together from one CSV file, ${entryNumber} among them. This is the only notice for that import: each entry waits for you in Approvals.` : prepared,
        link: '/approvals',
        emailBy: 'notifications.mail',
        ...(importRef ? { dedupeKey: businessKeyTemplate(`ledger.import:${importRef}`) } : {}),
      }),
    ];
    if (ownerNotice && level !== 1) {
      drafts.push(
        make(event, {
          row: 'R14',
          type: 'approval_waiting',
          recipients: [{ kind: 'role', role: 'owner' }],
          exclude: [maker],
          title: importRef ? 'For your information: imported entries are waiting for the Director' : `For your information: entry ${entryNumber} is waiting for the Director`,
          body: importRef
            ? 'A CSV import holds at least one large entry, or a capital or loan entry. View only: the Director approves them. This is the only notice for that import.'
            : `${ownerNotice === 'capital_or_loan' ? 'A capital or loan entry.' : 'A large entry.'} View only: the Director approves it.`,
          link: '/approvals',
          emailBy: 'notifications.mail',
          ...(importRef ? { dedupeKey: businessKeyTemplate(`ledger.import-owner:${importRef}`) } : {}),
        }),
      );
    }
    return drafts;
  },

  // R15
  'finance.period.close_requested': (event, r, h) => {
    const month = r.text('month');
    const by = r.emp('byEmpId');
    return [
      make(event, {
        row: 'R15',
        type: 'approval_waiting',
        recipients: [{ kind: 'month_close_approvers' }],
        exclude: [by],
        title: `Month close waiting: ${monthText(month)}`,
        body: `${h.who(by)} asked to close ${monthText(month)}. Waiting for your decision.`,
        link: '/approvals',
        emailBy: 'notifications.mail',
      }),
    ];
  },

  // R19
  'scorecard.released': (event, r) => [
    make(event, {
      row: 'R19',
      type: 'scorecard_released',
      recipients: [person(r.emp('empId'))],
      title: `Your ${monthText(r.text('month'))} scorecard is released`,
      body: 'Open it to acknowledge and add a comment.',
      link: '/performance',
      emailBy: 'performance.mail',
    }),
  ],

  // R20
  'scorecard.drafted': (event, r) => {
    const reviewer = r.optEmp('reviewer');
    if (!reviewer) return [];
    const month = r.text('month');
    return [
      make(event, {
        row: 'R20',
        type: 'approval_waiting',
        recipients: [person(reviewer)],
        title: 'Scorecards are waiting for your review',
        body: `Draft scorecards for ${monthText(month)} are ready to release.`,
        link: '/approvals',
        emailBy: 'scorecard.monthly',
        dedupeKey: businessKeyTemplate(scorecardDraftsPrefix(month)),
      }),
    ];
  },

  // R21
  'scorecard.dispute_raised': (event, r, h) => {
    const employee = r.emp('empId');
    return [
      make(event, {
        row: 'R21',
        type: 'approval_waiting',
        recipients: [person(r.emp('decider'))],
        exclude: [employee],
        title: 'A rating dispute is waiting for your decision',
        body: `${h.who(employee)} disputed a rating on ${r.text('taskNumber')} (${monthText(r.text('month'))}).`,
        link: '/approvals',
        emailBy: 'performance.mail',
      }),
    ];
  },

  // R22
  'scorecard.dispute_decided': (event, r) => {
    const decidedBy = r.emp('decidedBy');
    const changed = r.text('decision') === 'changed';
    return [
      make(event, {
        row: 'R22',
        type: 'scorecard_released',
        recipients: [person(r.emp('empId'))],
        exclude: [decidedBy],
        title: changed ? 'Your rating dispute was accepted: the rating changed' : 'Your rating dispute was decided: the rating stays',
        body: `Task ${r.text('taskNumber')}, ${monthText(r.text('month'))}.`,
        link: '/performance',
        emailBy: 'performance.mail',
      }),
    ];
  },

  // R23
  'activity.alert.raised': (event, r, h, facts) => {
    const subject = r.emp('empId');
    const kind = r.text('kind');
    const severity = r.text('severity');
    const label = ALERT_KIND_LABELS[kind] ?? 'Security alert';
    const details = plainLine(facts?.alertDetails);
    const spec = {
      row: 'R23' as const,
      type: 'security_alert' as const,
      exclude: [subject],
      title: `Security alert: ${label}`,
      body: details ? clip(details, 300) : `Account ${h.who(subject)}. Severity: ${severity}.`,
      link: '/activity?tab=alerts',
    };
    return [
      make(event, { ...spec, recipients: [{ kind: 'role', role: 'director' }, { kind: 'role', role: 'cto' }], emailBy: 'activity.alert-mail' }),
      make(event, { ...spec, recipients: [{ kind: 'role', role: 'owner' }], emailBy: 'none' }),
    ];
  },

  // R24
  'audit.integrity.checked': (event, r) => {
    if (r.flag('ok')) return [];
    const whole = (value: unknown, min: number): number | null => (typeof value === 'number' && Number.isInteger(value) && value >= min ? value : null);
    const brokenAt = whole(event.payload.brokenAtSeq, 0);
    // The extent: a payload without it is one broken row.
    const newest = brokenAt === null ? null : (whole(event.payload.newestBrokenAtSeq, brokenAt) ?? brokenAt);
    const count = whole(event.payload.brokenRows, 1) ?? 1;
    const reason = r.optText('reason');
    const extent = newest !== null && count > 1 ? ` ${count} places in the log do not match; the newest is at row ${newest}.` : '';
    const text = `The audit log failed its check${brokenAt !== null ? ` at row ${brokenAt}` : ''}: ${(reason && CHAIN_REASON_TEXT[reason]) || 'it no longer matches what was recorded'}.${extent} Look into it today.`;
    const dedupeKey = businessKeyTemplate(brokenAt !== null && newest !== null ? auditChainPrefix(brokenAt, newest, count) : `audit.chain:event-${event.id}`);
    const base = { row: 'R24' as const, type: 'security_alert' as const, title: 'The audit log failed its integrity check', body: text, emailBy: 'notifications.mail' as const, dedupeKey };
    return [
      make(event, { ...base, recipients: [{ kind: 'role', role: 'owner' }, { kind: 'role', role: 'director' }], link: '/audit' }),
      make(event, { ...base, recipients: [{ kind: 'role', role: 'cto' }], link: '/' }),
    ];
  },

  // R25
  'backup.completed': (event, r) => {
    if (r.flag('ok')) return [];
    return [
      make(event, {
        row: 'R25',
        type: 'security_alert',
        recipients: [{ kind: 'role', role: 'cto' }, { kind: 'role', role: 'director' }],
        title: 'A backup failed',
        body: `The ${r.text('kind')} backup did not finish. Check the backup status and run it again.`,
        link: '/settings?section=backups',
        emailBy: 'notifications.mail',
      }),
    ];
  },

  // R26
  'backup.restore_tested': (event, r) => {
    if (r.flag('ok')) return [];
    return [
      make(event, {
        row: 'R26',
        type: 'security_alert',
        recipients: [{ kind: 'role', role: 'cto' }, { kind: 'role', role: 'director' }],
        exclude: [r.optEmp('byEmpId')],
        title: 'A restore test failed',
        body: 'The latest copy did not pass the restore test. See Backups in settings.',
        link: '/settings?section=backups',
        emailBy: 'notifications.mail',
      }),
    ];
  },
};

/** The name of one CSV import in a `ledger.entry.submitted` payload (the contract's pattern). */
const IMPORT_REF = /^[0-9a-f]{12}$/;

function requiredLevel(value: unknown): 1 | 2 {
  if (value === 1 || value === 2) return value;
  throw new InvalidPayload('bad requiredLevel');
}

/** The alert kinds of Module 4 (`ALERT_KINDS`) in plain words. */
const ALERT_KIND_LABELS: Readonly<Record<string, string>> = {
  account_locked: 'Account locked',
  new_device: 'Sign-in from a new device',
  outside_hours: 'Sign-in outside working hours',
  large_export: 'Large export',
  salary_views: 'Many salary views',
  finance_attempts: 'Repeated finance attempts',
};

const CHAIN_REASON_TEXT: Readonly<Record<string, string>> = {
  hash_mismatch: 'a row was changed after it was written',
  prev_hash_mismatch: 'a row no longer links to the one before it',
  gap: 'a row is missing',
  truncated: 'rows were removed from the end',
  anchor_mismatch: 'the log no longer matches what was recorded earlier',
};

// ---------- the entry point ----------

function skipped(reason: SkipReason): MapResult {
  return { drafts: [], skipped: reason };
}

/**
 * Turns one outbox event into zero or more notice drafts.
 *
 * Skipped without an error (the dispatcher counts the event as handled): an event type nobody maps (`not_mapped`), a version other
 * than 1, an event older than 48 hours (`stale`, `isStaleEvent`, so a first start or a long outage never floods the bell), a payload
 * that is not what its contract says (`invalid_payload`), and an event that names nobody to tell (`no_notice`). The same event always
 * gives the same drafts, and the same dedupe keys, so a replay creates nothing twice.
 */
export function mapEvent(event: MapperEvent, ctx: MapContext): MapResult {
  const handler = HANDLERS[event.type];
  if (!handler) return skipped('not_mapped');
  if (event.version !== 1) return skipped('unsupported_version');
  const occurredAt = event.occurredAt instanceof Date ? event.occurredAt : new Date(event.occurredAt);
  if (Number.isNaN(occurredAt.getTime())) return skipped('invalid_payload');
  if (isStaleEvent(occurredAt, ctx.now, NOTIFICATION_MAX_EVENT_AGE_HOURS)) return skipped('stale');
  try {
    const drafts = handler(event, new Reader(event.payload), helpersFor(ctx.facts), ctx.facts).filter((draft): draft is NoticeDraft => draft !== null);
    return drafts.length > 0 ? { drafts, skipped: null } : skipped('no_notice');
  } catch (error) {
    if (error instanceof InvalidPayload || error instanceof RangeError) return skipped('invalid_payload');
    throw error;
  }
}
