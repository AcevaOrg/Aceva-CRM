import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { notificationTypeSchema } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { HierarchyCache } from '../access/hierarchy.service';
import { PermissionService } from '../access/permission.service';
import { ApprovalsInbox } from '../approvals/approvals-inbox.service';
import { WorkCalendarService } from '../attendance/work-calendar.service';
import { Clock } from '../common/clock';
import { addDays, dbDate, pkDate } from '../common/pakistan-time';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { JobRunner } from '../jobs/job-runner.service';
import { PrismaService } from '../prisma/prisma.service';
import { AUDIT_ANCHOR_PROVIDER, type AuditAnchorProvider } from './audit-anchor';
import { summaryJobsToEnsure } from './daily-summary.schedule';
import { HOLDS_MANAGER_PERMISSION, NotificationPrefsService } from './notification-prefs.service';
import { NotificationService } from './notification.service';
import { buildDigest, digestWindow, groupHeldByPerson, summaryBody, summaryDue, type ApprovalKind, type DigestAudit, type DigestBackup, type DigestContent, type HeldNotice, type TypeCounts } from './rules/daily-digest';
import { summaryKey } from './rules/notification-dedupe';
import { HELD_FOR_SUMMARY_NOTE } from './rules/notification-rules';

/** The job type on the one JobRunner. The name never changes once deployed. */
export const DAILY_SUMMARY_JOB = 'notifications.daily_summary';

/** On start-up and every hour the server makes sure today's and the next weekday's summary job exist. */
const ENSURE_EVERY_MS = 3_600_000;

const APPROVAL_KINDS: ReadonlySet<string> = new Set<ApprovalKind>(['task_review', 'extension', 'leave', 'attendance_correction', 'journal_entry', 'month_close', 'payroll', 'scorecard', 'dispute', 'won_deal', 'commission']);
/** Statuses in which a task waits on the person doing it (its deadline is running): the "overdue" ones are past their deadline. */
const OVERDUE_STATUSES = ['assigned', 'in_progress', 'rework'] as const;

/** What is the same for every reader of one run. */
interface SharedFacts {
  audit: DigestAudit | null;
  backup: DigestBackup;
  /** Security alerts nobody has checked yet. */
  openAlerts: number;
}

export interface SummaryRun {
  day: string;
  /** People who were due a summary (it is on for them). */
  due: number;
  /** Summaries made now (each is queued as one email by the notification core). */
  sent: number;
  /** Nothing was made: nothing to say, or already made for the day. */
  skipped: number;
}

/**
 * The daily summary (Module 12, design 6.5): one summary per manager who has it on, weekday mornings at 08:30 Pakistan time. It is a
 * notice of type `daily_summary` made through the Module 14 core: it shows in the bell and its plain-text email is queued and sent by
 * the core's delivery worker (with its retries, and waiting while the company switch for notification emails is off).
 *
 * Who: the summary readers (`NotificationPrefsService`): the Owner, the Director and the CTO (managers) who have the summary on, which
 * is the default. People who left or have no official address get nothing.
 *
 * What (counts only: no names, no amounts, no titles; `rules/daily-digest.ts` builds the text):
 *  - what waits for their decision, by kind (the approvals inbox);
 *  - their team: overdue tasks and the people who had not checked in for yesterday's attendance work day by 08:30 (when they have a
 *    team). At 08:30 that work day is still open until noon (docs/PLAN-ATTENDANCE-SESSIONS.md D1), so this is "not checked in
 *    by 08:30", not a final absence;
 *  - the notices held back for the summary since the last one: their email delivery row says `daily_summary` (approvals and security
 *    alerts are NEVER held back: they were mailed at once, and neither are the notices of billing, chat, meetings, announcements,
 *    sales and integrations);
 *  - holders of `activity.security`: open security alerts; holders of `audit.view` or `activity.security`: the audit log's last check;
 *    holders of `backup.view`: the last backup and restore test;
 *  - the Owner also gets the audit anchor line (newest chained row number and hash), a copy of the chain head kept outside the database.
 *
 * Once per person and day: the notice's dedupe key is `summary:<Emp-ID>:<day>`, so a re-run, a retry after a failure or two servers at
 * once never make a second one. A person with nothing to say gets no notice. The job is armed only when background work is on
 * (`OUTBOX_DISPATCH_INTERVAL_MS > 0`, as in the scorecard job); tests call `run(day)`.
 */
