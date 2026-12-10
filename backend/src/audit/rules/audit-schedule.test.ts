import { describe, expect, it } from 'vitest';
import { pkDate, pkMinuteOfDay } from '../../common/pakistan-time';
import {
  AUDIT_CHAIN_BATCH_MAX,
  AUDIT_CHAIN_CHECK_JOB,
  AUDIT_CHAIN_EVERY_MS,
  AUDIT_CHAIN_JOB,
  AUDIT_CHAIN_JOB_KEY,
  AUDIT_CHAIN_LOCK_KEY,
  AUDIT_CHAIN_LOOKBACK_ENTRIES,
  AUDIT_CHAIN_LOOKBACK_MS,
  auditChainCheckDaysToEnsure,
  auditChainCheckKey,
  auditChainCheckRunAt,
} from './audit-schedule';

describe('audit chain job names and numbers', () => {
  it('the names are the ones of the design and never change once deployed', () => {
    expect(AUDIT_CHAIN_JOB).toBe('audit.chain');
    expect(AUDIT_CHAIN_CHECK_JOB).toBe('audit.chain_check');
    expect(AUDIT_CHAIN_JOB_KEY).toBe('audit.chain:rolling');
    expect(auditChainCheckKey('2026-11-26')).toBe('audit.chain_check:2026-11-26');
  });

  it('the chain runs every 60 seconds, 5,000 rows at a time, with one fixed lock number', () => {
    expect(AUDIT_CHAIN_EVERY_MS).toBe(60_000);
    expect(AUDIT_CHAIN_BATCH_MAX).toBe(5000);
    expect(Number.isSafeInteger(AUDIT_CHAIN_LOCK_KEY)).toBe(true);
    expect(AUDIT_CHAIN_LOOKBACK_MS).toBeGreaterThanOrEqual(86_400_000); // longer than any transaction can stay open
    expect(AUDIT_CHAIN_LOOKBACK_ENTRIES).toBeGreaterThan(0);
  });
});

describe('the nightly check time', () => {
  it('is 01:45 Pakistan time on the day, which is 20:45 UTC the evening before', () => {
    const at = auditChainCheckRunAt('2026-11-26');
    expect(pkDate(at)).toBe('2026-11-26');
    expect(pkMinuteOfDay(at)).toBe(105);
    expect(at.toISOString()).toBe('2026-11-25T20:45:00.000Z');
  });

  it('is before the 02:00 backup, so the backup manifest can carry a verified head', () => {
    expect(pkMinuteOfDay(auditChainCheckRunAt('2026-12-01'))).toBeLessThan(2 * 60);
  });
});

describe('which days a server makes sure a check job exists for', () => {
  it('today and tomorrow, by the Pakistan day, not the UTC day', () => {
    // 22:30 UTC on 25 Nov is already 03:30 on 26 Nov in Pakistan
    expect(auditChainCheckDaysToEnsure(new Date('2026-11-25T22:30:00.000Z'))).toEqual(['2026-11-26', '2026-11-27']);
    expect(auditChainCheckDaysToEnsure(new Date('2026-11-25T10:00:00.000Z'))).toEqual(['2026-11-25', '2026-11-26']);
  });

  it('crosses a month and a year end', () => {
    expect(auditChainCheckDaysToEnsure(new Date('2026-12-31T10:00:00.000Z'))).toEqual(['2026-12-31', '2027-01-01']);
    expect(auditChainCheckDaysToEnsure(new Date('2026-02-28T10:00:00.000Z'))).toEqual(['2026-02-28', '2026-03-01']);
  });

  it("today's job is due in the past after 01:45: the check catches up after downtime", () => {
    const now = new Date('2026-11-25T10:00:00.000Z');
    const [today] = auditChainCheckDaysToEnsure(now);
    expect(auditChainCheckRunAt(today).getTime()).toBeLessThan(now.getTime());
  });
});
