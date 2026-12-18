import { APPROVAL_TYPES, ESSENTIAL_NOTIFICATION_TYPES as ESSENTIAL_TYPES } from '@aceva/contracts';
import { describe, expect, it } from 'vitest';
import {
  SUMMARY_MINUTE_OF_DAY,
  anchorLine,
  buildDigest,
  digestWindow,
  groupHeldByPerson,
  nextSummaryAt,
  previousSummaryDay,
  summaryBody,
  summaryDue,
  summaryJobKey,
  summaryRunAt,
  summaryTitle,
  type DigestInput,
  type ApprovalKind,
  type HeldNotice,
} from './daily-digest';

const HASH = '0123456789abcdef'.repeat(4);

describe('the schedule (08:30 Pakistan time, Monday to Friday)', () => {
  it('runs on weekdays only', () => {
    expect(summaryDue('2026-11-20')).toBe(true); // Friday
    expect(summaryDue('2026-11-21')).toBe(false); // Saturday
    expect(summaryDue('2026-11-22')).toBe(false); // Sunday
    expect(summaryDue('2026-11-23')).toBe(true); // Monday
    expect(summaryDue('2026-11-24')).toBe(true);
  });

  it('refuses a day that is not a day', () => {
    expect(() => summaryDue('24 Nov 2026')).toThrow(RangeError);
    expect(() => summaryRunAt('2026-13-01')).toThrow(RangeError);
    expect(() => summaryJobKey('')).toThrow(RangeError);
  });

  it('is at 08:30 in Pakistan, which is 03:30 UTC', () => {
    expect(SUMMARY_MINUTE_OF_DAY).toBe(510);
    expect(summaryRunAt('2026-11-24').toISOString()).toBe('2026-11-24T03:30:00.000Z');
    expect(summaryJobKey('2026-11-24')).toBe('notifications.daily_summary:2026-11-24');
  });

  it('finds the next summary after a moment', () => {
    // Tuesday 10:00 in Pakistan: tomorrow
    expect(nextSummaryAt(new Date('2026-11-24T05:00:00.000Z')).toISOString()).toBe('2026-11-25T03:30:00.000Z');
    // Tuesday 07:00 in Pakistan: today
    expect(nextSummaryAt(new Date('2026-11-24T02:00:00.000Z')).toISOString()).toBe('2026-11-24T03:30:00.000Z');
    // exactly 08:30: the next one
    expect(nextSummaryAt(new Date('2026-11-24T03:30:00.000Z')).toISOString()).toBe('2026-11-25T03:30:00.000Z');
    // Friday after the summary: Monday
    expect(nextSummaryAt(new Date('2026-11-20T10:00:00.000Z')).toISOString()).toBe('2026-11-23T03:30:00.000Z');
    // Saturday and Sunday: Monday
    expect(nextSummaryAt(new Date('2026-11-21T10:00:00.000Z')).toISOString()).toBe('2026-11-23T03:30:00.000Z');
    expect(nextSummaryAt(new Date('2026-11-22T22:00:00.000Z')).toISOString()).toBe('2026-11-23T03:30:00.000Z');
  });

  it('counts the notices since the last summary, so Monday covers the weekend', () => {
    expect(previousSummaryDay('2026-11-24')).toBe('2026-11-23');
    expect(previousSummaryDay('2026-11-23')).toBe('2026-11-20');
    const monday = digestWindow('2026-11-23');
    expect(monday.from.toISOString()).toBe('2026-11-20T03:30:00.000Z');
    expect(monday.to.toISOString()).toBe('2026-11-23T03:30:00.000Z');
  });
});

