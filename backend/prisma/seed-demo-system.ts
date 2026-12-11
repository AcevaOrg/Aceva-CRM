import { createHash } from 'node:crypto';
import { isEssentialNotificationType, type NotificationType } from '@aceva/contracts';
import type { PrismaClient } from '../src/generated/prisma/client';
import { addDays, firstDayOfMonth, monthOf, pkDate, pkInstant } from '../src/common/pakistan-time';
import { DEMO_BACKUP_TARGET } from '../src/backup/rules/backup-anchors';
import { nightlyJobKey, nightlyRunAt } from '../src/backup/rules/backup-rules';
import { monthText } from '../src/notifications/rules/notification-text';
import { DEMO_APPROVER, DEMO_MAKER, DEMO_PURPOSE, demoMoment } from './seed-demo-finance';

/**
 * DEMO NOTICES AND BACKUP ROWS for hand-checking Module 12 (design: shared-design 3.5). Development and test databases only.
 *
 * HOW TO LOAD IT: the same command as the demo books, `npm run db:seed -w backend`, after `npm run db:migrate -w backend`. `db:seed`
 * loads the people, then the demo books (`seed-demo-finance.ts`), then this. The same two switches leave both out: NODE_ENV production,
 * or SEED_DEMO_FINANCE=0. The automated tests' database never gets it (the test reset calls `seedDatabase` only). It is safe to run
 * again, on the same day or later (nothing is added twice). The rows can only be removed with `npm run db:reset -w backend` (the database
 * never deletes a notice or a backup run). No email is sent (the notices have no delivery row, so none is ever queued), no event and no
 * audit row is written, no file is created.
 *
 * WHAT YOU SEE (with the screens switched to live data for Module 12, "m12" in docs/SETUP.md; the dates below are for a first load on
 * 24 Nov 2026 and are counted back from the day of the first load).
 *
 *   THE BELL: 12 notices, 3 for each of 4 people, 2 of them unread and 1 read. Nobody else gets one (the Owner ACV-0001 and Sales
 *   ACV-0009, for example, have an empty bell), and each person sees only their own.
 *     Director  ACV-0003  unread "Journal entry JE-2026-0037 needs your approval" (the number of the demo entry that really waits,
 *                         "Annual software licence renewal"; it opens Approvals)
 *                         unread "Security alert: Sign-in from a new device"
 *                         read   "Your payslip for October 2026 is available"
 *     Finance   ACV-0010  unread "Leave approved"
 *                         unread "Your October 2026 scorecard is released"
 *                         read   "Your payslip for October 2026 is available"
 *     CTO       ACV-0004  unread "Security alert: Account locked"
 *                         unread "Scorecards are waiting for your review"
 *                         read   "Your payslip for October 2026 is available"
 *     Developer ACV-0006  unread "Leave approved"
 *                         unread "Your October 2026 scorecard is released"
 *                         read   "Your payslip for October 2026 is available"
 *   Only the Director's journal entry notice has a real record behind it. The other 11 end with "Sample notice (demo data)": there is
 *   no such leave request, payslip, scorecard or security alert, so the screen a notice opens can be empty. No notice holds an amount.
 *   (If the waiting entry was already approved before the first load, its notice is left out and there are 11.)
 *
 *   BACKUPS (Settings, Backups: the Owner, the Director or the CTO; the Home backup card of the CTO and the Owner)
 *     8 successful nightly runs at 02:00 Pakistan time: 17 to 23 Nov (daily) and 1 Nov (the monthly copy), with made-up sizes. Loaded
 *     in the first week of a month, they are the last 8 days, the 1st being the monthly copy.
 *     1 restore test: the monthly automatic check, passed, 2 Nov at 03:00. Its note says it is demo data and it lists no checks.
 *     These are NOT real backups: no file exists, nothing can be restored from them, and they are never pruned, never picked by the
 *     monthly restore check and never compared by the audit log check (they carry no audit chain head).
 *     The screens say so. On a server without backups set up (the development default) Settings shows the warning "Backups are not set
 *     up on this server" and "No run is scheduled"; the Home card says "Not set up" and "Stored on this server, not off-site" (a made-up
 *     run is never shown as stored off-site). "Daily copies" shows 8 / 30 (every copy of the last 30 days, the monthly one included) and
 *     "Monthly copies" 1 / 12. The list shows the newest 7 runs (on 24 Nov the monthly one of 1 Nov is counted but not listed). From
 *     04:00 on the load day (26 hours after the newest demo run), "Last backup" says "too old: no backup in time", which is right: no
 *     real backup has run.
 *     The demo runs are left out when the database already has real backup runs, so made-up copies never mix with real ones.
 */