@Injectable()
export class DailySummaryService implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('DailySummary');
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: JobRunner,
    private readonly clock: Clock,
    private readonly notifications: NotificationService,
    private readonly prefs: NotificationPrefsService,
    private readonly permissions: PermissionService,
    private readonly hierarchy: HierarchyCache,
    private readonly inbox: ApprovalsInbox,
    private readonly calendar: WorkCalendarService,
    @Inject(ENV) private readonly env: Env,
    @Optional() @Inject(AUDIT_ANCHOR_PROVIDER) private readonly anchors?: AuditAnchorProvider,
  ) {}

  /** Registers the job type on the one JobRunner. Never throws. */
  onModuleInit(): void {
    this.jobs.register(DAILY_SUMMARY_JOB, async (payload) => {
      await this.run(String(payload.day));
    });
  }

  /** Arms the jobs when the server starts and every hour after, unless background work is off (OUTBOX_DISPATCH_INTERVAL_MS <= 0). */
  onApplicationBootstrap(): void {
    if (this.env.OUTBOX_DISPATCH_INTERVAL_MS <= 0) return;
    const ensure = () => this.ensureScheduled().catch((error) => this.logger.error(`Could not schedule the daily summary: ${(error as Error).message}`));
    void ensure();
    this.timer = setInterval(() => void ensure(), ENSURE_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Creates the jobs that should exist now and do not (never re-arms one that ran). Returns how many it created. */
  async ensureScheduled(): Promise<number> {
    let created = 0;
    for (const plan of summaryJobsToEnsure(this.clock.now())) {
      if (await this.jobs.scheduleOnce(DAILY_SUMMARY_JOB, plan.key, plan.runAt, { day: plan.day }, null)) created++;
    }
    return created;
  }

  /**
   * Makes the summary of one Pakistan day for everybody who has it on. Nothing on a Saturday or a Sunday. Idempotent (see above).
   * Tries every person; throws at the end when one could not be made, so the job runner retries and makes only the ones still missing.
   */
  async run(day: string): Promise<SummaryRun> {
    const result: SummaryRun = { day, due: 0, sent: 0, skipped: 0 };
    if (!summaryDue(day)) return result;

    const readers = await this.readers();
    result.due = readers.length;
    if (readers.length === 0) return result;
    const held = await this.heldFor(readers, day);
    const shared = await this.sharedFacts();
    const failures: string[] = [];
    for (const actor of readers) {
      try {
        const digest = await this.contentFor(actor, day, held.get(actor.empId) ?? {}, shared);
        if (digest && (await this.make(actor, day, digest))) result.sent++;
        else result.skipped++;
      } catch (error) {
        failures.push(`${actor.empId}: ${(error as Error).message}`);
      }
    }
    if (failures.length > 0) throw new Error(`Daily summary for ${day} not complete (${failures.join('; ')})`);
    return result;
  }

  /** One summary notice for one person. False when the person has one for that day already (or has just left). */
  private make(actor: Actor, day: string, digest: DigestContent): Promise<boolean> {
    return this.prisma.$transaction((tx) =>
      this.notifications.create(tx, {
        recipientId: actor.id,
        type: 'daily_summary',
        title: digest.title,
        body: summaryBody(digest),
        link: '/',
        dedupeKey: summaryKey(actor.empId, day),
      }),
    );
  }

  // ------------------------------------------------------------------------------------------------ who

  /** The people who are due a summary: managers with the summary on, who are with the company and have an official address. */
  private async readers(): Promise<Actor[]> {
    const rows = await this.prisma.employee.findMany({
      where: { status: { not: 'left' }, officialEmail: { not: null }, ...HOLDS_MANAGER_PERMISSION },
      select: { id: true, empId: true, fullName: true, level: { select: { number: true } }, role: { select: { key: true } } },
      orderBy: { empId: 'asc' },
    });
    const reading = await this.prefs.summaryReaderIds(rows.map((r) => r.id));
    return rows.filter((r) => reading.has(r.id)).map((r) => ({ id: r.id, empId: r.empId, fullName: r.fullName, levelNumber: r.level.number, roleKey: r.role.key }));
  }

  // ------------------------------------------------------------------------------------------------ what

  /** The notices held back for these readers' summaries since the last one (their email delivery rows say so), counted by type. */
  private async heldFor(readers: readonly Actor[], day: string): Promise<Map<string, TypeCounts>> {
    const empOf = new Map(readers.map((r) => [r.id, r.empId]));
    const { from, to } = digestWindow(day);
    const rows = await this.prisma.notificationDelivery.findMany({
      where: { channel: 'email', status: 'skipped', note: HELD_FOR_SUMMARY_NOTE, notification: { recipientId: { in: [...empOf.keys()] }, createdAt: { gte: from, lt: to } } },
      select: { notification: { select: { recipientId: true, type: true, createdAt: true } } },
    });
    const held = rows.flatMap(({ notification: n }): HeldNotice[] => {
      const type = notificationTypeSchema.safeParse(n.type);
      return type.success ? [{ empId: empOf.get(n.recipientId)!, type: type.data, createdAt: n.createdAt }] : [];
    });
    return groupHeldByPerson(held, day);
  }

  /** The facts that are the same for every reader (the audit log's last check, the backups), read once per run. */
  private async sharedFacts(): Promise<SharedFacts> {
    const [check, anchor, lastRun, lastTest, openAlerts] = await Promise.all([
      this.prisma.auditIntegrityCheck.findFirst({ orderBy: { checkedAt: 'desc' } }),
      this.anchors ? this.anchors.head().catch(() => null) : Promise.resolve(null),
      this.prisma.backupRun.findFirst({ where: { status: { in: ['succeeded', 'failed'] } }, orderBy: { startedAt: 'desc' } }),
      this.prisma.backupRestoreTest.findFirst({ orderBy: { testedAt: 'desc' } }),
      this.prisma.securityAlert.count({ where: { check: null } }),
    ]);
    const audit: DigestAudit | null =
      !check && !anchor
        ? null
        : {
            ok: check?.ok ?? true,
            checkedAt: check?.checkedAt ?? null,
            rows: anchor?.rows ?? check?.rowsChecked ?? 0,
            headSeq: anchor ? anchor.headSeq : (check?.headSeq ?? null),
            headHash: anchor ? anchor.headHash : (check?.headHash ?? null),
          };
    const backup: DigestBackup = {
      lastBackupAt: lastRun ? (lastRun.finishedAt ?? lastRun.startedAt) : null,
      lastBackupOk: lastRun?.status === 'succeeded',
      lastRestoreTestOk: lastTest ? lastTest.ok : null,
    };
    return { audit, backup, openAlerts };
  }

  /** One person's summary, or null when there is nothing to say. */
  private async contentFor(actor: Actor, day: string, held: TypeCounts, shared: SharedFacts): Promise<DigestContent | null> {
    const access = await this.permissions.getEffectiveAccess(actor.id);
    const has = (permission: string) => access.permissions.has(permission);

    const approvals: Partial<Record<ApprovalKind, number>> = {};
    for (const item of (await this.inbox.list(actor)).items) {
      if (APPROVAL_KINDS.has(item.type)) approvals[item.type as ApprovalKind] = (approvals[item.type as ApprovalKind] ?? 0) + 1;
    }

    const team = await this.teamOf(actor.id);
    const yesterday = addDays(day, -1);
    const digest = buildDigest({
      day,
      recipientName: actor.fullName,
      isOwner: actor.roleKey === 'owner',
      approvals,
      teamOverdueTasks: team.length > 0 ? await this.overdueTasks(team) : null,
      absencesYesterday: team.length > 0 ? await this.absences(team, yesterday) : null,
      suppressed: held,
      openSecurityAlerts: has('activity.security') ? shared.openAlerts : null,
      audit: has('audit.view') || has('activity.security') ? shared.audit : null,
      backup: has('backup.view') ? shared.backup : null,
    });
    return digest.hasContent ? digest : null;
  }

  /** The people below this reader who are still with the company (internal ids). */
  private async teamOf(readerId: string): Promise<string[]> {
    const downline = await this.hierarchy.getDownlineIds(readerId);
    if (downline.length === 0) return [];
    return (await this.prisma.employee.findMany({ where: { id: { in: downline }, status: { not: 'left' } }, select: { id: true } })).map((r) => r.id);
  }

  private overdueTasks(team: readonly string[]): Promise<number> {
    return this.prisma.task.count({ where: { assigneeId: { in: [...team] }, personal: false, status: { in: [...OVERDUE_STATUSES] }, deadline: { lt: this.clock.now() } } });
  }

  /**
   * How many of the team had not checked in for attendance work day `day` (no session, no approved leave) on a working day, by
   * the time the summary is made. The work day runs noon to noon, so at 08:30 the next morning it is not over yet: a person who
   * checks in at 9 AM still counts for that day later. A day off counts for nobody.
   */
  private async absences(team: readonly string[], day: string): Promise<number> {
    if (day >= pkDate(this.clock.now()) || !(await this.calendar.isWorkingDay(day))) return 0;
    const staff = await this.prisma.employee.findMany({
      where: { id: { in: [...team] }, joiningDate: { lte: dbDate(day) }, OR: [{ lastWorkingDay: null }, { lastWorkingDay: { gte: dbDate(day) } }] },
      select: { id: true },
    });
    if (staff.length === 0) return 0;
    const ids = staff.map((s) => s.id);
    const [present, onLeave] = await Promise.all([
      this.prisma.attendanceRecord.findMany({ where: { employeeId: { in: ids }, workDate: dbDate(day), OR: [{ firstInAt: { not: null } }, { checkInAt: { not: null } }, { correctedCheckInAt: { not: null } }] }, select: { employeeId: true } }),
      this.prisma.leaveRequest.findMany({ where: { employeeId: { in: ids }, status: 'approved', fromDate: { lte: dbDate(day) }, toDate: { gte: dbDate(day) } }, select: { employeeId: true } }),
    ]);
    const away = new Set([...present.map((r) => r.employeeId), ...onLeave.map((r) => r.employeeId)]);
    return ids.filter((id) => !away.has(id)).length;
  }
}
