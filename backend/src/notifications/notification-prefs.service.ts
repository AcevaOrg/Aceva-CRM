import { Injectable } from '@nestjs/common';
import { isEmployeeEmailType, isEssentialNotificationType, type NotificationType } from '@aceva/contracts';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

type Db = PrismaService | Prisma.TransactionClient;

/**
 * The two permissions that make a person a "manager": the Owner, the Director and the CTO. Only a manager can have notices wait for
 * the daily summary, and only managers get it (the screens show the switch to managers only).
 */
const MANAGER_PERMISSIONS = ['activity.view_team', 'approval.approve'] as const;

/** Holds one of them through the role or an active duty (the same sources as `PermissionService.getEffectiveAccess`). */
export const HOLDS_MANAGER_PERMISSION: Prisma.EmployeeWhereInput = {
  OR: [
    { role: { rolePermissions: { some: { permission: { key: { in: [...MANAGER_PERMISSIONS] } } } } } },
    { duties: { some: { endedAt: null, duty: { dutyPermissions: { some: { permission: { key: { in: [...MANAGER_PERMISSIONS] } } } } } } } },
  ],
};

/**
 * What a person's email choices (`notification_preferences`, Module 14) mean for the daily summary and for the mailers older than the
 * notification core (tasks.mail, performance.mail). The routes that read and save the choices are Module 14's (`NotificationService`).
 *
 *  - A SUMMARY READER is a manager (`HOLDS_MANAGER_PERMISSION`) whose daily summary is on. Without a saved row it is on (Module 14
 *    answers `dailySummary: true` for everybody without one), and for anybody who is not a manager the switch changes nothing: they
 *    get their single mails.
 *  - `sendsNow` is what an older mailer asks before it sends: an approval or a security alert always goes now; anything else goes now
 *    unless the person switched that type off or reads the daily summary. The same choices the notification core follows.
 */
@Injectable()
export class NotificationPrefsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Which of these people (internal ids) are summary readers. Pass the transaction when one is open. */
  async summaryReaderIds(ids: readonly string[], db: Db = this.prisma): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await db.employee.findMany({
      where: { id: { in: [...ids] }, ...HOLDS_MANAGER_PERMISSION },
      select: { id: true, notificationPreference: { select: { dailySummary: true } } },
    });
    return new Set(rows.filter((r) => r.notificationPreference?.dailySummary ?? true).map((r) => r.id));
  }

  /**
   * True when this person reads a notice of this kind in the app only: an employee is emailed just the EMPLOYEE_EMAIL_TYPES,
   * a manager every kind. The database is asked only for the other kinds.
   */
  async staysInApp(employeeId: string, type: NotificationType, db: Db = this.prisma): Promise<boolean> {
    if (isEmployeeEmailType(type)) return false;
    return (await db.employee.count({ where: { id: employeeId, ...HOLDS_MANAGER_PERMISSION } })) === 0;
  }

  /**
   * The hook of the older mailers: may a single mail of this kind go to this person NOW? Never for a kind the person reads in the
   * app only; else always for an essential type. Unknown people are not asked about (the caller already looked them up): answer yes.
   */
  async sendsNow(empId: string, type: NotificationType): Promise<boolean> {
    const person = await this.prisma.employee.findUnique({ where: { empId }, select: { id: true, notificationPreference: { select: { emailOff: true } } } });
    if (!person) return true;
    if (await this.staysInApp(person.id, type)) return false;
    if (isEssentialNotificationType(type)) return true;
    if (person.notificationPreference?.emailOff.includes(type)) return false;
    return !(await this.summaryReaderIds([person.id])).has(person.id);
  }
}
