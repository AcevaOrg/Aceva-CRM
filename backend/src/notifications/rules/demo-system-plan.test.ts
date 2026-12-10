import { backupRestoreTestViewSchema, isEssentialNotificationType, notificationViewSchema } from '@aceva/contracts';
import { describe, expect, it } from 'vitest';
import {
  DEMO_KEY_ID,
  DEMO_NOTICE_KEY_PREFIX,
  DEMO_NOTICE_RECIPIENTS,
  DEMO_SAMPLE_NOTE,
  buildDemoSystemPlan,
  demoBackupDays,
  type DemoSystemFacts,
} from '../../../prisma/seed-demo-system';
import { addDays, pkDate, pkInstant } from '../../common/pakistan-time';
import { copyCounts, parseBackupObjectKey, restoreTestDue, type BackupRunFact } from '../../backup/rules/backup-rules';
import { isValidDedupeKey } from './notification-dedupe';
import { isAppLink, isNotificationType } from './notification-rules';
import { BODY_MAX_CHARS, TITLE_MAX_CHARS, plainLine } from './notification-text';

/**
 * The demo notices and backup rows (prisma/seed-demo-system.ts), without a database: who gets which notice, plain text with no amount
 * and no internal id, keys that do not move with the day, 7 daily and 1 monthly made-up backups that are always in the past, and
 * references that retention would never delete.
 */
const TODAY = '2026-11-24';
const PENDING = { number: 'JE-2026-0037', submittedAt: pkInstant('2026-11-20', 10 * 60 + 5) };
const NAMES = { 'ACV-0003': 'Bilal Ahmed', 'ACV-0004': 'Omar Farooq', 'ACV-0006': 'Fahad Khan', 'ACV-0008': 'Ali Raza', 'ACV-0010': 'Sana Malik' };
const facts = (over: Partial<DemoSystemFacts> = {}): DemoSystemFacts => ({ today: TODAY, pendingEntry: PENDING, names: NAMES, nowMs: pkInstant(TODAY, 12 * 60).getTime(), ...over });
const plan = buildDemoSystemPlan(facts());

/** Every day of 2027 and the days around two month ends. */
const DAYS = Array.from({ length: 400 }, (_, i) => addDays('2026-12-20', i));

