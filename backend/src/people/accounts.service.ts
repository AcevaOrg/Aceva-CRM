import { Injectable } from '@nestjs/common';
import type { LoginAccountView } from '@aceva/contracts';
import { PrismaService } from '../prisma/prisma.service';
import { accountStatus, twoFactorState } from './account-status';

/**
 * The Accounts screen: every employee's login account and where it stands, for the Director (who creates the accounts,
 * through the joining workflow) and the CEO / Founder / Owner (who sees them and changes nothing). Reading only: no
 * password, hash or temporary password ever leaves the database through this service.
 */
@Injectable()
export class AccountsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Everyone, including people who left (their login is closed), oldest account first. */
  async list(): Promise<LoginAccountView[]> {
    const [people, lastSignIns] = await Promise.all([
      this.prisma.employee.findMany({
        orderBy: { empId: 'asc' },
        select: {
          id: true,
          empId: true,
          fullName: true,
          designation: true,
          officialEmail: true,
          status: true,
          createdAt: true,
          createdBy: true,
          department: { select: { code: true } },
          level: { select: { number: true } },
          role: { select: { key: true } },
          credential: { select: { mustChangePassword: true, lockedAt: true, loginDisabledAt: true, mustEnrollTwoFactor: true } },
          totpSecret: { select: { confirmedAt: true } },
        },
      }),
      this.prisma.session.groupBy({ by: ['employeeId'], _max: { createdAt: true } }),
    ]);
    const empIdOf = new Map(people.map((p) => [p.id, p.empId]));
    const lastSignIn = new Map(lastSignIns.map((s) => [s.employeeId, s._max.createdAt]));
    return people.map((p) => {
      const signedIn = lastSignIn.get(p.id) ?? null;
      return {
        empId: p.empId,
        name: p.fullName,
        designation: p.designation,
        departmentId: p.department.code,
        level: p.level.number,
        roleKey: p.role.key,
        officialEmail: p.officialEmail,
        employment: p.status,
        status: accountStatus(p.credential, signedIn !== null),
        mustChangePassword: p.credential?.mustChangePassword ?? false,
        twoFactor: twoFactorState(p.totpSecret?.confirmedAt, p.credential?.mustEnrollTwoFactor),
        lastSignInAt: signedIn?.toISOString() ?? null,
        lockedAt: p.credential?.lockedAt?.toISOString() ?? null,
        createdAt: p.createdAt.toISOString(),
        createdBy: p.createdBy ? (empIdOf.get(p.createdBy) ?? null) : null,
      };
    });
  }
}
