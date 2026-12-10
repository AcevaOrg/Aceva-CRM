import { isEssentialNotificationType, outboxEventSchema, outboxEventSchemas } from '@aceva/contracts';
import { describe, expect, it } from 'vitest';
import { resolveDedupeKey, planInserts } from './notification-dedupe';
import {
  HANDLED_EVENT_TYPES,
  MAPPING_ROW_IDS,
  MAPPING_TABLE,
  UNMAPPED_EVENTS,
  mapEvent,
  sentElsewhereOf,
  type MapperEvent,
  type MapperFacts,
  type MappingRowId,
  type NoticeDraft,
} from './notification-mappers';
import { isAppLink, isNotificationType } from './notification-rules';

/** The events Module 14's reader "notifications" notifies for: the mappers must never take one of them (it would notify twice). */
const MODULE_14_EVENTS = ['leave.requested', 'leave.decided', 'attendance.correction.decided', 'payroll.run.ready', 'payslip.issued', 'finance.period.reopened'];

const NOW = new Date('2026-11-24T05:00:00.000Z');
const RECENT = '2026-11-24T04:50:00.000Z';
const EVENT_ID = '0b1c3a52-77f4-4a6e-9c0d-1f5e8d2a4b66';
const TASK_ID = '5f0c7a1e-2b3d-4c5e-8f60-718293a4b5c6';
const EXT_ID = '6a1d8b2f-3c4e-4d5f-9a71-829304b5c6d7';
const COMMENT_ID = '7b2e9c30-4d5f-4e60-8b82-93a415c6d7e8';
const SCORE_ID = '2c3d4e5f-6a7b-4c8d-9e9f-a0b1c2d3e4f5';
const DISPUTE_ID = '3d4e5f6a-7b8c-4d9e-8fa0-b1c2d3e4f5a6';
const ALERT_ID = '11111111-2222-4333-8444-555555555555';

function ev(type: string, payload: Record<string, unknown>, actor = 'system', occurredAt: string | Date = RECENT): MapperEvent {
  return { id: EVENT_ID, type, version: 1, occurredAt, actor, payload };
}

function map(event: MapperEvent, facts?: MapperFacts) {
  return mapEvent(event, { now: NOW, facts });
}

const taskRef = { taskId: TASK_ID, number: 'TSK-0142' };

// ---------- one sample per case; each says which rows of design 6.2 it exercises ----------

interface Case {
  name: string;
  row: MappingRowId;
  event: MapperEvent;
  facts?: MapperFacts;
  /** What the drafts must look like (the first draft is checked against expected[0], and so on). */
  expected: Array<Partial<Pick<NoticeDraft, 'type' | 'essential' | 'title' | 'body' | 'link' | 'emailBy' | 'recipients'>> & { excludes?: string[] }>;
}

const NAMES: MapperFacts = { names: { 'ACV-0004': 'Omar Farooq', 'ACV-0007': 'Mariam Shah', 'ACV-0010': 'Sana Malik', 'ACV-0013': 'Ali Raza' }, taskTitles: { 'TSK-0142': 'Build the leave widget' } };

