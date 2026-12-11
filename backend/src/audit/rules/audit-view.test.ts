import { auditDetailViewSchema, auditRecordViewSchema } from '@aceva/contracts';
import { describe, expect, it } from 'vitest';
import { presentAuditRow, type PresentedAuditRow, type RawAuditRow } from './audit-present';
import { NO_RIGHTS } from './audit-redact';
import { auditRecordViewOf, capText } from './audit-view';

const H = (c: string) => c.repeat(64);

function raw(over: Partial<RawAuditRow> = {}): RawAuditRow {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    occurredAt: '2026-11-25T09:30:00.123Z',
    actorEmpId: 'ACV-0003',
    action: 'org.level.changed',
    targetType: 'employee',
    targetId: 'ACV-0013',
    outcome: 'success',
    reason: 'Promoted after review',
    details: { before: { level: 5 }, after: { level: 4 } },
    ip: '192.0.2.10',
    requestId: 'req-1',
    seq: 7,
    hash: H('a'),
    prevHash: H('b'),
    ...over,
  };
}

const view = (over: Partial<RawAuditRow> = {}) => auditRecordViewOf(presentAuditRow(raw(over), NO_RIGHTS));

describe('auditRecordViewOf', () => {
  it('fits the strict contract for an ordinary change, with its field changes', () => {
    const v = view();
    expect(auditRecordViewSchema.safeParse(v).success).toBe(true);
    expect(v).toMatchObject({ seq: 7, empId: 'ACV-0003', module: 'Access', action: 'permission_change', rawAction: 'org.level.changed', recordType: 'employee', recordId: 'ACV-0013', hash: H('a'), prevHash: H('b') });
    expect(v.changes).toEqual([{ field: 'Level', from: '5', to: '4' }]);
    expect(v.reason).toBe('Promoted after review');
  });

  it('a row that is not chained yet has no seq and no hashes (all three null)', () => {
    const v = view({ seq: null, hash: null, prevHash: null });
    expect(v).toMatchObject({ seq: null, hash: null, prevHash: null });
    expect(auditRecordViewSchema.safeParse(v).success).toBe(true);
  });

  it('a half-chained row (it cannot exist) is shown as not chained, never as half a chain', () => {
    const v = view({ seq: 3, hash: null, prevHash: H('b') });
    expect(v).toMatchObject({ seq: null, hash: null, prevHash: null });
    expect(auditRecordViewSchema.safeParse(v).success).toBe(true);
  });

  it('leaves out what is empty (no null reason, no empty changes, no hidden-field count) and the system actor is "system"', () => {
    const v = view({ actorEmpId: null, reason: null, ip: null, requestId: null, details: null });
    expect(v.empId).toBe('system');
    for (const key of ['reason', 'ip', 'requestId', 'changes', 'hiddenFields']) expect(key in v, key).toBe(false);
    expect(auditRecordViewSchema.safeParse(v).success).toBe(true);
  });

  it('a refused attempt has the action and the outcome denied', () => {
    const v = view({ action: 'access.denied', targetType: 'route', targetId: 'GET /audit', outcome: 'denied', reason: 'missing_permission', details: { missing: 'audit.view' } });
    expect(v).toMatchObject({ action: 'denied', outcome: 'denied' });
    expect(auditRecordViewSchema.safeParse(v).success).toBe(true);
  });

  it('an unknown action that ends in "failed" and succeeded is shown as an edit, not as a refusal (the contract forbids the mix)', () => {
    const v = view({ action: 'thing.job.failed', targetType: 'thing', targetId: 'T-1' });
    expect(v.action).toBe('edit');
    expect(auditRecordViewSchema.safeParse(v).success).toBe(true);
  });

  it('cuts every text to the contract limit (long values, long reasons, many changes)', () => {
    const before: Record<string, string> = {};
    const after: Record<string, string> = {};
    for (let i = 0; i < 80; i++) {
      before[`field${i}`] = 'x'.repeat(2000);
      after[`field${i}`] = 'y'.repeat(2000);
    }
    const v = view({ reason: 'r'.repeat(900), targetId: 't'.repeat(400), ip: '1'.repeat(100), requestId: 'q'.repeat(300), details: { before, after } });
    expect(v.changes).toHaveLength(50);
    expect(v.changes![0].from.length).toBeLessThanOrEqual(1000);
    expect(v.reason!.length).toBeLessThanOrEqual(500);
    expect(v.recordId!.length).toBeLessThanOrEqual(200);
    expect(auditRecordViewSchema.safeParse(v).success).toBe(true);
  });

  it('is also a valid detail view when the redacted details are added (no secret key can be in them)', () => {
    const presented: PresentedAuditRow = presentAuditRow(raw({ details: { before: { level: 5 }, after: { level: 4 }, password: 'x', nested: { apiKey: 'k', fine: 1 } } }), NO_RIGHTS);
    const detail = { ...auditRecordViewOf(presented), details: { before: { level: 5 }, after: { level: 4 } }, userAgent: 'Mozilla/5.0' };
    expect(auditDetailViewSchema.safeParse(detail).success).toBe(true);
    expect(JSON.stringify(auditRecordViewOf(presented))).not.toMatch(/password|apiKey/i);
  });
});

describe('capText', () => {
  it('keeps a short text and cuts a long one with an ellipsis', () => {
    expect(capText('abc', 5)).toBe('abc');
    expect(capText('abcdef', 5)).toBe('abcd…');
  });

  it('never cuts a surrogate pair in half', () => {
    const text = '😀'.repeat(10); // 10 code points, 20 UTF-16 units
    const cut = capText(text, 6);
    expect(Array.from(cut)).toHaveLength(6);
    expect(cut.endsWith('…')).toBe(true);
    expect(capText(text, 10)).toBe(text); // exactly at the limit in characters: kept
  });
});