describe('the demo notices', () => {
  it('12 notices, 3 for each of the Director, Finance, the CTO and a developer, 2 unread and 1 read each', () => {
    expect(plan.notices).toHaveLength(12);
    expect([...DEMO_NOTICE_RECIPIENTS]).toEqual(['ACV-0003', 'ACV-0010', 'ACV-0004', 'ACV-0006']);
    for (const who of DEMO_NOTICE_RECIPIENTS) {
      const mine = plan.notices.filter((n) => n.recipient === who);
      expect(mine, who).toHaveLength(3);
      expect(mine.filter((n) => n.readAt === null), who).toHaveLength(2);
    }
    expect(new Set(plan.notices.map((n) => n.type))).toEqual(new Set(['approval_waiting', 'leave_answered', 'payslip_available', 'scorecard_released', 'security_alert']));
  });

  it('each has the titles the header quotes', () => {
    expect(plan.notices.map((n) => [n.recipient, n.title])).toEqual([
      ['ACV-0003', 'Journal entry JE-2026-0037 needs your approval'],
      ['ACV-0003', 'Security alert: Sign-in from a new device'],
      ['ACV-0003', 'Your payslip for October 2026 is available'],
      ['ACV-0010', 'Leave approved'],
      ['ACV-0010', 'Your October 2026 scorecard is released'],
      ['ACV-0010', 'Your payslip for October 2026 is available'],
      ['ACV-0004', 'Security alert: Account locked'],
      ['ACV-0004', 'Scorecards are waiting for your review'],
      ['ACV-0004', 'Your payslip for October 2026 is available'],
      ['ACV-0006', 'Leave approved'],
      ['ACV-0006', 'Your October 2026 scorecard is released'],
      ['ACV-0006', 'Your payslip for October 2026 is available'],
    ]);
  });

  it('the words fit the rules: plain one-line text, a known type, an app link, a valid demo: key, and the screen accepts them', () => {
    for (const n of plan.notices) {
      expect(isNotificationType(n.type)).toBe(true);
      expect(plainLine(n.title), n.title).toBe(n.title);
      expect(plainLine(n.body), n.body).toBe(n.body);
      expect(n.title.length).toBeLessThanOrEqual(TITLE_MAX_CHARS);
      expect(n.body.length).toBeLessThanOrEqual(BODY_MAX_CHARS);
      expect(isAppLink(n.link), n.link).toBe(true);
      expect(isValidDedupeKey(n.dedupeKey), n.dedupeKey).toBe(true);
      expect(n.dedupeKey.startsWith(DEMO_NOTICE_KEY_PREFIX) && n.dedupeKey.endsWith(`:${n.recipient}`), n.dedupeKey).toBe(true);
      notificationViewSchema.parse({ id: '00000000-0000-4000-8000-000000000000', empId: n.recipient, type: n.type, title: n.title, body: n.body, link: n.link, at: n.createdAt.toISOString(), read: n.readAt !== null, essential: isEssentialNotificationType(n.type) });
    }
    expect(new Set(plan.notices.map((n) => n.dedupeKey)).size).toBe(12);
  });

  it('no amount, no salary, no score and no internal id in any word', () => {
    for (const n of plan.notices) {
      const text = `${n.title} ${n.body}`;
      expect(text).not.toMatch(/PKR|USD|\bRs\b|\$|\d{1,3}(,\d{3})+|\d+\.\d{2}\b|\b\d{5,}\b/i);
      expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
    }
  });

  it('only the journal entry notice has a record behind it; the other 11 say they are samples', () => {
    const real = plan.notices.filter((n) => !n.body.endsWith(DEMO_SAMPLE_NOTE));
    expect(real.map((n) => [n.recipient, n.type, n.body, n.link, n.readAt])).toEqual([['ACV-0003', 'approval_waiting', 'Prepared by Sana Malik.', '/approvals', null]]);
    expect(real[0].createdAt).toEqual(PENDING.submittedAt);
  });

  it('without a waiting entry the journal notice is left out and the rest stay the same', () => {
    const without = buildDemoSystemPlan(facts({ pendingEntry: null }));
    expect(without.notices).toHaveLength(11);
    expect(without.notices).toEqual(plan.notices.slice(1));
  });

  it('no notice is later than now, and a read one was read after it arrived', () => {
    for (const now of [pkInstant(TODAY, 0), pkInstant(TODAY, 12 * 60), pkInstant('2027-03-01', 0)]) {
      for (const n of buildDemoSystemPlan(facts({ nowMs: now.getTime() })).notices) {
        expect(n.createdAt.getTime()).toBeLessThanOrEqual(now.getTime());
        if (n.readAt) {
          expect(n.readAt.getTime()).toBeLessThanOrEqual(now.getTime());
          expect(n.readAt.getTime()).toBeGreaterThanOrEqual(n.createdAt.getTime());
        }
      }
    }
  });

  it('the keys do not move with the day, so a later run adds nothing', () => {
    const later = buildDemoSystemPlan(facts({ today: '2027-02-15', nowMs: pkInstant('2027-02-15', 720).getTime() }));
    expect(later.notices.map((n) => n.dedupeKey)).toEqual(plan.notices.map((n) => n.dedupeKey));
  });

  it('the same facts give the same plan', () => {
    expect(buildDemoSystemPlan(facts())).toEqual(plan);
  });
});