const CASES: Case[] = [
  {
    name: 'task.created tells the assignee',
    row: 'R01',
    event: ev('task.created', { ...taskRef, assignee: 'ACV-0007', assignedBy: 'ACV-0004', personal: false, size: 'M', points: 5, estimatedHours: 8, startDate: '2026-11-24T04:00:00.000Z', deadline: '2026-11-27T12:00:00.000Z', repeatRuleId: null }, 'ACV-0004'),
    expected: [{ type: 'task_assigned', essential: false, title: 'New task TSK-0142', body: 'ACV-0004 assigned you a M task, due 27 Nov 2026.', link: '/tasks', emailBy: 'tasks.mail', recipients: [{ kind: 'person', empId: 'ACV-0007' }], excludes: ['ACV-0004'] }],
  },
  {
    name: 'task.created uses the names and the task title the consumer looked up',
    row: 'R01',
    event: ev('task.created', { ...taskRef, assignee: 'ACV-0007', assignedBy: 'ACV-0004', personal: false, size: 'XS', points: 1, estimatedHours: 1, startDate: '2026-11-24T04:00:00.000Z', deadline: '2026-11-25T12:00:00.000Z', repeatRuleId: null }, 'ACV-0004'),
    facts: NAMES,
    expected: [{ title: 'New task TSK-0142 "Build the leave widget"', body: 'Omar Farooq assigned you a XS task, due 25 Nov 2026.' }],
  },
  {
    name: 'task.reminder.due half_time',
    row: 'R02',
    event: ev('task.reminder.due', { ...taskRef, kind: 'half_time', recipients: ['ACV-0007'], deadline: '2026-11-27T12:00:00.000Z', day: '2026-11-24' }),
    expected: [{ type: 'task_due_soon', essential: false, title: 'Half the time has passed: TSK-0142', body: 'It has not been started yet. Deadline: 27 Nov 2026.', link: '/tasks', emailBy: 'tasks.mail', recipients: [{ kind: 'person', empId: 'ACV-0007' }] }],
  },
  {
    name: 'task.reminder.due day_before',
    row: 'R02',
    event: ev('task.reminder.due', { ...taskRef, kind: 'day_before', recipients: ['ACV-0007'], deadline: '2026-11-25T12:00:00.000Z', day: '2026-11-24' }),
    expected: [{ type: 'task_due_soon', title: 'Due in 24 hours: TSK-0142', body: 'Deadline: 25 Nov 2026.' }],
  },
  {
    name: 'task.reminder.due deadline',
    row: 'R02',
    event: ev('task.reminder.due', { ...taskRef, kind: 'deadline', recipients: ['ACV-0007'], deadline: '2026-11-24T12:00:00.000Z', day: '2026-11-24' }),
    expected: [{ type: 'task_due_soon', title: 'Due now: TSK-0142', body: 'The deadline is 24 Nov 2026.' }],
  },
  {
    name: 'task.reminder.due overdue goes to the assignee, the assigner and the manager',
    row: 'R03',
    event: ev('task.reminder.due', { ...taskRef, kind: 'overdue', recipients: ['ACV-0007', 'ACV-0004', 'ACV-0003'], deadline: '2026-11-20T12:00:00.000Z', day: '2026-11-24' }),
    expected: [{ type: 'task_overdue', essential: false, title: 'Overdue: TSK-0142', body: 'The deadline was 20 Nov 2026.', recipients: [{ kind: 'person', empId: 'ACV-0007' }, { kind: 'person', empId: 'ACV-0004' }, { kind: 'person', empId: 'ACV-0003' }], emailBy: 'tasks.mail' }],
  },
  {
    name: 'task.status_changed to approved tells the assignee',
    row: 'R04',
    event: ev('task.status_changed', { ...taskRef, assignee: 'ACV-0007', assignedBy: 'ACV-0004', personal: false, from: 'under_review', to: 'approved', reason: null }, 'ACV-0004'),
    facts: NAMES,
    expected: [{ type: 'task_reviewed', essential: false, title: 'Task approved: TSK-0142 "Build the leave widget"', body: 'Approved by Omar Farooq.', link: '/tasks', emailBy: 'tasks.mail', recipients: [{ kind: 'person', empId: 'ACV-0007' }] }],
  },
  {
    name: 'task.status_changed to rework carries the reason',
    row: 'R04',
    event: ev('task.status_changed', { ...taskRef, assignee: 'ACV-0007', assignedBy: 'ACV-0004', personal: false, from: 'under_review', to: 'rework', reason: 'Please add the empty state.' }, 'ACV-0004'),
    expected: [{ type: 'task_reviewed', title: 'Sent back for rework: TSK-0142', body: 'Sent back by ACV-0004. Reason: Please add the empty state.' }],
  },
  {
    name: 'task.status_changed to on_hold',
    row: 'R04',
    event: ev('task.status_changed', { ...taskRef, assignee: 'ACV-0007', assignedBy: 'ACV-0004', personal: false, from: 'in_progress', to: 'on_hold', reason: 'Waiting for the client.' }, 'ACV-0004'),
    expected: [{ title: 'Put on hold: TSK-0142', body: 'Put on hold by ACV-0004. Reason: Waiting for the client.' }],
  },
  {
    name: 'task.status_changed to cancelled by the hand-over (actor system)',
    row: 'R04',
    event: ev('task.status_changed', { ...taskRef, assignee: 'ACV-0007', assignedBy: 'ACV-0004', personal: false, from: 'in_progress', to: 'cancelled', reason: 'Closed on hand-over: the new owner has view access only.' }),
    expected: [{ title: 'Task cancelled: TSK-0142', body: 'Cancelled by The system. Reason: Closed on hand-over: the new owner has view access only.', recipients: [{ kind: 'person', empId: 'ACV-0007' }] }],
  },
  {
    name: 'task.status_changed to submitted asks the reviewer (stand-in aware rule), never the assignee',
    row: 'R05',
    event: ev('task.status_changed', { ...taskRef, assignee: 'ACV-0007', assignedBy: 'ACV-0004', personal: false, from: 'in_progress', to: 'submitted', reason: null }, 'ACV-0007'),
    facts: NAMES,
    expected: [{ type: 'approval_waiting', essential: true, title: 'Waiting for your review: TSK-0142 "Build the leave widget"', body: 'Mariam Shah handed it in.', link: '/approvals', emailBy: 'tasks.mail', recipients: [{ kind: 'task_reviewer', taskId: TASK_ID }], excludes: ['ACV-0007'] }],
  },
  {
    name: 'task.extension_requested asks the acting assigner and falls back to the assigner',
    row: 'R06',
    event: ev('task.extension_requested', { ...taskRef, extensionId: EXT_ID, assignee: 'ACV-0007', assignedBy: 'ACV-0004', currentDeadline: '2026-11-25T12:00:00.000Z', requestedDeadline: '2026-11-27T12:00:00.000Z', late: false }, 'ACV-0007'),
    facts: NAMES,
    expected: [{ type: 'extension_requested', essential: true, title: 'Extension asked: TSK-0142 "Build the leave widget"', body: 'Mariam Shah asked for more time. Deadline wanted: 27 Nov 2026.', link: '/approvals', emailBy: 'tasks.mail', recipients: [{ kind: 'task_assigner', taskId: TASK_ID, fallbackEmpId: 'ACV-0004' }] }],
  },
  {
    name: 'task.extension_requested after the deadline says so',
    row: 'R06',
    event: ev('task.extension_requested', { ...taskRef, extensionId: EXT_ID, assignee: 'ACV-0007', assignedBy: 'ACV-0004', currentDeadline: '2026-11-23T12:00:00.000Z', requestedDeadline: '2026-11-27T12:00:00.000Z', late: true }, 'ACV-0007'),
    expected: [{ body: 'ACV-0007 asked for more time after the deadline. Deadline wanted: 27 Nov 2026.' }],
  },
  {
    name: 'task.extension_decided approved tells the person who asked',
    row: 'R07',
    event: ev('task.extension_decided', { ...taskRef, extensionId: EXT_ID, requestedBy: 'ACV-0007', decidedBy: 'ACV-0004', decision: 'approved', newDeadline: '2026-11-27T12:00:00.000Z', late: false }, 'ACV-0004'),
    expected: [{ type: 'extension_answered', essential: false, title: 'Extension approved: TSK-0142', body: 'Approved by ACV-0004. New deadline: 27 Nov 2026.', link: '/tasks', emailBy: 'tasks.mail', recipients: [{ kind: 'person', empId: 'ACV-0007' }] }],
  },
  {
    name: 'task.extension_decided rejected',
    row: 'R07',
    event: ev('task.extension_decided', { ...taskRef, extensionId: EXT_ID, requestedBy: 'ACV-0007', decidedBy: 'ACV-0004', decision: 'rejected', newDeadline: null, late: false }, 'ACV-0004'),
    expected: [{ title: 'Extension declined: TSK-0142', body: 'Declined by ACV-0004.' }],
  },
  {
    name: 'task.comment_added tells the people mentioned, not the author',
    row: 'R08',
    event: ev('task.comment_added', { ...taskRef, commentId: COMMENT_ID, assignee: 'ACV-0007', assignedBy: 'ACV-0004', mentions: ['ACV-0004', 'ACV-0008', 'ACV-0008', 'ACV-0013'] }, 'ACV-0004'),
    facts: NAMES,
    expected: [{ type: 'message_mention', essential: false, title: 'Omar Farooq mentioned you on TSK-0142 "Build the leave widget"', body: null, link: '/tasks', emailBy: 'tasks.mail', recipients: [{ kind: 'person', empId: 'ACV-0008' }, { kind: 'person', empId: 'ACV-0013' }] }],
  },
  {
    name: 'attendance.correction.requested tells the approver',
    row: 'R11',
    event: ev('attendance.correction.requested', { empId: 'ACV-0013', date: '2026-11-23', approverEmpId: 'ACV-0004' }, 'ACV-0013'),
    facts: NAMES,
    expected: [{ type: 'approval_waiting', essential: true, title: 'Attendance correction waiting: Ali Raza', body: 'For 23 Nov 2026. Waiting for your decision.', link: '/approvals', emailBy: 'notifications.mail', recipients: [{ kind: 'person', empId: 'ACV-0004' }] }],
  },
  {
    name: 'ledger.entry.submitted by Finance goes to the Director (level 2), no amount',
    row: 'R13',
    event: ev('ledger.entry.submitted', { entryNumber: 'JE-2026-0311', source: 'manual', makerEmpId: 'ACV-0010', requiredLevel: 2, ownerNotice: null }, 'ACV-0010'),
    facts: NAMES,
    expected: [{ type: 'approval_waiting', essential: true, title: 'Journal entry JE-2026-0311 needs your approval', body: 'Prepared by Sana Malik.', link: '/approvals', emailBy: 'notifications.mail', recipients: [{ kind: 'entry_approvers', level: 2 }], excludes: ['ACV-0010'] }],
  },
  {
    name: 'ledger.entry.submitted from an automatic posting says where it came from',
    row: 'R13',
    event: ev('ledger.entry.submitted', { entryNumber: 'JE-2026-0312', source: 'payroll_run', makerEmpId: 'ACV-0010', requiredLevel: 2, ownerNotice: null }, 'ACV-0010'),
    expected: [{ body: 'Posting from payroll run, prepared by ACV-0010.' }],
  },
  {
    name: 'ledger.entry.submitted by the Director goes to the Owner (level 1) and no information notice is added',
    row: 'R13',
    event: ev('ledger.entry.submitted', { entryNumber: 'JE-2026-0313', source: 'manual', makerEmpId: 'ACV-0003', requiredLevel: 1, ownerNotice: 'large_amount' }, 'ACV-0003'),
    expected: [{ type: 'approval_waiting', recipients: [{ kind: 'entry_approvers', level: 1 }] }],
  },
  {
    name: 'ledger.entry.submitted with ownerNotice gives the Owner an information-only notice with no amount',
    row: 'R14',
    event: ev('ledger.entry.submitted', { entryNumber: 'JE-2026-0314', source: 'manual', makerEmpId: 'ACV-0010', requiredLevel: 2, ownerNotice: 'capital_or_loan' }, 'ACV-0010'),
    expected: [
      { type: 'approval_waiting', recipients: [{ kind: 'entry_approvers', level: 2 }] },
      { type: 'approval_waiting', essential: true, title: 'For your information: entry JE-2026-0314 is waiting for the Director', body: 'A capital or loan entry. View only: the Director approves it.', link: '/approvals', emailBy: 'notifications.mail', recipients: [{ kind: 'role', role: 'owner' }], excludes: ['ACV-0010'] },
    ],
  },
  {
    name: 'ledger.entry.submitted with a large amount',
    row: 'R14',
    event: ev('ledger.entry.submitted', { entryNumber: 'JE-2026-0315', source: 'manual', makerEmpId: 'ACV-0010', requiredLevel: 2, ownerNotice: 'large_amount' }, 'ACV-0010'),
    expected: [{}, { body: 'A large entry. View only: the Director approves it.' }],
  },
  {
    name: 'finance.period.close_requested asks the people who may approve a close',
    row: 'R15',
    event: ev('finance.period.close_requested', { month: '2026-10', byEmpId: 'ACV-0010' }, 'ACV-0010'),
    facts: NAMES,
    expected: [{ type: 'approval_waiting', essential: true, title: 'Month close waiting: October 2026', body: 'Sana Malik asked to close October 2026. Waiting for your decision.', link: '/approvals', emailBy: 'notifications.mail', recipients: [{ kind: 'month_close_approvers' }], excludes: ['ACV-0010'] }],
  },
  {
    name: 'scorecard.released tells the employee with no score',
    row: 'R19',
    event: ev('scorecard.released', { scorecardId: SCORE_ID, empId: 'ACV-0007', month: '2026-10', kind: 'standard', releasedBy: 'ACV-0004', automatic: false, hasRemark: true }, 'ACV-0004'),
    expected: [{ type: 'scorecard_released', essential: false, title: 'Your October 2026 scorecard is released', body: 'Open it to acknowledge and add a comment.', link: '/performance', emailBy: 'performance.mail', recipients: [{ kind: 'person', empId: 'ACV-0007' }] }],
  },
  {
    name: 'scorecard.drafted asks the reviewer once a month',
    row: 'R20',
    event: ev('scorecard.drafted', { scorecardId: SCORE_ID, empId: 'ACV-0007', month: '2026-10', kind: 'standard', reviewer: 'ACV-0004', score: 71.5, taskCount: 12, smallSample: false }),
    expected: [{ type: 'approval_waiting', essential: true, title: 'Scorecards are waiting for your review', body: 'Draft scorecards for October 2026 are ready to release.', link: '/approvals', emailBy: 'scorecard.monthly', recipients: [{ kind: 'person', empId: 'ACV-0004' }] }],
  },
  {
    name: 'scorecard.dispute_raised asks the decider',
    row: 'R21',
    event: ev('scorecard.dispute_raised', { disputeId: DISPUTE_ID, scorecardId: SCORE_ID, empId: 'ACV-0007', month: '2026-10', taskId: TASK_ID, taskNumber: 'TSK-0099', ratingAtRaise: 2, decider: 'ACV-0004' }, 'ACV-0007'),
    facts: NAMES,
    expected: [{ type: 'approval_waiting', essential: true, title: 'A rating dispute is waiting for your decision', body: 'Mariam Shah disputed a rating on TSK-0099 (October 2026).', link: '/approvals', emailBy: 'performance.mail', recipients: [{ kind: 'person', empId: 'ACV-0004' }] }],
  },
  {
    name: 'scorecard.dispute_decided tells the employee without a rating or a score',
    row: 'R22',
    event: ev('scorecard.dispute_decided', { disputeId: DISPUTE_ID, scorecardId: SCORE_ID, empId: 'ACV-0007', month: '2026-10', taskNumber: 'TSK-0099', decision: 'changed', decidedBy: 'ACV-0004', ratingBefore: 2, ratingAfter: 4, scoreBefore: 71, scoreAfter: 75 }, 'ACV-0004'),
    expected: [{ type: 'scorecard_released', essential: false, title: 'Your rating dispute was accepted: the rating changed', body: 'Task TSK-0099, October 2026.', link: '/performance', emailBy: 'performance.mail', recipients: [{ kind: 'person', empId: 'ACV-0007' }] }],
  },
  {
    name: 'scorecard.dispute_decided upheld',
    row: 'R22',
    event: ev('scorecard.dispute_decided', { disputeId: DISPUTE_ID, scorecardId: SCORE_ID, empId: 'ACV-0007', month: '2026-10', taskNumber: 'TSK-0099', decision: 'upheld', decidedBy: 'ACV-0004', ratingBefore: 2, ratingAfter: null, scoreBefore: null, scoreAfter: null }, 'ACV-0004'),
    expected: [{ title: 'Your rating dispute was decided: the rating stays' }],
  },
  {
    name: 'activity.alert.raised goes to the Director and CTO by mail and to the Owner as a bell only',
    row: 'R23',
    event: ev('activity.alert.raised', { alertId: ALERT_ID, kind: 'new_device', severity: 'medium', empId: 'ACV-0013' }),
    expected: [
      { type: 'security_alert', essential: true, title: 'Security alert: Sign-in from a new device', body: 'Account ACV-0013. Severity: medium.', link: '/activity?tab=alerts', emailBy: 'activity.alert-mail', recipients: [{ kind: 'role', role: 'director' }, { kind: 'role', role: 'cto' }], excludes: ['ACV-0013'] },
      { type: 'security_alert', emailBy: 'none', recipients: [{ kind: 'role', role: 'owner' }], excludes: ['ACV-0013'] },
    ],
  },
  {
    name: 'activity.alert.raised uses the alert details when the consumer looked them up',
    row: 'R23',
    event: ev('activity.alert.raised', { alertId: ALERT_ID, kind: 'large_export', severity: 'high', empId: 'ACV-0013' }),
    facts: { alertDetails: 'Exported 1,240 rows from Ledger.' },
    expected: [{ title: 'Security alert: Large export', body: 'Exported 1,240 rows from Ledger.' }, {}],
  },
  {
    name: 'audit.integrity.checked failure alerts the Owner, the Director and the CTO',
    row: 'R24',
    event: ev('audit.integrity.checked', { ok: false, rows: 120, headSeq: 120, brokenAtSeq: 57, reason: 'hash_mismatch' }),
    expected: [
      { type: 'security_alert', essential: true, title: 'The audit log failed its integrity check', body: 'The audit log failed its check at row 57: a row was changed after it was written. Look into it today.', link: '/audit', emailBy: 'notifications.mail', recipients: [{ kind: 'role', role: 'owner' }, { kind: 'role', role: 'director' }] },
      { type: 'security_alert', link: '/', recipients: [{ kind: 'role', role: 'cto' }] },
    ],
  },
  {
    name: 'backup.completed failure alerts the CTO and the Director',
    row: 'R25',
    event: ev('backup.completed', { kind: 'monthly', ok: false, copiesKept: 41 }),
    expected: [{ type: 'security_alert', essential: true, title: 'A backup failed', body: 'The monthly backup did not finish. Check the backup status and run it again.', link: '/settings?section=backups', emailBy: 'notifications.mail', recipients: [{ kind: 'role', role: 'cto' }, { kind: 'role', role: 'director' }] }],
  },
  {
    name: 'backup.restore_tested failure alerts the CTO and the Director',
    row: 'R26',
    event: ev('backup.restore_tested', { ok: false, byEmpId: null }),
    expected: [{ type: 'security_alert', essential: true, title: 'A restore test failed', body: 'The latest copy did not pass the restore test. See Backups in settings.', link: '/settings?section=backups', emailBy: 'notifications.mail', recipients: [{ kind: 'role', role: 'cto' }, { kind: 'role', role: 'director' }] }],
  },
];

