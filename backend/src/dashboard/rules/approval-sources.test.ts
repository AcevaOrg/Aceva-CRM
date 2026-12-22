import { describe, expect, it } from 'vitest';
import { APPROVAL_TYPES } from '@aceva/contracts';
import {
  APPROVAL_SCREENS,
  DASHBOARD_APPROVAL_TYPES,
  approvalHref,
  clipText,
  countByType,
  decideInModuleBody,
  formatDayText,
  formatMonthText,
  formatRangeText,
  inOversight,
  journalWaitingFor,
  leaveWaitingFor,
  monthCloseWaitingFor,
  oldestFirst,
} from './approval-sources';

const holders = { director: 'ACV-0003', owner: 'ACV-0001' };

describe('the four types of the dashboard module', () => {
  it('are real inbox types and not the two modules that already have a provider', () => {
    for (const type of DASHBOARD_APPROVAL_TYPES) expect(APPROVAL_TYPES).toContain(type);
    for (const done of ['task_review', 'extension', 'scorecard', 'dispute']) expect(DASHBOARD_APPROVAL_TYPES).not.toContain(done);
    expect([...DASHBOARD_APPROVAL_TYPES].sort()).toEqual(['attendance_correction', 'journal_entry', 'leave', 'month_close']);
  });

  it('every type has a screen that is an app path', () => {
    for (const type of DASHBOARD_APPROVAL_TYPES) expect(APPROVAL_SCREENS[type].href, type).toMatch(/^\/[A-Za-z0-9/_?=&.-]*$/);
  });
});

describe('the answer of decide(): 409 decide_in_module with the module screen', () => {
  it('carries the code, the 409 and the link of the screen', () => {
    expect(decideInModuleBody('leave')).toMatchObject({ statusCode: 409, code: 'decide_in_module', href: '/leave?tab=approvals' });
    expect(decideInModuleBody('attendance_correction').href).toBe('/attendance?tab=corrections');
    expect(decideInModuleBody('month_close').href).toBe('/finance/close');
  });

  it('opens the one entry for journal entries, but only for a plain id', () => {
    expect(decideInModuleBody('journal_entry', '3f2b8c0e-1111-4222-8333-444455556666').href).toBe('/finance/ledger/3f2b8c0e-1111-4222-8333-444455556666');
    expect(approvalHref('journal_entry', 'a b')).toBe('/finance/ledger');
    expect(approvalHref('journal_entry')).toBe('/finance/ledger');
    expect(approvalHref('leave', 'abc')).toBe('/leave?tab=approvals');
  });

  it('never says who or what the item holds (no amount, no name)', () => {
    for (const type of DASHBOARD_APPROVAL_TYPES) expect(decideInModuleBody(type).message).toMatch(/^This is decided in .+\. Open it there\.$/);
  });
});

describe('text helpers', () => {
  it('clipText keeps one line and cuts with an ellipsis', () => {
    expect(clipText('short', 10)).toBe('short');
    expect(clipText('a\nb\r\nc\t d', 50)).toBe('a b c d');
    expect(clipText('abcdefghij', 5)).toBe('abcd…');
    expect(clipText('abcdefghij', 5)).toHaveLength(5);
    expect(clipText('   ', 5)).toBe('');
    expect(clipText('x'.repeat(400), 300)).toHaveLength(300);
  });

  it('formats days, ranges and months', () => {
    expect(formatDayText('2027-05-04')).toBe('4 May 2027');
    expect(formatDayText('2027-12-25')).toBe('25 Dec 2027');
    expect(formatDayText('nonsense')).toBe('nonsense');
    expect(formatRangeText('2027-05-04', '2027-05-04')).toBe('4 May 2027');
    expect(formatRangeText('2027-05-04', '2027-05-07')).toBe('4 May 2027 – 7 May 2027');
    expect(formatMonthText('2026-11')).toBe('November 2026');
    expect(formatMonthText('2026-13')).toBe('2026-13');
  });
});

describe('who a journal entry waits for', () => {
  it('level 2 (or unknown) is the Director, level 1 is the Owner', () => {
    expect(journalWaitingFor(2, holders)).toBe('ACV-0003');
    expect(journalWaitingFor(null, holders)).toBe('ACV-0003');
    expect(journalWaitingFor(1, holders)).toBe('ACV-0001');
    expect(journalWaitingFor(1, { director: 'ACV-0003', owner: null })).toBeNull();
  });
});

describe('month close and leave', () => {
  it('a month close waits for the Director, unless the Director ran it', () => {
    expect(monthCloseWaitingFor('ACV-0010', holders)).toBe('ACV-0003');
    expect(monthCloseWaitingFor('ACV-0003', holders)).toBeNull();
    expect(monthCloseWaitingFor('ACV-0010', { director: null, owner: 'ACV-0001' })).toBeNull();
  });

  it('a leave request waits for the approver of the waiting step', () => {
    expect(leaveWaitingFor([{ state: 'waiting', approverEmpId: 'ACV-0003' }])).toBe('ACV-0003');
    expect(leaveWaitingFor([{ state: 'done', approverEmpId: 'ACV-0004' }, { state: 'pending', approverEmpId: 'ACV-0003' }])).toBe('ACV-0003');
    expect(leaveWaitingFor([{ state: 'done', approverEmpId: 'ACV-0004' }])).toBeNull();
    expect(leaveWaitingFor([{ state: 'waiting', approverEmpId: null }])).toBeNull();
    expect(leaveWaitingFor([])).toBeNull();
  });
});

describe('oversight: somebody below the viewer must decide', () => {
  const below = new Set(['ACV-0003', 'ACV-0004', 'ACV-0006']);

  it('lists what waits for people below the viewer', () => {
    expect(inOversight('ACV-0003', 'ACV-0001', below)).toBe(true);
  });

  it('never lists the viewer\'s own decisions, people above, or nothing', () => {
    expect(inOversight('ACV-0001', 'ACV-0001', below)).toBe(false);
    expect(inOversight('ACV-0009', 'ACV-0001', below)).toBe(false);
    expect(inOversight(null, 'ACV-0001', below)).toBe(false);
    expect(inOversight('ACV-0003', 'ACV-0003', below)).toBe(false);
  });
});

describe('counts', () => {
  it('counts by type and sorts oldest first', () => {
    expect(countByType([{ type: 'leave' }, { type: 'month_close' }, { type: 'leave' }])).toEqual({ leave: 2, month_close: 1 });
    expect(countByType([])).toEqual({});
    expect(oldestFirst([{ createdAt: '2026-11-02T00:00:00.000Z' }, { createdAt: '2026-11-01T00:00:00.000Z' }]).map((i) => i.createdAt)).toEqual(['2026-11-01T00:00:00.000Z', '2026-11-02T00:00:00.000Z']);
  });
});
