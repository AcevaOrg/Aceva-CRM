import { describe, expect, it } from 'vitest';
import {
  EMP_TOKEN,
  MAX_DEDUPE_KEY_LENGTH,
  auditChainPrefix,
  businessKeyTemplate,
  eventKeyTemplate,
  isValidDedupeKey,
  planInserts,
  resolveDedupeKey,
  scorecardDraftsPrefix,
  summaryKey,
} from './notification-dedupe';

const EVENT = '0b1c3a52-77f4-4a6e-9c0d-1f5e8d2a4b66';

describe('event keys', () => {
  it('are "<event id>:<Emp-ID>:<type>"', () => {
    const template = eventKeyTemplate(EVENT, 'approval_waiting');
    expect(template).toBe(`${EVENT}:${EMP_TOKEN}:approval_waiting`);
    expect(resolveDedupeKey(template, 'ACV-0003')).toBe(`${EVENT}:ACV-0003:approval_waiting`);
  });

  it('differ per recipient and per type, and are the same when the event is delivered again', () => {
    const a = resolveDedupeKey(eventKeyTemplate(EVENT, 'task_assigned'), 'ACV-0007');
    const again = resolveDedupeKey(eventKeyTemplate(EVENT, 'task_assigned'), 'ACV-0007');
    expect(again).toBe(a);
    expect(resolveDedupeKey(eventKeyTemplate(EVENT, 'task_assigned'), 'ACV-0008')).not.toBe(a);
    expect(resolveDedupeKey(eventKeyTemplate(EVENT, 'task_overdue'), 'ACV-0007')).not.toBe(a);
    expect(resolveDedupeKey(eventKeyTemplate('another-event', 'task_assigned'), 'ACV-0007')).not.toBe(a);
  });

  it('refuse an event id that does not belong in a key', () => {
    for (const bad of ['', 'has space', 'a:b', '{emp}', 'x'.repeat(65), 'é']) expect(() => eventKeyTemplate(bad, 'task_assigned'), bad).toThrow(RangeError);
  });
});

describe('business keys', () => {
  it('give one notice per person for a fact, whatever event announced it', () => {
    expect(resolveDedupeKey(businessKeyTemplate(scorecardDraftsPrefix('2026-10')), 'ACV-0004')).toBe('scorecard.drafts:2026-10:ACV-0004');
    expect(resolveDedupeKey(businessKeyTemplate(auditChainPrefix(57)), 'ACV-0001')).toBe('audit.chain:57:57:1:ACV-0001');
    expect(resolveDedupeKey(businessKeyTemplate(auditChainPrefix(57, 900, 2)), 'ACV-0001')).toBe('audit.chain:57:900:2:ACV-0001');
  });

  it('are new when the first broken row, the newest one or the count changes, and the same when none does', () => {
    const key = (first: number, newest: number, count: number) => resolveDedupeKey(businessKeyTemplate(auditChainPrefix(first, newest, count)), 'ACV-0003');
    const known = key(57, 57, 1);
    expect(key(57, 57, 1)).toBe(known);
    for (const changed of [key(56, 57, 1), key(57, 900, 1), key(57, 57, 2), key(57, 900, 2)]) expect(changed).not.toBe(known);
    expect(new Set([key(57, 900, 2), key(57, 901, 2), key(57, 900, 3)]).size).toBe(3);
  });

  it('are the same on every night the same break is found, and new for a new break', () => {
    const tonight = resolveDedupeKey(businessKeyTemplate(auditChainPrefix(57)), 'ACV-0003');
    const tomorrow = resolveDedupeKey(businessKeyTemplate(auditChainPrefix(57)), 'ACV-0003');
    expect(tomorrow).toBe(tonight);
    expect(resolveDedupeKey(businessKeyTemplate(auditChainPrefix(58)), 'ACV-0003')).not.toBe(tonight);
  });

  it('refuse a bad prefix, month or row number', () => {
    expect(() => businessKeyTemplate('')).toThrow(RangeError);
    expect(() => businessKeyTemplate('has space')).toThrow(RangeError);
    expect(() => scorecardDraftsPrefix('2026-13')).toThrow(RangeError);
    expect(() => auditChainPrefix(-1)).toThrow(RangeError);
    expect(() => auditChainPrefix(1.5)).toThrow(RangeError);
    for (const [newest, count] of [[56, 1], [57.5, 1], [57, 0], [57, 1.5]]) expect(() => auditChainPrefix(57, newest, count), `${newest} ${count}`).toThrow(RangeError);
  });
});