/** The drafts of every case, for the checks that look at all of them. */
const ALL_DRAFTS: Array<{ name: string; draft: NoticeDraft }> = CASES.flatMap((c) => map(c.event, c.facts).drafts.map((draft) => ({ name: c.name, draft })));

describe('the specification table (design 6.2)', () => {
  it('has one row per id, in order, and every row names an existing type', () => {
    expect(MAPPING_TABLE.map((row) => row.row)).toEqual([...MAPPING_ROW_IDS]);
    expect(new Set(MAPPING_TABLE.map((row) => row.row)).size).toBe(MAPPING_ROW_IDS.length);
    for (const row of MAPPING_TABLE) {
      expect(isNotificationType(row.type), row.row).toBe(true);
      expect(row.essential, row.row).toBe(isEssentialNotificationType(row.type));
    }
    expect(MAPPING_TABLE).toHaveLength(20);
    expect(HANDLED_EVENT_TYPES).toHaveLength(17);
  });

  it('has a test case for every row (event in, notifications out)', () => {
    const covered = new Set(CASES.map((c) => c.row));
    for (const id of MAPPING_ROW_IDS) expect(covered.has(id), `no case for ${id}`).toBe(true);
    // ... and the drafts of the cases really come from those rows
    const produced = new Set(ALL_DRAFTS.map(({ draft }) => draft.row));
    for (const id of MAPPING_ROW_IDS) expect(produced.has(id), `no draft from ${id}`).toBe(true);
  });

  it('agrees with the drafts: type, essential flag, source event and who sends the mail', () => {
    for (const { name, draft } of ALL_DRAFTS) {
      const row = MAPPING_TABLE.find((r) => r.row === draft.row);
      expect(row, name).toBeDefined();
      expect(draft.type, name).toBe(row!.type);
      expect(draft.sourceEvent, name).toBe(row!.sourceEvent);
      expect(draft.essential, name).toBe(row!.essential);
      if (row!.row !== 'R23') expect(draft.emailBy, name).toBe(row!.emailBy);
    }
  });

  it('covers every event of the contract: each is either mapped or listed with a reason, never both', () => {
    const contractTypes = Object.keys(outboxEventSchemas);
    for (const type of contractTypes) {
      const handled = HANDLED_EVENT_TYPES.includes(type);
      const unmapped = type in UNMAPPED_EVENTS;
      expect(handled !== unmapped, `${type}: handled ${handled}, unmapped ${unmapped}`).toBe(true);
    }
    for (const type of HANDLED_EVENT_TYPES) expect(contractTypes, type).toContain(type);
    for (const type of Object.keys(UNMAPPED_EVENTS)) {
      expect(contractTypes, type).toContain(type);
      expect(UNMAPPED_EVENTS[type].length, type).toBeGreaterThan(10);
    }
  });

  it('never takes an event Module 14\'s reader notifies for (it would notify twice), and says so in the list of the others', () => {
    for (const type of MODULE_14_EVENTS) {
      expect(HANDLED_EVENT_TYPES, type).not.toContain(type);
      expect(UNMAPPED_EVENTS[type], type).toMatch(/reader "notifications"/);
      // a real event of such a type makes nothing here, whatever its payload
      expect(map(ev(type, { requestNumber: 'LV-2026-0012', empId: 'ACV-0013', approverEmpId: 'ACV-0003', month: '2026-11' }, 'ACV-0013')), type).toEqual({ drafts: [], skipped: 'not_mapped' });
    }
  });

  it('names who sends each mail: the older mailers keep theirs, every other mail is the notification core\'s', () => {
    expect(sentElsewhereOf('notifications.mail')).toBeUndefined();
    expect(sentElsewhereOf('none')).toBeUndefined(); // the Owner of a security alert: Module 14 always emails it
    for (const sender of ['tasks.mail', 'performance.mail', 'activity.alert-mail', 'scorecard.monthly'] as const) expect(sentElsewhereOf(sender)).toBe(sender);
  });

  it('includes the seven events of Modules 10 to 12 that matter to a person', () => {
    for (const type of ['ledger.entry.submitted', 'finance.period.close_requested', 'attendance.correction.requested', 'audit.integrity.checked', 'backup.completed', 'backup.restore_tested']) {
      expect(HANDLED_EVENT_TYPES, type).toContain(type);
    }
    expect(UNMAPPED_EVENTS['finance.period.closed']).toMatch(/snapshot/);
  });
});

