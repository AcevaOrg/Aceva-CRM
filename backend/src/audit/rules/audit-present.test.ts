import { describe, expect, it } from 'vitest';
import { NO_RIGHTS, type RedactRights } from './audit-redact';
import { presentAuditRow, type RawAuditRow } from './audit-present';

const raw = (over: Partial<RawAuditRow> = {}): RawAuditRow => ({
  id: 'a1',
  occurredAt: new Date('2026-11-20T09:05:07.123Z'),
  actorEmpId: 'ACV-0003',
  action: 'org.level.changed',
  targetType: 'employee',
  targetId: 'ACV-0013',
  outcome: 'success',
  reason: 'Promoted after the review',
  details: { before: { level: 5 }, after: { level: 3 } },
  ip: '39.45.12.7',
  requestId: 'req-1',
  seq: 7,
  hash: 'a'.repeat(64),
  prevHash: 'b'.repeat(64),
  ...over,
});

const ALL: RedactRights = { canSeePay: true, canSeeFinance: true };

describe('presentAuditRow', () => {
  it('presents a normal row with module, category, summary and changes', () => {
    expect(presentAuditRow(raw(), ALL)).toEqual({
      id: 'a1',
      seq: 7,
      at: '2026-11-20T09:05:07.123Z',
      empId: 'ACV-0003',
      module: 'Access',
      action: 'permission_change',
      rawAction: 'org.level.changed',
      outcome: 'success',
      recordType: 'employee',
      recordId: 'ACV-0013',
      summary: 'Changed the level of ACV-0013 (Level: 5 → 3)',
      changes: [{ field: 'Level', from: '5', to: '3' }],
      reason: 'Promoted after the review',
      ip: '39.45.12.7',
      requestId: 'req-1',
      hash: 'a'.repeat(64),
      prevHash: 'b'.repeat(64),
      hiddenFields: 0,
    });
  });

  it('shows "system" when nobody acted, and a row that is not chained yet without a hash', () => {
    const p = presentAuditRow(raw({ actorEmpId: null, seq: null, hash: null, prevHash: null }), ALL);
    expect(p.empId).toBe('system');
    expect(p.seq).toBeNull();
    expect(p.hash).toBeNull();
  });

  it('redacts before it summarises: a secret never reaches the summary, the changes or the reason', () => {
    const p = presentAuditRow(
      raw({
        action: 'finance.settings.changed',
        details: { before: { apiKey: 'OLD-SECRET', stepUpAbove: '50000.00', note: 'x' }, after: { apiKey: 'NEW-SECRET', stepUpAbove: '40000.00', note: 'y' } },
        reason: 'Rotated to PK36SCBL0000001123456702',
      }),
      NO_RIGHTS,
    );
    const text = JSON.stringify(p);
    expect(text).not.toContain('SECRET');
    expect(text).not.toContain('50000');
    expect(text).not.toContain('40000');
    expect(text).not.toContain('PK36');
    expect(p.changes).toEqual([{ field: 'Note', from: 'x', to: 'y' }]);
    expect(p.summary).toBe('Changed the finance settings (Note: x → y)');
    expect(p.hiddenFields).toBe(4);
    expect(p.reason).toBe('Rotated to [hidden]');
  });

  it('keeps the pay and finance figures for a viewer who has the rights', () => {
    const p = presentAuditRow(raw({ action: 'finance.settings.changed', details: { before: { stepUpAbove: '50000.00' }, after: { stepUpAbove: '40000.00' } } }), ALL);
    expect(p.changes).toEqual([{ field: 'Step up above', from: '50000.00', to: '40000.00' }]);
  });

  it('classifies a denied outcome as denied and words the refusal', () => {
    const p = presentAuditRow(raw({ action: 'access.denied', outcome: 'denied', targetType: 'route', targetId: '/audit', reason: 'missing_permission', details: { attempted: 'GET /audit' } }), ALL);
    expect(p.action).toBe('denied');
    expect(p.module).toBe('Access');
    expect(p.summary).toBe('Blocked: tried to open or change route /audit (the person does not have the permission)');
  });

  it('keeps an unknown action safe', () => {
    const p = presentAuditRow(raw({ action: 'mystery.thing.happened', targetType: 'gizmo', targetId: 'G-1', details: null, reason: null }), ALL);
    expect(p).toMatchObject({ module: 'Other', action: 'edit', summary: 'Changed gizmo G-1', changes: [], reason: null });
  });

  it('turns an ISO text instant into the same ISO text and refuses a bad one', () => {
    expect(presentAuditRow(raw({ occurredAt: '2026-11-20T14:05:07.123+05:00' }), ALL).at).toBe('2026-11-20T09:05:07.123Z');
    expect(() => presentAuditRow(raw({ occurredAt: 'nope' }), ALL)).toThrow(RangeError);
  });
});