// ---------------------------------------------------------------------------------------------------------------------- constants

export const DEMO_CTO = 'ACV-0004';
export const DEMO_DEVELOPER = 'ACV-0006';
/** The person the CTO's sample security alert is about (not a recipient). */
export const DEMO_ALERT_ACCOUNT = 'ACV-0008';
/** The demo entry that waits for the Director (seed-demo-finance.ts). */
export const DEMO_PENDING_REF = 'demo-037';
/** The people who get demo notices. */
export const DEMO_NOTICE_RECIPIENTS: readonly string[] = [DEMO_APPROVER, DEMO_MAKER, DEMO_CTO, DEMO_DEVELOPER];
/** Every demo notice's dedupe key starts with this. */
export const DEMO_NOTICE_KEY_PREFIX = 'demo:';
/** The last words of a notice that has no record behind it. */
export const DEMO_SAMPLE_NOTE = 'Sample notice (demo data).';
export const DEMO_RESTORE_TEST_NOTE = 'Demo data: a made-up result of the monthly automatic check. No real copy exists and nothing was read.';
/** The key id of the demo runs: a label, never a key. */
export const DEMO_KEY_ID = 'demo';

const AT_03_00 = 3 * 60;
/** A read sample notice was opened two hours after it arrived. */
const READ_AFTER_MINUTES = 120;

// ---------------------------------------------------------------------------------------------------------------------- plan types

export interface DemoNotice {
  /** Emp-ID of the person who gets it. */
  recipient: string;
  /** `demo:...`; unique for each recipient, and the same whatever day the seed runs (so a second run adds nothing). */
  dedupeKey: string;
  type: NotificationType;
  title: string;
  body: string;
  link: string;
  createdAt: Date;
  /** Null while unread. */
  readAt: Date | null;
}

export interface DemoBackupRun {
  /** The Pakistan day of the nightly run. */
  day: string;
  isMonthly: boolean;
  startedAt: Date;
  finishedAt: Date;
  /** Dummy references: they are not names this program gives to real copies, and no object exists. */
  dbRef: string;
  filesRef: string;
  manifestRef: string;
  dbSha256: string;
  filesSha256: string;
  dbBytes: number;
  filesBytes: number;
  filesCount: number;
  dedupeKey: string;
}

export interface DemoRestoreTest {
  /** The day of the run it is about (the monthly one). */
  runDay: string;
  testedAt: Date;
  durationMin: number;
  note: string;
}

export interface DemoSystemFacts {
  /** The Pakistan day of the load, 'YYYY-MM-DD'. */
  today: string;
  /** The demo entry that waits for the Director, or null when it does not exist or was already decided. */
  pendingEntry: { number: string; submittedAt: Date } | null;
  /** Emp-ID to full name (an Emp-ID without a name is shown as it is). */
  names: Readonly<Record<string, string>>;
  /** No notice is stamped later than this. */
  nowMs: number;
}

export interface DemoSystemPlan {
  notices: DemoNotice[];
  /** Oldest first. */
  backupRuns: DemoBackupRun[];
  restoreTest: DemoRestoreTest;
}

// ---------------------------------------------------------------------------------------------------------------------- the plan (pure)

/**
 * The days of the demo backups, oldest first: 7 daily runs and 1 monthly one, all before `today`. The monthly one is the 1st of a month.
 * When one of the last 7 days is a 1st, the 8 runs are the last 8 days and that 1st is the monthly one; otherwise they are the last 7
 * days and the 1st of the month those days are in.
 */
export function demoBackupDays(today: string): Array<{ day: string; isMonthly: boolean }> {
  const lastDays = (n: number): string[] => Array.from({ length: n }, (_, i) => addDays(today, i - n));
  const week = lastDays(7);
  const firstInWeek = week.find((d) => d.endsWith('-01'));
  const days = firstInWeek ? lastDays(8) : [firstDayOfMonth(monthOf(week[0])), ...week];
  const monthly = firstInWeek ?? days[0];
  return days.map((day) => ({ day, isMonthly: day === monthly }));
}

const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex');

function demoRun(day: string, isMonthly: boolean, index: number): DemoBackupRun {
  const startedAt = nightlyRunAt(day);
  const dbRef = `demo/db-${day}`;
  const filesRef = `demo/files-${day}`;
  return {
    day,
    isMonthly,
    startedAt,
    finishedAt: new Date(startedAt.getTime() + (95 + index * 11) * 1000),
    dbRef,
    filesRef,
    manifestRef: `demo/manifest-${day}`,
    dbSha256: sha256Hex(dbRef),
    filesSha256: sha256Hex(filesRef),
    dbBytes: 18_400_000 + index * 125_000,
    filesBytes: 6_300_000 + index * 92_000,
    filesCount: 40 + index,
    dedupeKey: nightlyJobKey(day),
  };
}