describe('every case: event in, notifications out', () => {
  for (const c of CASES) {
    it(`${c.row}: ${c.name}`, () => {
      const result = map(c.event, c.facts);
      expect(result.skipped).toBeNull();
      expect(result.drafts).toHaveLength(c.expected.length);
      c.expected.forEach((expected, index) => {
        const { excludes, ...fields } = expected;
        const draft = result.drafts[index];
        expect(draft.row).toBe(c.row === 'R13' && index === 1 ? 'R14' : draft.row);
        expect(draft).toMatchObject(fields);
        if (excludes) expect(draft.excludeEmpIds).toEqual(expect.arrayContaining(excludes));
      });
    });
  }

  it('uses events that are valid against the contract (so the samples are real)', () => {
    for (const c of CASES) {
      const parsed = outboxEventSchema.safeParse({ ...c.event, occurredAt: typeof c.event.occurredAt === 'string' ? c.event.occurredAt : c.event.occurredAt.toISOString() });
      expect(parsed.success, `${c.name}: ${parsed.success ? '' : JSON.stringify(parsed.error.issues)}`).toBe(true);
    }
  });
});

describe('every draft', () => {
  it('has an essential flag and a link that fit the rules', () => {
    for (const { name, draft } of ALL_DRAFTS) {
      expect(draft.essential, name).toBe(isEssentialNotificationType(draft.type));
      expect(isAppLink(draft.link), `${name}: ${draft.link}`).toBe(true);
      expect(draft.dedupeKey, name).toContain('{emp}');
      expect(draft.recipients.length, name).toBeGreaterThan(0);
      expect(draft.eventId, name).toBe(EVENT_ID);
    }
  });

  it('has a title of 1 to 160 characters and a body of at most 500, on one line', () => {
    for (const { name, draft } of ALL_DRAFTS) {
      expect(Array.from(draft.title).length, name).toBeGreaterThanOrEqual(1);
      expect(Array.from(draft.title).length, name).toBeLessThanOrEqual(160);
      expect(draft.title, name).not.toMatch(/[\r\n\t]/);
      if (draft.body !== null) {
        expect(Array.from(draft.body).length, name).toBeLessThanOrEqual(500);
        expect(draft.body, name).not.toMatch(/[\r\n\t]/);
      }
    }
  });

  it('holds no amount, salary, score, bank detail or internal id in its text', () => {
    for (const { name, draft } of ALL_DRAFTS) {
      const text = `${draft.title}\n${draft.body ?? ''}`;
      // The one number with thousands separators is the alert details text the caller supplied in a test; it is a row count, not money.
      const withoutRowCount = text.replace('Exported 1,240 rows from Ledger.', '');
      expect(withoutRowCount, name).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      expect(withoutRowCount, name).not.toMatch(/\b(PKR|USD|Rs\.?)\s?\d/i);
      expect(withoutRowCount, name).not.toMatch(/\d{1,3}(,\d{3})+/);
      expect(withoutRowCount, name).not.toMatch(/\$\s?\d/);
      expect(withoutRowCount, name).not.toMatch(/\b(salary|net pay|gross pay|iban|cnic|password)\b/i);
      expect(withoutRowCount, name).not.toMatch(/\b(score|rating) (of )?\d/i);
    }
  });

  it('never carries an internal id in a recipient rule except the task id the reviewer lookup needs', () => {
    for (const { name, draft } of ALL_DRAFTS) {
      for (const rule of draft.recipients) {
        if (rule.kind === 'person') expect(rule.empId, name).toMatch(/^ACV-\d{4,}$/);
        if (rule.kind === 'task_assigner') expect(rule.fallbackEmpId, name).toMatch(/^ACV-\d{4,}$/);
      }
      for (const id of draft.excludeEmpIds) expect(id, name).toMatch(/^ACV-\d{4,}$/);
    }
  });

  it('is stored as plain text: the title is never HTML-escaped', () => {
    for (const { name, draft } of ALL_DRAFTS) {
      expect(`${draft.title} ${draft.body ?? ''}`, name).not.toMatch(/&(lt|gt|amp|quot|#39);/);
    }
  });
});

describe('the entries a CSV import submits: one approval notice per import and person (security review L1)', () => {
  const entry = (eventId: string, entryNumber: string, extra: Record<string, unknown> = {}) =>
    map({ ...ev('ledger.entry.submitted', { entryNumber, source: 'manual', makerEmpId: 'ACV-0010', requiredLevel: 2, ownerNotice: 'large_amount', ...extra }, 'ACV-0010'), id: eventId }, NAMES);
  const OTHER_EVENT = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
  const keysOf = (result: ReturnType<typeof entry>) => result.drafts.map((d) => d.dedupeKey);

  it('two entries of the same import give the same keys, for the approver and for the Owner, so only the first makes a notice', () => {
    const first = entry(EVENT_ID, 'JE-2026-0401', { importRef: '0b1c3a5277f4' });
    const second = entry(OTHER_EVENT, 'JE-2026-0402', { importRef: '0b1c3a5277f4' });
    expect(keysOf(first)).toEqual(['ledger.import:0b1c3a5277f4:{emp}', 'ledger.import-owner:0b1c3a5277f4:{emp}']);
    expect(keysOf(second)).toEqual(keysOf(first));
    expect(planInserts([first, second].map((r) => ({ key: resolveDedupeKey(r.drafts[0].dedupeKey, 'ACV-0003') })), new Set()).insert).toHaveLength(1);
    // another import is another notice
    expect(keysOf(entry(OTHER_EVENT, 'JE-2026-0403', { importRef: 'aaaaaaaaaaaa' }))).not.toContain(keysOf(first)[0]);
  });

  it('the notice says that it stands for the whole import, is still essential and mailed by the core, and holds no amount', () => {
    const [approver, owner] = entry(EVENT_ID, 'JE-2026-0401', { importRef: '0b1c3a5277f4' }).drafts;
    expect(approver).toMatchObject({ type: 'approval_waiting', essential: true, emailBy: 'notifications.mail', link: '/approvals', recipients: [{ kind: 'entry_approvers', level: 2 }], excludeEmpIds: ['ACV-0010'] });
    expect(approver.title).toBe('Imported journal entries need your approval');
    expect(approver.body).toBe('Sana Malik submitted them together from one CSV file, JE-2026-0401 among them. This is the only notice for that import: each entry waits for you in Approvals.');
    expect(owner).toMatchObject({ type: 'approval_waiting', essential: true, recipients: [{ kind: 'role', role: 'owner' }], title: 'For your information: imported entries are waiting for the Director' });
    expect(owner.body).toMatch(/View only: the Director approves them\./);
    for (const d of [approver, owner]) expect(`${d.title} ${d.body}`).not.toMatch(/0b1c3a5277f4|\d+\.\d{2}|PKR/);
  });

  it('an entry submitted by hand keeps its own notice, one per event', () => {
    const first = entry(EVENT_ID, 'JE-2026-0401');
    const second = entry(OTHER_EVENT, 'JE-2026-0402');
    expect(first.drafts[0].title).toBe('Journal entry JE-2026-0401 needs your approval');
    expect(keysOf(first)[0]).toBe(`${EVENT_ID}:{emp}:approval_waiting`);
    expect(keysOf(second)[0]).not.toBe(keysOf(first)[0]);
  });

  it('an import reference that is not one makes no notice at all (it could join strangers into one notice)', () => {
    for (const importRef of ['', 'x', '0B1C3A5277F4', 'a'.repeat(13), null, 7]) expect(entry(EVENT_ID, 'JE-2026-0401', { importRef }).skipped, String(importRef)).toBe('invalid_payload');
  });
});

describe('who is not told', () => {
  it('does not tell the person who did it', () => {
    // a person who assigned a task to themselves
    expect(map(ev('task.created', { ...taskRef, assignee: 'ACV-0004', assignedBy: 'ACV-0004', personal: false, size: 'S', points: 2, estimatedHours: 2, startDate: RECENT, deadline: '2026-11-27T12:00:00.000Z', repeatRuleId: null }, 'ACV-0004'))).toEqual({ drafts: [], skipped: 'no_notice' });
    // the assignee approved nothing about themselves: a review by the assignee's own action
    expect(map(ev('task.status_changed', { ...taskRef, assignee: 'ACV-0007', assignedBy: 'ACV-0004', personal: false, from: 'rework', to: 'cancelled', reason: 'Not needed.' }, 'ACV-0007')).skipped).toBe('no_notice');
    // nobody asks for their own attendance correction to be approved
    expect(map(ev('attendance.correction.requested', { empId: 'ACV-0003', date: '2026-11-23', approverEmpId: 'ACV-0003' }, 'ACV-0003')).skipped).toBe('no_notice');
    // a person who decided their own rating dispute
    expect(map(ev('scorecard.dispute_decided', { disputeId: DISPUTE_ID, scorecardId: SCORE_ID, empId: 'ACV-0007', month: '2026-10', taskNumber: 'TSK-0099', decision: 'upheld', decidedBy: 'ACV-0007', ratingBefore: 2, ratingAfter: null, scoreBefore: null, scoreAfter: null }, 'ACV-0007')).skipped).toBe('no_notice');
    // a person who asked for their own month to be closed and may approve it is not told
    expect(map(ev('finance.period.close_requested', { month: '2026-10', byEmpId: 'ACV-0003' }, 'ACV-0003')).drafts[0].excludeEmpIds).toContain('ACV-0003');
  });

  it('puts the maker, the actor and the person an alert is about in the exclude list for rules the service resolves later', () => {
    const entry = map(ev('ledger.entry.submitted', { entryNumber: 'JE-2026-0311', source: 'manual', makerEmpId: 'ACV-0010', requiredLevel: 2, ownerNotice: null }, 'ACV-0010')).drafts[0];
    expect(entry.excludeEmpIds).toEqual(['ACV-0010']);
    const alert = map(ev('activity.alert.raised', { alertId: ALERT_ID, kind: 'new_device', severity: 'low', empId: 'ACV-0013' })).drafts;
    for (const draft of alert) expect(draft.excludeEmpIds).toEqual(['ACV-0013']);
    const close = map(ev('finance.period.close_requested', { month: '2026-10', byEmpId: 'ACV-0010' }, 'ACV-0010')).drafts[0];
    expect(close.excludeEmpIds).toContain('ACV-0010');
  });

  it('says nothing for a personal to-do', () => {
    expect(map(ev('task.created', { ...taskRef, assignee: 'ACV-0007', assignedBy: 'ACV-0007', personal: true, size: 'XS', points: 1, estimatedHours: 1, startDate: RECENT, deadline: '2026-11-27T12:00:00.000Z', repeatRuleId: null }, 'ACV-0007')).skipped).toBe('no_notice');
    expect(map(ev('task.status_changed', { ...taskRef, assignee: 'ACV-0007', assignedBy: 'ACV-0007', personal: true, from: 'in_progress', to: 'submitted', reason: null }, 'ACV-0007')).skipped).toBe('no_notice');
  });

  it('says nothing when the event names nobody to tell', () => {
    expect(map(ev('scorecard.drafted', { scorecardId: SCORE_ID, empId: 'ACV-0003', month: '2026-10', kind: 'standard', reviewer: null, score: null, taskCount: 0, smallSample: true }))).toEqual({ drafts: [], skipped: 'no_notice' });
    expect(map(ev('task.comment_added', { ...taskRef, commentId: COMMENT_ID, assignee: 'ACV-0007', assignedBy: 'ACV-0004', mentions: ['ACV-0004'] }, 'ACV-0004')).skipped).toBe('no_notice');
    expect(map(ev('task.status_changed', { ...taskRef, assignee: 'ACV-0007', assignedBy: 'ACV-0004', personal: false, from: 'assigned', to: 'in_progress', reason: null }, 'ACV-0007')).skipped).toBe('no_notice');
  });

  it('says nothing about a check, a backup or a restore test that went well', () => {
    expect(map(ev('audit.integrity.checked', { ok: true, rows: 120, headSeq: 120, brokenAtSeq: null, reason: null })).skipped).toBe('no_notice');
    expect(map(ev('backup.completed', { kind: 'daily', ok: true, copiesKept: 30 })).skipped).toBe('no_notice');
    expect(map(ev('backup.restore_tested', { ok: true, byEmpId: 'ACV-0004' }, 'ACV-0004')).skipped).toBe('no_notice');
  });

  it('keeps the restore tester out of the failure notice', () => {
    const draft = map(ev('backup.restore_tested', { ok: false, byEmpId: 'ACV-0004' }, 'ACV-0004')).drafts[0];
    expect(draft.excludeEmpIds).toEqual(['ACV-0004']);
  });
});

describe('a replayed event creates nothing a second time', () => {
  it('gives the same drafts and the same keys every time', () => {
    for (const c of CASES) {
      const first = map(c.event, c.facts).drafts;
      const second = map({ ...c.event }, c.facts).drafts;
      expect(second, c.name).toEqual(first);
    }
  });

  it('resolves to keys that the second delivery finds already stored', () => {
    const event = ev('attendance.correction.requested', { empId: 'ACV-0013', date: '2026-11-23', approverEmpId: 'ACV-0003' }, 'ACV-0013');
    const rows = (drafts: NoticeDraft[]) =>
      drafts.flatMap((draft) => draft.recipients.flatMap((rule) => (rule.kind === 'person' ? [{ key: resolveDedupeKey(draft.dedupeKey, rule.empId) }] : [])));
    const first = rows(map(event).drafts);
    expect(first).toEqual([{ key: `${EVENT_ID}:ACV-0003:approval_waiting` }]);
    const stored = new Set(first.map((row) => row.key));
    const replay = planInserts(rows(map(event).drafts), stored);
    expect(replay.insert).toEqual([]);
    expect(replay.duplicates).toHaveLength(1);
  });

  it('uses a different key for a different event', () => {
    const released = () => ev('scorecard.released', { scorecardId: SCORE_ID, empId: 'ACV-0007', month: '2026-10', kind: 'standard', releasedBy: 'ACV-0004', automatic: false, hasRemark: false }, 'ACV-0004');
    const a = map(released()).drafts[0];
    const b = map({ ...released(), id: '4e5f6a7b-8c9d-4eaf-9b01-c2d3e4f5a6b7' }).drafts[0];
    expect(resolveDedupeKey(a.dedupeKey, 'ACV-0007')).not.toBe(resolveDedupeKey(b.dedupeKey, 'ACV-0007'));
  });

  it('gives one scorecard notice per reviewer and month however many drafts the job made', () => {
    const draftFor = (empId: string, id: string) => map({ ...ev('scorecard.drafted', { scorecardId: SCORE_ID, empId, month: '2026-10', kind: 'standard', reviewer: 'ACV-0004', score: 60, taskCount: 5, smallSample: false }), id }).drafts[0];
    const a = draftFor('ACV-0007', '1aaaaaaa-0000-4000-8000-000000000001');
    const b = draftFor('ACV-0008', '1aaaaaaa-0000-4000-8000-000000000002');
    expect(resolveDedupeKey(a.dedupeKey, 'ACV-0004')).toBe('scorecard.drafts:2026-10:ACV-0004');
    expect(resolveDedupeKey(b.dedupeKey, 'ACV-0004')).toBe('scorecard.drafts:2026-10:ACV-0004');
  });

  it('gives one chain alert per distinct break, not one per nightly check', () => {
    const night = (id: string, brokenAtSeq: number) => map({ ...ev('audit.integrity.checked', { ok: false, rows: 130, headSeq: 130, brokenAtSeq, reason: 'gap' }), id }).drafts[0];
    const first = night('2bbbbbbb-0000-4000-8000-000000000001', 57);
    const second = night('2bbbbbbb-0000-4000-8000-000000000002', 57);
    const other = night('2bbbbbbb-0000-4000-8000-000000000003', 90);
    expect(resolveDedupeKey(first.dedupeKey, 'ACV-0001')).toBe('audit.chain:57:57:1:ACV-0001');
    expect(resolveDedupeKey(second.dedupeKey, 'ACV-0001')).toBe(resolveDedupeKey(first.dedupeKey, 'ACV-0001'));
    expect(resolveDedupeKey(other.dedupeKey, 'ACV-0001')).not.toBe(resolveDedupeKey(first.dedupeKey, 'ACV-0001'));
  });

  it('alerts again when the same first break gets a newer or one more broken row, and says so in the text', () => {
    const night = (newestBrokenAtSeq: number, brokenRows: number) =>
      map(ev('audit.integrity.checked', { ok: false, rows: 1000, headSeq: 1000, brokenAtSeq: 57, reason: 'hash_mismatch', newestBrokenAtSeq, brokenRows })).drafts;
    const one = night(57, 1);
    const two = night(900, 2);
    expect(one.map((d) => resolveDedupeKey(d.dedupeKey, 'ACV-0001'))).toEqual(['audit.chain:57:57:1:ACV-0001', 'audit.chain:57:57:1:ACV-0001']);
    expect(two.map((d) => resolveDedupeKey(d.dedupeKey, 'ACV-0001'))).toEqual(['audit.chain:57:900:2:ACV-0001', 'audit.chain:57:900:2:ACV-0001']);
    expect(resolveDedupeKey(night(900, 2)[0].dedupeKey, 'ACV-0001')).toBe(resolveDedupeKey(two[0].dedupeKey, 'ACV-0001')); // unchanged: one alert
    expect(resolveDedupeKey(night(901, 2)[0].dedupeKey, 'ACV-0001')).not.toBe(resolveDedupeKey(two[0].dedupeKey, 'ACV-0001'));
    expect(resolveDedupeKey(night(900, 3)[0].dedupeKey, 'ACV-0001')).not.toBe(resolveDedupeKey(two[0].dedupeKey, 'ACV-0001'));
    expect(one[0].body).toBe('The audit log failed its check at row 57: a row was changed after it was written. Look into it today.');
    expect(two[0].body).toBe('The audit log failed its check at row 57: a row was changed after it was written. 2 places in the log do not match; the newest is at row 900. Look into it today.');
  });

  it('falls back to one alert per check when the break has no row number', () => {
    const draft = map(ev('audit.integrity.checked', { ok: false, rows: 10, headSeq: 10, brokenAtSeq: null, reason: 'truncated' })).drafts[0];
    expect(resolveDedupeKey(draft.dedupeKey, 'ACV-0001')).toBe(`audit.chain:event-${EVENT_ID}:ACV-0001`);
  });

  it('keeps the two drafts of one event from sharing a key for the same person', () => {
    for (const c of CASES) {
      const drafts = map(c.event, c.facts).drafts;
      const seen = new Map<string, string>();
      for (const draft of drafts) {
        for (const rule of draft.recipients) {
          if (rule.kind !== 'person') continue;
          const key = resolveDedupeKey(draft.dedupeKey, rule.empId);
          expect(seen.has(key), `${c.name}: ${key}`).toBe(false);
          seen.set(key, draft.row);
        }
      }
    }
  });
});

/** A kept row used where one plain event is enough: a released scorecard. */
const RELEASED = { scorecardId: SCORE_ID, empId: 'ACV-0007', month: '2026-11', kind: 'standard', releasedBy: 'ACV-0004', automatic: false, hasRemark: false };

describe('stale events (48 hours)', () => {
  const payload = RELEASED;
  const at = (ms: number) => new Date(NOW.getTime() - ms);
  const HOUR = 3_600_000;

  it('maps an event 47 hours old and one exactly 48 hours old', () => {
    expect(map(ev('scorecard.released', payload, 'system', at(47 * HOUR))).skipped).toBeNull();
    expect(map(ev('scorecard.released', payload, 'system', at(48 * HOUR))).skipped).toBeNull();
  });

  it('skips an event a millisecond past 48 hours, and a week old one', () => {
    expect(map(ev('scorecard.released', payload, 'system', at(48 * HOUR + 1)))).toEqual({ drafts: [], skipped: 'stale' });
    expect(map(ev('scorecard.released', payload, 'system', at(7 * 24 * HOUR))).skipped).toBe('stale');
    expect(map(ev('scorecard.released', payload, 'system', new Date('2026-09-01T00:00:00.000Z').toISOString())).skipped).toBe('stale');
  });

  it('does not treat an event a little in the future as stale', () => {
    expect(map(ev('scorecard.released', payload, 'system', new Date(NOW.getTime() + 60_000))).skipped).toBeNull();
  });

  it('skips old events of every mapped type (a first start after weeks of waiting events sends nothing)', () => {
    for (const c of CASES) {
      expect(map({ ...c.event, occurredAt: at(49 * HOUR) }, c.facts), c.name).toEqual({ drafts: [], skipped: 'stale' });
    }
  });
});

describe('events and payloads the mapper does not handle', () => {
  it('skips an unknown event type, and another version of a known one', () => {
    expect(map(ev('sales.deal.won', {}))).toEqual({ drafts: [], skipped: 'not_mapped' });
    expect(map(ev('auth.login', { empId: 'ACV-0003' }))).toEqual({ drafts: [], skipped: 'not_mapped' });
    expect(map({ ...ev('scorecard.released', RELEASED), version: 2 })).toEqual({ drafts: [], skipped: 'unsupported_version' });
  });

  it('skips a payload that is not what the contract says, instead of failing', () => {
    expect(map(ev('scorecard.released', { ...RELEASED, empId: '3f2c0a9e-0000-4000-8000-000000000000' })).skipped).toBe('invalid_payload');
    expect(map(ev('scorecard.released', { empId: 'ACV-0007' })).skipped).toBe('invalid_payload');
    expect(map(ev('scorecard.released', { ...RELEASED, month: 'November' })).skipped).toBe('invalid_payload');
    expect(map(ev('attendance.correction.requested', { empId: 'ACV-0013', date: 'tomorrow', approverEmpId: 'ACV-0003' })).skipped).toBe('invalid_payload');
    expect(map(ev('ledger.entry.submitted', { entryNumber: 'JE-1', source: 'manual', makerEmpId: 'ACV-0010', requiredLevel: 3, ownerNotice: null })).skipped).toBe('invalid_payload');
    expect(map(ev('ledger.entry.submitted', { entryNumber: 'JE-1', source: 'manual', makerEmpId: 'ACV-0010', requiredLevel: 2, ownerNotice: 'whatever' })).skipped).toBe('invalid_payload');
    expect(map(ev('task.reminder.due', { ...taskRef, kind: 'sometime', recipients: ['ACV-0007'], deadline: RECENT, day: '2026-11-24' })).skipped).toBe('invalid_payload');
    expect(map(ev('task.reminder.due', { ...taskRef, kind: 'overdue', recipients: 'ACV-0007', deadline: RECENT, day: '2026-11-24' })).skipped).toBe('invalid_payload');
    expect(map(ev('backup.completed', { ok: false, copiesKept: 3 })).skipped).toBe('invalid_payload');
  });

  it('skips an event with a time or an id it cannot use', () => {
    expect(map(ev('scorecard.released', RELEASED, 'system', 'not a time')).skipped).toBe('invalid_payload');
    expect(map({ ...ev('scorecard.released', RELEASED), id: 'bad id with spaces' }).skipped).toBe('invalid_payload');
  });
});

describe('hostile text', () => {
  const HOSTILE = '<img src=x onerror=alert(1)>"><script>steal()</script> & \u202eevil\u200b';
  const facts: MapperFacts = { names: { 'ACV-0004': `${HOSTILE}\r\nSecond line`, 'ACV-0007': HOSTILE }, taskTitles: { 'TSK-0142': `${HOSTILE}${'x'.repeat(400)}` } };

  it('stays in the title as written (a screen escapes it, a mail is plain text), on one line, within the limits', () => {
    const draft = map(
      ev('task.created', { ...taskRef, assignee: 'ACV-0007', assignedBy: 'ACV-0004', personal: false, size: 'M', points: 5, estimatedHours: 8, startDate: RECENT, deadline: '2026-11-27T12:00:00.000Z', repeatRuleId: null }, 'ACV-0004'),
      facts,
    ).drafts[0];
    expect(draft.title).toContain('<img src=x onerror=alert(1)>"><script>steal()</script> & evil');
    expect(draft.title).not.toMatch(/&(lt|gt|amp|quot);/);
    expect(draft.title).not.toMatch(/[\r\n\u202e\u200b]/);
    expect(Array.from(draft.title).length).toBeLessThanOrEqual(160);
    expect(draft.body).toContain('<img src=x onerror=alert(1)>');
    expect(draft.body).not.toMatch(/[\r\n]/);
    expect(isAppLink(draft.link)).toBe(true);
  });

  it('cuts a very long reason and a very long alert detail', () => {
    const rework = map(ev('task.status_changed', { ...taskRef, assignee: 'ACV-0007', assignedBy: 'ACV-0004', personal: false, from: 'under_review', to: 'rework', reason: `<b>${'long '.repeat(300)}</b>` }, 'ACV-0004')).drafts[0];
    expect(Array.from(rework.body ?? '').length).toBeLessThanOrEqual(500);
    expect(rework.body).toContain('Reason: <b>long');
    const alert = map(ev('activity.alert.raised', { alertId: ALERT_ID, kind: 'large_export', severity: 'high', empId: 'ACV-0013' }), { alertDetails: `${HOSTILE} ${'d'.repeat(900)}` }).drafts[0];
    expect(Array.from(alert.body ?? '').length).toBe(300);
    expect(alert.body).toContain('<script>steal()</script>');
  });

  it('can never put a hostile value into a link', () => {
    for (const c of CASES) {
      for (const draft of map(c.event, facts).drafts) expect(isAppLink(draft.link), `${c.name}: ${draft.link}`).toBe(true);
    }
  });
});

describe('only the keys the mapper names are read', () => {
  it('never prints an amount, salary, score or bank number that sits in the payload', () => {
    const secrets = { amount: '125000.00', salary: 90000, score: 87.5, bankAccount: 'PK36SCBL0000001123456702', total: '999,999.00', balance: 424242 };
    const events: MapperEvent[] = [
      ev('ledger.entry.submitted', { entryNumber: 'JE-2026-0311', source: 'manual', makerEmpId: 'ACV-0010', requiredLevel: 2, ownerNotice: 'large_amount', ...secrets }, 'ACV-0010'),
      ev('attendance.correction.requested', { empId: 'ACV-0013', date: '2026-11-23', approverEmpId: 'ACV-0004', ...secrets }, 'ACV-0013'),
      ev('backup.completed', { kind: 'daily', ok: false, copiesKept: 12, ...secrets }),
      ev('scorecard.released', { scorecardId: SCORE_ID, empId: 'ACV-0007', month: '2026-10', kind: 'standard', releasedBy: 'ACV-0004', automatic: false, hasRemark: false, ...secrets }, 'ACV-0004'),
      ev('scorecard.dispute_decided', { disputeId: DISPUTE_ID, scorecardId: SCORE_ID, empId: 'ACV-0007', month: '2026-10', taskNumber: 'TSK-0099', decision: 'changed', decidedBy: 'ACV-0004', ratingBefore: 2, ratingAfter: 4, scoreBefore: 71, scoreAfter: 75, ...secrets }, 'ACV-0004'),
      ev('finance.period.close_requested', { month: '2026-10', byEmpId: 'ACV-0010', ...secrets }, 'ACV-0010'),
    ];
    for (const event of events) {
      const result = map(event);
      expect(result.drafts.length, event.type).toBeGreaterThan(0);
      for (const draft of result.drafts) {
        const text = `${draft.title} ${draft.body ?? ''}`;
        for (const value of ['125000', '90000', '87.5', 'PK36', '999,999', '424242', '71', '75']) expect(text, `${event.type}: ${value}`).not.toContain(value);
      }
    }
  });
});
