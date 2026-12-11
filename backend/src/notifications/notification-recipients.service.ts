import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TaskWorkflowService } from '../tasks/task-workflow.service';
import type { RecipientRule } from './rules/notification-mappers';

type Db = PrismaService | Prisma.TransactionClient;

/** A person a notice can go to: still with the company. */
export interface Recipient {
  /** Internal id (never shown to anybody). */
  id: string;
  empId: string;
  fullName: string;
}

const SELECT = { id: true, empId: true, fullName: true } as const;

/**
 * Turns the recipient RULES of the pure mappers into people (design 6.2 and 7). The rules say "the assignee", "the Director", "holders
 * of finance.entry_approve at level 2", never a hard-coded Emp-ID; this service looks them up in the real tables (through the given
 * transaction where it can; the two task rules ask the task workflow, which reads on its own).
 *
 * Always: a person who has LEFT is dropped (status `left`; someone serving notice still gets notices), a person named in
 * `excludeEmpIds` (the one who did it, the maker, the person an alert is about) is dropped, and nobody appears twice. A person
 * without an official address still gets the notice (the delivery then records that there was nowhere to send it).
 */
@Injectable()
export class NotificationRecipients {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workflow: TaskWorkflowService,
  ) {}

  async resolve(rules: readonly RecipientRule[], excludeEmpIds: readonly string[], db: Db = this.prisma): Promise<Recipient[]> {
    const excluded = new Set(excludeEmpIds);
    const found = new Map<string, Recipient>();
    for (const rule of rules) {
      for (const person of await this.one(rule, db)) {
        if (excluded.has(person.empId) || found.has(person.empId)) continue;
        found.set(person.empId, person);
      }
    }
    return [...found.values()];
  }

  private async one(rule: RecipientRule, db: Db): Promise<Recipient[]> {
    switch (rule.kind) {
      case 'person':
        return this.byEmpIds([rule.empId], db);
      case 'task_reviewer': {
        const reviewer = await this.workflow.reviewerOf(rule.taskId);
        return reviewer ? this.byEmpIds([reviewer], db) : [];
      }
      case 'task_assigner': {
        const task = await db.task.findUnique({
          where: { id: rule.taskId },
          select: { personal: true, assigneeId: true, assignedById: true, assignee: { select: { empId: true } } },
        });
        // The person who acts as the assigner now (stand-in aware); the person who assigned it when the task cannot be read.
        const acting = task ? await this.workflow.actingAssignerOf(task) : null;
        return this.byEmpIds([acting ?? rule.fallbackEmpId], db);
      }
      case 'entry_approvers':
        // Holders of finance.entry_approve whose level IS the required level (the D26 rule of the journal: exactly that level).
        return this.holdersOf('finance.entry_approve', rule.level, db);
      case 'month_close_approvers':
        return this.holdersOf('finance.close_approve', null, db);
      case 'role':
        return this.byRole(rule.role, db);
    }
  }

  private byEmpIds(empIds: readonly string[], db: Db): Promise<Recipient[]> {
    if (empIds.length === 0) return Promise.resolve([]);
    return db.employee.findMany({ where: { empId: { in: [...empIds] }, status: { not: 'left' } }, select: SELECT });
  }

  private byRole(role: 'owner' | 'director' | 'cto', db: Db): Promise<Recipient[]> {
    return db.employee.findMany({ where: { role: { key: role }, status: { not: 'left' } }, select: SELECT, orderBy: { empId: 'asc' } });
  }

  /** Everybody not gone who holds the permission through their role or an active duty, optionally only at one level. */
  private holdersOf(permission: string, level: 1 | 2 | null, db: Db): Promise<Recipient[]> {
    return db.employee.findMany({
      where: {
        status: { not: 'left' },
        ...(level === null ? {} : { level: { number: level } }),
        OR: [
          { role: { rolePermissions: { some: { permission: { key: permission } } } } },
          { duties: { some: { endedAt: null, duty: { dutyPermissions: { some: { permission: { key: permission } } } } } } },
        ],
      },
      select: SELECT,
      orderBy: { empId: 'asc' },
    });
  }
}