/** The demo notices and backup rows for one load day: pure and the same for the same facts. */
export function buildDemoSystemPlan(facts: DemoSystemFacts): DemoSystemPlan {
  const { today, nowMs } = facts;
  const name = (empId: string): string => facts.names[empId] || empId;
  const lastMonth = monthText(monthOf(addDays(firstDayOfMonth(monthOf(today)), -1)));

  /** A sample notice that arrived `daysAgo` days before the load day at `minute` (minutes after midnight, Pakistan time). */
  const sample = (recipient: string, key: string, type: NotificationType, title: string, text: string, link: string, daysAgo: number, minute: number, read = false): DemoNotice => {
    const day = addDays(today, -daysAgo);
    return {
      recipient,
      dedupeKey: `${DEMO_NOTICE_KEY_PREFIX}${key}:${recipient}`,
      type,
      title,
      body: `${text} ${DEMO_SAMPLE_NOTE}`,
      link,
      createdAt: demoMoment(day, minute, nowMs),
      readAt: read ? demoMoment(day, minute + READ_AFTER_MINUTES, nowMs) : null,
    };
  };
  const payslip = (recipient: string): DemoNotice =>
    sample(recipient, 'payslip', 'payslip_available', `Your payslip for ${lastMonth} is available`, 'You can open it from Payslips.', '/payroll/payslips', 5, 11 * 60, true);
  const scorecard = (recipient: string, daysAgo: number): DemoNotice =>
    sample(recipient, 'scorecard', 'scorecard_released', `Your ${lastMonth} scorecard is released`, 'Open it to acknowledge and add a comment.', '/performance', daysAgo, 10 * 60 + 30);
  const leave = (recipient: string, approver: string, daysAgo: number): DemoNotice =>
    sample(recipient, 'leave', 'leave_answered', 'Leave approved', `Approved by ${name(approver)}.`, '/leave', daysAgo, 16 * 60 + 10);

  const notices: DemoNotice[] = [];

  // The one notice with a record behind it: the same words as the real notice of a submitted journal entry.
  if (facts.pendingEntry) {
    notices.push({
      recipient: DEMO_APPROVER,
      dedupeKey: `${DEMO_NOTICE_KEY_PREFIX}approval-waiting-${DEMO_PENDING_REF}:${DEMO_APPROVER}`,
      type: 'approval_waiting',
      title: `Journal entry ${facts.pendingEntry.number} needs your approval`,
      body: `Prepared by ${name(DEMO_MAKER)}.`,
      link: '/approvals',
      createdAt: new Date(Math.min(facts.pendingEntry.submittedAt.getTime(), nowMs)),
      readAt: null,
    });
  }
  notices.push(
    sample(DEMO_APPROVER, 'security-new-device', 'security_alert', 'Security alert: Sign-in from a new device', `Account ${name(DEMO_DEVELOPER)}. Severity: medium.`, '/activity?tab=alerts', 1, 9 * 60 + 12),
    payslip(DEMO_APPROVER),

    leave(DEMO_MAKER, DEMO_APPROVER, 2),
    scorecard(DEMO_MAKER, 3),
    payslip(DEMO_MAKER),

    sample(DEMO_CTO, 'security-locked', 'security_alert', 'Security alert: Account locked', `Account ${name(DEMO_ALERT_ACCOUNT)}. Severity: high.`, '/activity?tab=alerts', 1, 18 * 60 + 40),
    sample(DEMO_CTO, 'scorecard-drafts', 'approval_waiting', 'Scorecards are waiting for your review', `Draft scorecards for ${lastMonth} are ready to release.`, '/approvals', 4, 9 * 60),
    payslip(DEMO_CTO),

    leave(DEMO_DEVELOPER, DEMO_CTO, 1),
    scorecard(DEMO_DEVELOPER, 3),
    payslip(DEMO_DEVELOPER),
  );

  const backupRuns = demoBackupDays(today).map((d, i) => demoRun(d.day, d.isMonthly, i));
  const monthly = backupRuns.find((r) => r.isMonthly)!;
  // The monthly check of the 2nd, or yesterday when the 2nd is not over yet. Both are after the 02:00 run it checks.
  const nextDay = addDays(monthly.day, 1);
  const testDay = nextDay < today ? nextDay : addDays(today, -1);
  return { notices, backupRuns, restoreTest: { runDay: monthly.day, testedAt: pkInstant(testDay, AT_03_00), durationMin: 1, note: DEMO_RESTORE_TEST_NOTE } };
}

// ---------------------------------------------------------------------------------------------------------------------- writing it

