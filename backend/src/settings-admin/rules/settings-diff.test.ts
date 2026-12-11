import { describe, expect, it } from 'vitest';
import { changesFromAudit } from '../../activity/rules/activity-changes';
import { diffSettings, hasChanges, settingsAuditDetails } from './settings-diff';

describe('diffSettings', () => {
  it('lists only the changed fields, with old and new values', () => {
    const diff = diffSettings({ largeExportRows: 500, newCity: true, outsideFrom: '20:00' }, { largeExportRows: 800, newCity: true, outsideFrom: '21:00' });
    expect(diff).toEqual({
      before: { largeExportRows: 500, outsideFrom: '20:00' },
      after: { largeExportRows: 800, outsideFrom: '21:00' },
      changed: ['largeExportRows', 'outsideFrom'],
      hidden: [],
    });
  });

  it('finds nothing when nothing changed, whatever the key order', () => {
    const diff = diffSettings({ a: 1, b: { x: 1, y: 2 }, c: [1, 2] }, { c: [1, 2], b: { y: 2, x: 1 }, a: 1 });
    expect(diff).toEqual({ before: {}, after: {}, changed: [], hidden: [] });
    expect(hasChanges(diff)).toBe(false);
  });

  it('sees a change of an array (order counts) and of a nested value', () => {
    expect(diffSettings({ list: [1, 2] }, { list: [2, 1] }).changed).toEqual(['list']);
    expect(diffSettings({ list: [1, 2] }, { list: [1, 2, 3] }).changed).toEqual(['list']);
    expect(diffSettings({ o: { a: { b: 1 } } }, { o: { a: { b: 2 } } }).changed).toEqual(['o']);
  });

  it('tells 1, "1", true and null apart', () => {
    expect(diffSettings({ v: 1 }, { v: '1' }).changed).toEqual(['v']);
    expect(diffSettings({ v: true }, { v: 1 }).changed).toEqual(['v']);
    expect(diffSettings({ v: null }, { v: '' }).changed).toEqual(['v']);
    expect(diffSettings({ v: 0 }, { v: false }).changed).toEqual(['v']);
  });

  it('counts a field that exists on one side only as changed, and leaves the missing side out', () => {
    expect(diffSettings({}, { syncFailingMinutes: 60 })).toEqual({ before: {}, after: { syncFailingMinutes: 60 }, changed: ['syncFailingMinutes'], hidden: [] });
    expect(diffSettings({ rawSyncDays: 30 }, {})).toEqual({ before: { rawSyncDays: 30 }, after: {}, changed: ['rawSyncDays'], hidden: [] });
  });

  it('treats an undefined value as missing', () => {
    expect(diffSettings({ a: undefined, b: 1 }, { b: 1 }).changed).toEqual([]);
    expect(diffSettings({ b: 1 }, { b: 1, a: undefined }).changed).toEqual([]);
  });

  it('sorts the changed names', () => {
    expect(diffSettings({ z: 1, a: 1, m: 1 }, { z: 2, a: 2, m: 2 }).changed).toEqual(['a', 'm', 'z']);
  });

  it('never changes its inputs and does not share their objects', () => {
    const before = { o: { a: 1 }, secretNote: 'x' };
    const after = { o: { a: 2 }, secretNote: 'x' };
    const copy = structuredClone({ before, after });
    const diff = diffSettings(before, after);
    expect({ before, after }).toEqual(copy);
    (diff.after.o as { a: number }).a = 99;
    expect(after.o.a).toBe(2);
  });
});

describe('no secrets in the audit row', () => {
  it('does not copy a field whose name is a secret or an identifier, and lists its name', () => {
    const diff = diffSettings(
      { apiKey: 'OLD-KEY', accountNumber: '0123456789', cnic: '35202-1234567-1', note: 'a' },
      { apiKey: 'NEW-KEY', accountNumber: '9876543210', cnic: '35202-7654321-9', note: 'b' },
    );
    expect(diff.changed).toEqual(['accountNumber', 'apiKey', 'cnic', 'note']);
    expect(diff.hidden).toEqual(['accountNumber', 'apiKey', 'cnic']);
    expect(diff.before).toEqual({ note: 'a' });
    expect(diff.after).toEqual({ note: 'b' });
    const text = JSON.stringify(diff);
    for (const secret of ['OLD-KEY', 'NEW-KEY', '0123456789', '9876543210', '35202']) expect(text, secret).not.toContain(secret);
  });

  it('drops a secret inside a nested value and scrubs text that holds an IBAN or a CNIC', () => {
    const diff = diffSettings({ extra: { token: 't1', keep: 1 }, address: 'old' }, { extra: { token: 't2', keep: 2 }, address: 'pay PK36SCBL0000001123456702 CNIC 35202-1234567-1' });
    expect(diff.after).toEqual({ extra: { keep: 2 }, address: 'pay [hidden] CNIC [hidden]' });
    expect(JSON.stringify(diff)).not.toContain('t1');
    expect(JSON.stringify(diff)).not.toContain('t2');
  });

  it('cuts a very long text', () => {
    const diff = diffSettings({ note: 'a' }, { note: 'x'.repeat(2000) });
    expect((diff.after.note as string).length).toBe(500);
    expect((diff.after.note as string).endsWith('…')).toBe(true);
  });

  it('keeps the ordinary and the pay and finance names (the audit screen hides those from people without the right)', () => {
    const diff = diffSettings({ stepUpAbove: '50000.00', salaryViewsPerHour: 5 }, { stepUpAbove: '40000.00', salaryViewsPerHour: 3 });
    expect(diff.hidden).toEqual([]);
    expect(diff.after).toEqual({ stepUpAbove: '40000.00', salaryViewsPerHour: 3 });
  });
});

describe('settingsAuditDetails', () => {
  it('is { before, after, version }, which the audit screen turns into field changes', () => {
    const details = settingsAuditDetails(diffSettings({ largeExportRows: 500, newCity: true }, { largeExportRows: 800, newCity: true }), 3);
    expect(details).toEqual({ before: { largeExportRows: 500 }, after: { largeExportRows: 800 }, version: 3 });
    expect(changesFromAudit(details)).toEqual([{ field: 'Large export rows', from: '500', to: '800' }]);
  });

  it('adds the hidden field names only when there are some', () => {
    const details = settingsAuditDetails(diffSettings({ apiKey: 'a' }, { apiKey: 'b' }), 1);
    expect(details).toEqual({ before: {}, after: {}, version: 1, hiddenFields: ['apiKey'] });
    expect(settingsAuditDetails(diffSettings({}, {}), 0)).toEqual({ before: {}, after: {}, version: 0 });
  });
});