describe('groupHeldByPerson (the notices held back for a summary: their delivery row says daily_summary)', () => {
  const at = (iso: string) => new Date(iso);
  const notice = (empId: string, type: HeldNotice['type'], iso: string): HeldNotice => ({ empId, type, createdAt: at(iso) });

  it('counts the held notices of each person, by type', () => {
    const grouped = groupHeldByPerson(
      [notice('ACV-0003', 'task_overdue', '2026-11-23T10:00:00.000Z'), notice('ACV-0003', 'task_overdue', '2026-11-23T11:00:00.000Z'), notice('ACV-0003', 'payslip_available', '2026-11-23T12:00:00.000Z'), notice('ACV-0004', 'leave_answered', '2026-11-23T12:00:00.000Z')],
      '2026-11-24',
    );
    expect(grouped.get('ACV-0003')).toEqual({ task_overdue: 2, payslip_available: 1 });
    expect(grouped.get('ACV-0004')).toEqual({ leave_answered: 1 });
    expect(grouped.has('ACV-0007')).toBe(false);
  });

  it('never counts approvals and security alerts: they are sent at once', () => {
    const grouped = groupHeldByPerson(
      ESSENTIAL_TYPES.map((type) => notice('ACV-0003', type, '2026-11-23T10:00:00.000Z')),
      '2026-11-24',
    );
    expect(grouped.size).toBe(0);
  });

  it('keeps to the window: from the last summary (included) to this one (not included)', () => {
    const grouped = groupHeldByPerson(
      [
        notice('ACV-0003', 'task_assigned', '2026-11-23T03:29:59.999Z'), // before the last summary
        notice('ACV-0003', 'task_assigned', '2026-11-23T03:30:00.000Z'), // exactly the last summary: counted
        notice('ACV-0003', 'task_assigned', '2026-11-24T03:29:59.999Z'), // just before this summary: counted
        notice('ACV-0003', 'task_assigned', '2026-11-24T03:30:00.000Z'), // exactly this summary: next time
      ],
      '2026-11-24',
    );
    expect(grouped.get('ACV-0003')).toEqual({ task_assigned: 2 });
  });

  it('gives Monday the weekend', () => {
    const grouped = groupHeldByPerson([notice('ACV-0003', 'task_assigned', '2026-11-21T10:00:00.000Z'), notice('ACV-0003', 'task_assigned', '2026-11-22T10:00:00.000Z')], '2026-11-23');
    expect(grouped.get('ACV-0003')).toEqual({ task_assigned: 2 });
  });
});

describe('anchorLine', () => {
  it('writes the newest row, the row count and the hash', () => {
    expect(anchorLine({ rows: 120, headSeq: 120, headHash: HASH })).toBe(`row 120 of 120 rows, hash ${HASH}`);
    expect(anchorLine({ rows: 1, headSeq: 1, headHash: HASH })).toBe(`row 1 of 1 row, hash ${HASH}`);
  });

  it('writes nothing for an empty chain or anything that is not a SHA-256 in hex', () => {
    expect(anchorLine({ rows: 0, headSeq: null, headHash: null })).toBeNull();
    expect(anchorLine({ rows: 5, headSeq: 5, headHash: null })).toBeNull();
    expect(anchorLine({ rows: 5, headSeq: 5, headHash: 'not a hash' })).toBeNull();
    expect(anchorLine({ rows: 5, headSeq: 5, headHash: HASH.toUpperCase() })).toBeNull();
    expect(anchorLine({ rows: 5, headSeq: 5, headHash: `${HASH}0` })).toBeNull();
    expect(anchorLine({ rows: 5, headSeq: 0, headHash: HASH })).toBeNull();
    expect(anchorLine({ rows: 5, headSeq: 1.5, headHash: HASH })).toBeNull();
  });
});