describe('summaryKey', () => {
  it('is one per person and Pakistan day', () => {
    expect(summaryKey('ACV-0003', '2026-11-24')).toBe('summary:ACV-0003:2026-11-24');
    expect(summaryKey('ACV-0003', '2026-11-25')).not.toBe(summaryKey('ACV-0003', '2026-11-24'));
    expect(summaryKey('ACV-0004', '2026-11-24')).not.toBe(summaryKey('ACV-0003', '2026-11-24'));
  });

  it('refuses a bad Emp-ID or day', () => {
    expect(() => summaryKey('3', '2026-11-24')).toThrow(RangeError);
    expect(() => summaryKey('ACV-0003', '2026-13-01')).toThrow(RangeError);
    expect(() => summaryKey('ACV-0003', '24 Nov 2026')).toThrow(RangeError);
  });
});

describe('resolveDedupeKey', () => {
  it('refuses a recipient that is not an Emp-ID (a UUID must never get into a key) and a template without the token', () => {
    expect(() => resolveDedupeKey(`${EVENT}:{emp}:task_assigned`, EVENT)).toThrow(RangeError);
    expect(() => resolveDedupeKey(`${EVENT}:{emp}:task_assigned`, 'someone')).toThrow(RangeError);
    expect(() => resolveDedupeKey('no-token-here', 'ACV-0003')).toThrow(RangeError);
  });
});

describe('isValidDedupeKey', () => {
  it('accepts the keys this file makes and nothing that could break the column', () => {
    expect(isValidDedupeKey(resolveDedupeKey(eventKeyTemplate(EVENT, 'leave_requested'), 'ACV-0003'))).toBe(true);
    expect(isValidDedupeKey('summary:ACV-0003:2026-11-24')).toBe(true);
    expect(isValidDedupeKey('')).toBe(false);
    expect(isValidDedupeKey('has space')).toBe(false);
    expect(isValidDedupeKey('line\nbreak')).toBe(false);
    expect(isValidDedupeKey('x'.repeat(MAX_DEDUPE_KEY_LENGTH + 1))).toBe(false);
    expect(isValidDedupeKey(null)).toBe(false);
  });
});

describe('planInserts (a replayed event creates nothing twice)', () => {
  const rows = [
    { key: 'e1:ACV-0003:approval_waiting', empId: 'ACV-0003' },
    { key: 'e1:ACV-0004:approval_waiting', empId: 'ACV-0004' },
  ];

  it('writes every row the first time', () => {
    const plan = planInserts(rows, new Set());
    expect(plan.insert).toEqual(rows);
    expect(plan.duplicates).toEqual([]);
  });

  it('writes nothing when the same event is processed again', () => {
    const stored = new Set(rows.map((row) => row.key));
    const plan = planInserts(rows, stored);
    expect(plan.insert).toEqual([]);
    expect(plan.duplicates).toEqual(rows);
  });

  it('writes only the missing row after a crash half way', () => {
    const plan = planInserts(rows, new Set([rows[0].key]));
    expect(plan.insert).toEqual([rows[1]]);
    expect(plan.duplicates).toEqual([rows[0]]);
  });

  it('keeps one row when a batch lists the same person twice, and does not change its input', () => {
    const doubled = [rows[0], rows[0], rows[1]];
    const stored = new Set<string>();
    const plan = planInserts(doubled, stored);
    expect(plan.insert).toEqual([rows[0], rows[1]]);
    expect(plan.duplicates).toEqual([rows[0]]);
    expect(stored.size).toBe(0);
    expect(doubled).toHaveLength(3);
  });
});
