import { describe, expect, it } from 'vitest';
import { VERSION_CONFLICT_MESSAGE, checkVersion, currentVersionOf } from './settings-concurrency';

describe('checkVersion', () => {
  it('accepts the version that was read and gives the next one', () => {
    expect(checkVersion(0, 0)).toEqual({ ok: true, next: 1 });
    expect(checkVersion(3, 3)).toEqual({ ok: true, next: 4 });
  });

  it('refuses an older version (someone else saved in between)', () => {
    expect(checkVersion(3, 4)).toEqual({ ok: false, status: 409, code: 'version_conflict', message: VERSION_CONFLICT_MESSAGE, currentVersion: 4 });
  });

  it('refuses a newer version too (a version the server never gave out)', () => {
    expect(checkVersion(5, 4)).toMatchObject({ ok: false, code: 'version_conflict', currentVersion: 4 });
  });

  it('refuses a first save made against an old read, and a save of an empty section against a stored one', () => {
    expect(checkVersion(0, 1)).toMatchObject({ ok: false, currentVersion: 1 });
    expect(checkVersion(1, 0)).toMatchObject({ ok: false, currentVersion: 0 });
  });

  it('treats a version that is not a whole number from 0 as a conflict', () => {
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(checkVersion(bad, 2), String(bad)).toMatchObject({ ok: false, code: 'version_conflict', currentVersion: 2 });
    }
    expect(checkVersion(2, -4)).toMatchObject({ ok: false, currentVersion: 0 });
  });

  it('says in plain words what to do', () => {
    expect(VERSION_CONFLICT_MESSAGE).toBe('Someone else changed this setting. Reload to see the latest values, then make your change again.');
  });

  it('two people who read version 2: the first save wins, the second gets the conflict', () => {
    let stored = 2;
    const first = checkVersion(2, stored);
    expect(first.ok).toBe(true);
    if (first.ok) stored = first.next;
    const second = checkVersion(2, stored);
    expect(second).toMatchObject({ ok: false, currentVersion: 3 });
  });
});

describe('currentVersionOf', () => {
  it('is 0 without a row and the row version otherwise', () => {
    expect(currentVersionOf(null)).toBe(0);
    expect(currentVersionOf(undefined)).toBe(0);
    expect(currentVersionOf({ version: 7 })).toBe(7);
  });
});