describe('the demo backup rows', () => {
  const factsOf = (today: string): BackupRunFact[] =>
    buildDemoSystemPlan(facts({ today })).backupRuns.map((r, i) => ({
      id: String(i), status: 'succeeded', isMonthly: r.isMonthly, startedAt: r.startedAt, finishedAt: r.finishedAt, prunedAt: null, dbRef: r.dbRef, dbSha256: r.dbSha256, keyId: DEMO_KEY_ID,
    }));

  it('on 24 Nov 2026: the 1st of November (monthly) and 17 to 23 November (daily)', () => {
    expect(demoBackupDays(TODAY)).toEqual([
      { day: '2026-11-01', isMonthly: true },
      ...['17', '18', '19', '20', '21', '22', '23'].map((d) => ({ day: `2026-11-${d}`, isMonthly: false })),
    ]);
    expect(copyCounts(factsOf(TODAY), pkInstant(TODAY, 720))).toMatchObject({ dailyCopies: 8, monthlyCopies: 1 });
  });

  it('in the first week of a month: the last 8 days, the 1st being the monthly one', () => {
    expect(demoBackupDays('2027-01-05')).toEqual([
      { day: '2026-12-28', isMonthly: false }, { day: '2026-12-29', isMonthly: false }, { day: '2026-12-30', isMonthly: false }, { day: '2026-12-31', isMonthly: false },
      { day: '2027-01-01', isMonthly: true }, { day: '2027-01-02', isMonthly: false }, { day: '2027-01-03', isMonthly: false }, { day: '2027-01-04', isMonthly: false },
    ]);
  });

  it('on every day of a year: 8 different past days, 7 daily and 1 monthly (a 1st), the restore test after its run and in the past', () => {
    for (const today of DAYS) {
      const p = buildDemoSystemPlan(facts({ today, nowMs: pkInstant(today, 720).getTime() }));
      const days = p.backupRuns.map((r) => r.day);
      expect(new Set(days).size, today).toBe(8);
      expect([...days].sort(), today).toEqual(days);
      expect(days.every((d) => d < today), today).toBe(true);
      expect(days.slice(-7), today).toEqual(Array.from({ length: 7 }, (_, i) => addDays(today, i - 7)));
      const monthly = p.backupRuns.filter((r) => r.isMonthly);
      expect(monthly, today).toHaveLength(1);
      expect(monthly[0].day.endsWith('-01'), today).toBe(true);
      expect(p.restoreTest.runDay, today).toBe(monthly[0].day);
      expect(p.restoreTest.testedAt.getTime(), today).toBeGreaterThan(monthly[0].finishedAt.getTime());
      expect(pkDate(p.restoreTest.testedAt) < today, today).toBe(true);
      expect(restoreTestDue([{ testedAt: p.restoreTest.testedAt, ok: true, kind: 'automatic' }], pkInstant(today, 720)), today).toBe(false);
      for (const r of p.backupRuns) {
        expect(r.startedAt).toEqual(pkInstant(r.day, 120));
        expect(r.finishedAt.getTime()).toBeGreaterThan(r.startedAt.getTime());
        expect(r.dedupeKey).toBe(`backup.nightly:${r.day}`);
      }
    }
  });

  it('the references are dummies that fit the table but are never names retention deletes, and no run carries an audit head', () => {
    for (const r of plan.backupRuns) {
      for (const ref of [r.dbRef, r.filesRef, r.manifestRef]) {
        expect(ref).toMatch(/^demo\/[A-Za-z0-9][A-Za-z0-9._-]*$/);
        expect(parseBackupObjectKey(ref)).toBeNull();
      }
      expect(r.dbSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(r.filesSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(Object.keys(r).filter((k) => /audit/i.test(k))).toEqual([]);
    }
  });

  it('the restore test is a note that says it is demo data, with no checks, and the screen accepts it', () => {
    expect(plan.restoreTest.note.startsWith('Demo data')).toBe(true);
    expect(plan.restoreTest.testedAt).toEqual(pkInstant('2026-11-02', 180));
    backupRestoreTestViewSchema.parse({ at: plan.restoreTest.testedAt.toISOString(), ok: true, by: 'system', durationMin: plan.restoreTest.durationMin, note: plan.restoreTest.note, kind: 'automatic', checks: null });
  });
});
