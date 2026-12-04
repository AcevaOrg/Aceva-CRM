import { Inject, Injectable } from '@nestjs/common';
import { ENV } from '../config/config.module';
import { loadAccessFacts } from './access-facts';
import { twoFactorOn, type Env } from '../config/env';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

type Db = PrismaService | Prisma.TransactionClient;

export interface EffectiveAccess {
  permissions: Set<string>;
  duties: string[];
  twoFactorRequired: boolean;
}

/**
 * What a person may do = the permissions of their ROLE plus the permissions of any ACTIVE DUTY
 * (for example Finance duty). Roles and duties are stored separately.
 * Always read from the database, so a change to a role or duty takes effect on the next request.
 */
@Injectable()
export class PermissionService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async getEffectiveAccess(employeeId: string, db: Db = this.prisma): Promise<EffectiveAccess> {
    // One statement, not one step per related record (access-facts.ts).
    const employee = await loadAccessFacts(db, employeeId);
    if (!employee) {
      // The same error as before for a person who does not exist.
      await db.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { id: true } });
      throw new Error('Employee not found');
    }

    const permissions = new Set<string>(employee.rolePermissions);
    const duties: string[] = [];
    let dutyNeeds2fa = false;
    for (const duty of employee.duties) {
      duties.push(duty.key);
      dutyNeeds2fa ||= duty.requiresTwoFactor;
      duty.permissions.forEach((key) => permissions.add(key));
    }

    return {
      permissions,
      duties: duties.sort(),
      // Plan section 6: 2FA is mandatory for levels 1 to 3 and for anyone with Finance duty (unless TWO_FACTOR=off).
      twoFactorRequired: twoFactorOn(this.env) && (employee.levelNumber <= 3 || dutyNeeds2fa),
    };
  }

  async can(employeeId: string, permission: string, db: Db = this.prisma): Promise<boolean> {
    return (await this.getEffectiveAccess(employeeId, db)).permissions.has(permission);
  }

  /** People who are currently allowed to approve (used to validate stand-ins). */
  async canApprove(employeeId: string, db: Db = this.prisma): Promise<boolean> {
    return this.can(employeeId, 'approval.approve', db);
  }
}