describe('buildDigest', () => {
  const day = '2026-11-24';
  const base: DigestInput = { day, isOwner: false };
  const audit = { ok: true, checkedAt: new Date('2026-11-23T20:45:00.000Z'), rows: 120, headSeq: 120, headHash: HASH };

  it('has a title with the weekday', () => {
    const digest = buildDigest(base);
    expect(digest.title).toBe('Daily summary: Tuesday 24 Nov 2026');
    expect(summaryTitle(day)).toBe(digest.title);
  });

  it('has nothing to send when there is nothing to say', () => {
    expect(buildDigest(base)).toMatchObject({ hasContent: false, sections: [] });
    expect(buildDigest({ ...base, approvals: { leave: 0 }, suppressed: { task_overdue: 0 }, openSecurityAlerts: 0, teamOverdueTasks: 0 }).hasContent).toBe(false);
  });

  it('lists the approvals waiting, by kind, with counts', () => {
    const digest = buildDigest({ ...base, approvals: { leave: 3, journal_entry: 1, task_review: 2, payroll: 0 } });
    expect(digest.hasContent).toBe(true);
    expect(digest.sections[0]).toEqual({
      title: 'Waiting for your decision',
      items: [{ label: '3 leave requests' }, { label: '2 task reviews' }, { label: '1 journal entry' }],
    });
  });

  it('has words for every type of the approvals inbox, with the Won requests and commission lines of Module 15, as counts only', () => {
    const one = buildDigest({ ...base, approvals: { won_deal: 1, commission: 1 } });
    expect(one.sections[0]).toEqual({ title: 'Waiting for your decision', items: [{ label: '1 won deal' }, { label: '1 commission line' }] });
    const many = buildDigest({ ...base, approvals: { won_deal: 3, commission: 2 } });
    expect(many.sections[0].items).toEqual([{ label: '3 won deals' }, { label: '2 commission lines' }]);
    // A type of the inbox without words here would silently be missing from the summary.
    const everything = Object.fromEntries(APPROVAL_TYPES.map((type) => [type, 1])) as Partial<Record<ApprovalKind, number>>;
    expect(buildDigest({ ...base, approvals: everything }).sections[0].items).toHaveLength(APPROVAL_TYPES.length);
  });

  it('lists the team, the notices left for the summary, and open alerts', () => {
    const digest = buildDigest({
      ...base,
      teamOverdueTasks: 4,
      absencesYesterday: 1,
      suppressed: { task_overdue: 2, payslip_available: 1 },
      openSecurityAlerts: 2,
    });
    expect(digest.sections.map((s) => s.title)).toEqual(['Your team', 'Notices since the last summary', 'Security']);
    expect(digest.sections[0].items).toEqual([{ label: '4 overdue tasks' }, { label: '1 person not checked in', value: 'yesterday, by 08:30' }]);
    expect(digest.sections[1].items).toEqual([{ label: 'Overdue tasks', value: 2 }, { label: 'Payslips', value: 1 }]);
    expect(digest.sections[2].items).toEqual([{ label: '2 open security alerts' }]);
  });

  it('never lists an essential type among the notices left for the summary', () => {
    const suppressed = Object.fromEntries(ESSENTIAL_TYPES.map((type) => [type, 5]));
    const digest = buildDigest({ ...base, suppressed });
    expect(digest.hasContent).toBe(false);
  });

  it('prints only whole, non-negative counts', () => {
    const digest = buildDigest({ ...base, approvals: { leave: 2.9, payroll: -4, dispute: Number.NaN }, openSecurityAlerts: Number.POSITIVE_INFINITY });
    expect(digest.sections).toEqual([{ title: 'Waiting for your decision', items: [{ label: '2 leave requests' }] }]);
  });

  it('shows the audit and backup status with times in Pakistan time', () => {
    const digest = buildDigest({
      ...base,
      audit,
      backup: { lastBackupAt: new Date('2026-11-23T21:03:00.000Z'), lastBackupOk: true, lastRestoreTestOk: true },
    });
    expect(digest.sections).toEqual([
      {
        title: 'System',
        items: [
          { label: 'Audit log: no change found', value: 'checked 24 Nov 2026 01:45' },
          { label: 'Last backup succeeded', value: '24 Nov 2026 02:03' },
          { label: 'Last restore test passed' },
        ],
      },
    ]);
  });

  it('says plainly when the audit log or the last backup failed, or no backup exists', () => {
    const failed = buildDigest({ ...base, audit: { ...audit, ok: false }, backup: { lastBackupAt: new Date('2026-11-23T21:03:00.000Z'), lastBackupOk: false, lastRestoreTestOk: false } });
    const labels = failed.sections[0].items.map((i) => i.label);
    expect(labels).toEqual(['Audit log: FAILED its last check, look into it today', 'Last backup FAILED', 'Last restore test FAILED']);
    const none = buildDigest({ ...base, backup: { lastBackupAt: null, lastBackupOk: false, lastRestoreTestOk: null } });
    expect(none.sections[0].items).toEqual([{ label: 'No backup has run yet', value: null }]);
  });

  it('puts the audit anchor line in the Owner summary only', () => {
    const owner = buildDigest({ ...base, isOwner: true, audit });
    const anchor = owner.sections.find((s) => s.title === 'Audit log anchor');
    expect(anchor).toBeDefined();
    expect(anchor!.items.some((item) => item.value === `row 120 of 120 rows, hash ${HASH}` && item.mono === true)).toBe(true);
    const other = buildDigest({ ...base, isOwner: false, audit });
    expect(other.sections.find((s) => s.title === 'Audit log anchor')).toBeUndefined();
    expect(JSON.stringify(other)).not.toContain(HASH);
  });

  it('leaves the anchor out for the Owner when the chain is empty or the hash is not a hash', () => {
    expect(buildDigest({ ...base, isOwner: true, audit: { ...audit, rows: 0, headSeq: null, headHash: null } }).sections.find((s) => s.title === 'Audit log anchor')).toBeUndefined();
    expect(buildDigest({ ...base, isOwner: true, audit: { ...audit, headHash: '<script>x</script>' } }).sections.find((s) => s.title === 'Audit log anchor')).toBeUndefined();
  });

  it('contains only counts and fixed words: no name, no amount, no id', () => {
    const digest = buildDigest({
      ...base,
      isOwner: true,
      recipientName: 'Omar Farooq',
      approvals: { leave: 2, journal_entry: 1, payroll: 1 },
      teamOverdueTasks: 3,
      suppressed: { task_assigned: 4 },
      openSecurityAlerts: 1,
      audit,
      backup: { lastBackupAt: new Date('2026-11-23T21:03:00.000Z'), lastBackupOk: true, lastRestoreTestOk: true },
    });
    const text = JSON.stringify(digest);
    expect(text).not.toMatch(/Omar|ACV-\d|PKR|USD|salary/i);
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
    expect(text).not.toMatch(/\d{1,3}(,\d{3})+/);
  });

  it('reads as the plain text of one notice: the sentence, each section under its title, one line per item', () => {
    const digest = buildDigest({ ...base, isOwner: true, approvals: { leave: 2 }, absencesYesterday: 3, suppressed: { payslip_available: 1, leave_answered: 2 }, audit });
    const text = summaryBody(digest);
    expect(text.split('\n')[0]).toBe('Counts only, no names and no amounts. Open Aceva for the details.');
    expect(text).toContain('\n\nWAITING FOR YOUR DECISION\n- 2 leave requests');
    expect(text).toContain('\n\nYOUR TEAM\n- 3 people not checked in: yesterday, by 08:30');
    expect(text).toContain('\n\nNOTICES SINCE THE LAST SUMMARY\n- Leave answers: 2\n- Payslips: 1');
    expect(text).toContain('\n\nSYSTEM\n- Audit log: no change found: checked 24 Nov 2026 01:45');
    expect(text).toContain(`\n\nAUDIT LOG ANCHOR\n- Keep this line somewhere outside the database. If the log is ever changed, it will no longer match.\n- Newest row\n  row 120 of 120 rows, hash ${HASH}`);
    expect(text.endsWith(HASH)).toBe(true);
    expect(text).not.toContain('<');
  });

  it('keeps every label and value on its own line: a line break or a hidden character in one cannot add a line', () => {
    const text = summaryBody({ intro: 'One\r\nline', sections: [{ title: 'Your\nteam', items: [{ label: 'A\u202e label\nAUDIT LOG ANCHOR', value: 'x\ny' }] }, { title: 'Empty', items: [] }] });
    expect(text).toBe('One line\n\nYOUR TEAM\n- A label AUDIT LOG ANCHOR: x y');
  });
});
