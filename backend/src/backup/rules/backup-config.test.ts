import { describe, expect, it } from 'vitest';
import { BACKUP_MANUAL_JOB, BACKUP_NIGHTLY_JOB, BACKUP_RESTORE_TEST_JOB, ENSURE_EVERY_MS, backupJobsArmed, runRef } from './backup-config';

describe('backupJobsArmed', () => {
  it('is true only when background work is on AND backups are switched on', () => {
    expect(backupJobsArmed({ OUTBOX_DISPATCH_INTERVAL_MS: 5000, BACKUP_ENABLED: true })).toBe(true);
    expect(backupJobsArmed({ OUTBOX_DISPATCH_INTERVAL_MS: 1, BACKUP_ENABLED: true })).toBe(true);
  });

  it('is false in the automated tests (interval 0) whatever BACKUP_ENABLED says', () => {
    expect(backupJobsArmed({ OUTBOX_DISPATCH_INTERVAL_MS: 0, BACKUP_ENABLED: true })).toBe(false);
    expect(backupJobsArmed({ OUTBOX_DISPATCH_INTERVAL_MS: 0, BACKUP_ENABLED: false })).toBe(false);
  });

  it('is false when backups are off, however busy the background work is', () => {
    expect(backupJobsArmed({ OUTBOX_DISPATCH_INTERVAL_MS: 5000, BACKUP_ENABLED: false })).toBe(false);
    expect(backupJobsArmed({ OUTBOX_DISPATCH_INTERVAL_MS: -1, BACKUP_ENABLED: true })).toBe(false);
  });
});

describe('names', () => {
  it('uses the job types of the design and an hourly check', () => {
    expect([BACKUP_NIGHTLY_JOB, BACKUP_MANUAL_JOB, BACKUP_RESTORE_TEST_JOB]).toEqual(['backup.nightly', 'backup.manual', 'backup.restore_test']);
    expect(ENSURE_EVERY_MS).toBe(3_600_000);
  });

  it('runRef is the first eight hexadecimal characters of a run id, never the whole id', () => {
    expect(runRef('0B1C3A52-1111-4222-8333-444455556666')).toBe('0b1c3a52');
    expect(runRef('0b1c3a52-1111-4222-8333-444455556666')).not.toContain('1111');
  });
});