/** A message for the person running the seed (printed without a stack). */
export class DemoSystemSeedError extends Error {}

export interface DemoSystemSeedResult {
  /** New bell notices (a notice that is already there is left alone). */
  notificationsAdded: number;
  /** Planned notices that were already there. */
  notificationsThere: number;
  /** 'added', or why no backup row was added. */
  backups: 'added' | 'already_there' | 'real_runs_present';
  backupRunsAdded: number;
  restoreTestsAdded: number;
}

/**
 * Writes the demo notices and backup rows (see the header) in one transaction. Idempotent: notices are matched by (person, dedupe key),
 * and the backup rows are added only when the database has no backup run at all. Run it after `seedDemoFinance` (the Director's journal
 * entry notice needs the waiting demo entry; without it that one notice is left out). `today` is the Pakistan day by default.
 */
export async function seedDemoSystem(prisma: PrismaClient, today: string = pkDate(new Date())): Promise<DemoSystemSeedResult> {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed demo system data in production.');

  const people = await prisma.employee.findMany({
    where: { empId: { in: [...DEMO_NOTICE_RECIPIENTS, DEMO_ALERT_ACCOUNT] } },
    select: { id: true, empId: true, fullName: true },
  });
  const byEmpId = new Map(people.map((p) => [p.empId, p]));
  const missing = DEMO_NOTICE_RECIPIENTS.filter((empId) => !byEmpId.has(empId));
  if (missing.length) {
    throw new DemoSystemSeedError(`The demo notices and backup rows were not loaded (nothing was written): ${missing.join(', ')} missing. The demo people are added by "npm run db:seed -w backend".`);
  }

  const pending = await prisma.journalEntry.findFirst({
    where: { purpose: DEMO_PURPOSE, sourceRef: DEMO_PENDING_REF, status: 'pending_approval' },
    select: { number: true, submittedAt: true },
  });
  const plan = buildDemoSystemPlan({
    today,
    pendingEntry: pending?.submittedAt ? { number: pending.number, submittedAt: pending.submittedAt } : null,
    names: Object.fromEntries(people.map((p) => [p.empId, p.fullName])),
    nowMs: Date.now(),
  });

  return prisma.$transaction(
    async (tx) => {
      // Straight into the table and WITHOUT an email delivery row: a made-up notice is never mailed, whatever the workers do later.
      const { count } = await tx.notification.createMany({
        data: plan.notices.map((n) => ({
          recipientId: byEmpId.get(n.recipient)!.id,
          type: n.type,
          essential: isEssentialNotificationType(n.type),
          title: n.title,
          body: n.body,
          link: n.link,
          dedupeKey: n.dedupeKey,
          createdAt: n.createdAt,
          readAt: n.readAt,
        })),
        skipDuplicates: true,
      });
      const result: DemoSystemSeedResult = { notificationsAdded: count, notificationsThere: plan.notices.length - count, backups: 'added', backupRunsAdded: 0, restoreTestsAdded: 0 };

      if ((await tx.backupRun.count({ where: { target: DEMO_BACKUP_TARGET } })) > 0) return { ...result, backups: 'already_there' as const };
      if ((await tx.backupRun.count()) > 0) return { ...result, backups: 'real_runs_present' as const };

      let monthlyId = '';
      for (const run of plan.backupRuns) {
        const row = await tx.backupRun.create({
          data: {
            trigger: 'scheduled',
            isMonthly: run.isMonthly,
            status: 'succeeded',
            target: DEMO_BACKUP_TARGET,
            startedAt: run.startedAt,
            finishedAt: run.finishedAt,
            dbRef: run.dbRef,
            filesRef: run.filesRef,
            manifestRef: run.manifestRef,
            dbBytes: BigInt(run.dbBytes),
            filesBytes: BigInt(run.filesBytes),
            dbSha256: run.dbSha256,
            filesSha256: run.filesSha256,
            filesCount: run.filesCount,
            keyId: DEMO_KEY_ID,
            // No audit chain head: a made-up copy is never an anchor of the audit log check.
            auditHeadSeq: null,
            auditHeadHash: null,
            dedupeKey: run.dedupeKey,
          },
          select: { id: true },
        });
        if (run.day === plan.restoreTest.runDay) monthlyId = row.id;
        result.backupRunsAdded += 1;
      }
      await tx.backupRestoreTest.create({
        data: { runId: monthlyId, kind: 'automatic', testedAt: plan.restoreTest.testedAt, testedBy: null, ok: true, durationMin: plan.restoreTest.durationMin, note: plan.restoreTest.note },
      });
      result.restoreTestsAdded = 1;
      return result;
    },
    { maxWait: 30_000, timeout: 30_000 },
  );
}
