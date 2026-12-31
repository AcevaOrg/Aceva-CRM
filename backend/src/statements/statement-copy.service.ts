import { Injectable } from '@nestjs/common';
import {
  financialStatementCopyContentSchema,
  type FinancialStatementCopyCreateRequest,
  type FinancialStatementCopySummaryView,
  type FinancialStatementCopyUpdateRequest,
  type FinancialStatementCopyView,
  type FinancialStatementType,
} from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { AuditService } from '../access/audit.service';
import type { RequestInfo } from '../access/decorators';
import { PermissionService } from '../access/permission.service';
import { dayOf, dbDate } from '../common/pakistan-time';
import { badRequest, conflict, forbidden, notFound } from '../finance/finance-errors';
import type { Prisma, StatementCopy } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { rangeProblem } from './rules/statement-range';

/** The newest copies the list returns. */
const LISTED = 200;

/**
 * Edited copies of the five statements: figures changed by hand, kept and deleted. A copy is a document only, so nothing here
 * reads or writes the books. Who may see them: `statements.view` (the route). Who may create, change or delete them: the people
 * who prepare or sign off the books (Finance duty, the Director). The CEO / Founder / Owner reads them. A delete hides the copy
 * and keeps the row, and every change is in the audit log without any amount.
 */
@Injectable()
export class StatementCopyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly permissions: PermissionService,
  ) {}

  async list(type?: FinancialStatementType): Promise<FinancialStatementCopySummaryView[]> {
    const rows = await this.prisma.statementCopy.findMany({
      where: { deletedAt: null, ...(type ? { statementType: type } : {}) },
      orderBy: { updatedAt: 'desc' },
      take: LISTED,
      select: { id: true, statementType: true, fromDate: true, toDate: true, title: true, updatedBy: true, updatedAt: true },
    });
    const empIds = await this.empIds(rows.map((r) => r.updatedBy));
    return rows.map((r) => ({
      id: r.id,
      type: r.statementType as FinancialStatementType,
      from: dayOf(r.fromDate),
      to: dayOf(r.toDate),
      title: r.title,
      updatedByEmpId: empIds.get(r.updatedBy) ?? null,
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async get(id: string): Promise<FinancialStatementCopyView> {
    return this.view(await this.find(id));
  }

  async create(actor: Actor, body: FinancialStatementCopyCreateRequest, client: RequestInfo): Promise<FinancialStatementCopyView> {
    await this.requireEditor(actor);
    const problem = rangeProblem(body.from, body.to);
    if (problem) throw badRequest('invalid_range', problem);
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.statementCopy.create({
        data: {
          statementType: body.type,
          title: body.title,
          fromDate: dbDate(body.from),
          toDate: dbDate(body.to),
          compareFrom: body.compare ? dbDate(body.compare.from) : null,
          compareTo: body.compare ? dbDate(body.compare.to) : null,
          content: body.content as Prisma.InputJsonValue,
          autoTotals: body.autoTotals ?? true,
          createdBy: actor.id,
          updatedBy: actor.id,
        },
      });
      await this.note(tx, actor, 'statements.copy_created', created, client);
      return created;
    });
    return this.view(row);
  }

  async update(actor: Actor, id: string, body: FinancialStatementCopyUpdateRequest, client: RequestInfo): Promise<FinancialStatementCopyView> {
    await this.requireEditor(actor);
    const row = await this.prisma.$transaction(async (tx) => {
      // The version is part of the condition, so of two people saving the same copy only the first one succeeds.
      const changed = await tx.statementCopy.updateMany({
        where: { id, deletedAt: null, version: body.version },
        data: { title: body.title, content: body.content as Prisma.InputJsonValue, autoTotals: body.autoTotals, version: { increment: 1 }, updatedBy: actor.id },
      });
      if (changed.count === 0) {
        await this.find(id, tx);
        throw conflict('version_conflict', 'Someone else saved this copy while you were editing it. Open it again and redo your change.');
      }
      const saved = await this.find(id, tx);
      await this.note(tx, actor, 'statements.copy_updated', saved, client);
      return saved;
    });
    return this.view(row);
  }

  async remove(actor: Actor, id: string, client: RequestInfo): Promise<{ deleted: true }> {
    await this.requireEditor(actor);
    await this.prisma.$transaction(async (tx) => {
      const row = await this.find(id, tx);
      const changed = await tx.statementCopy.updateMany({ where: { id, deletedAt: null }, data: { deletedAt: new Date(), deletedBy: actor.id } });
      if (changed.count === 0) throw notFound('Copy');
      await this.note(tx, actor, 'statements.copy_deleted', row, client);
    });
    return { deleted: true };
  }

  private async requireEditor(actor: Actor): Promise<void> {
    if (await this.permissions.can(actor.id, 'finance.entry_create')) return;
    if (await this.permissions.can(actor.id, 'finance.close_approve')) return;
    throw forbidden('not_allowed', 'Only the Director or the finance person can create, change or delete edited copies.');
  }

  private async find(id: string, db: Prisma.TransactionClient | PrismaService = this.prisma): Promise<StatementCopy> {
    const row = await db.statementCopy.findFirst({ where: { id, deletedAt: null } });
    if (!row) throw notFound('Copy');
    return row;
  }

  private async empIds(ids: string[]): Promise<Map<string, string>> {
    const people = await this.prisma.employee.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, empId: true } });
    return new Map(people.map((p) => [p.id, p.empId]));
  }

  private async view(row: StatementCopy): Promise<FinancialStatementCopyView> {
    const empIds = await this.empIds([row.createdBy, row.updatedBy]);
    return {
      id: row.id,
      type: row.statementType as FinancialStatementType,
      from: dayOf(row.fromDate),
      to: dayOf(row.toDate),
      ...(row.compareFrom && row.compareTo ? { compare: { from: dayOf(row.compareFrom), to: dayOf(row.compareTo) } } : {}),
      title: row.title,
      content: financialStatementCopyContentSchema.parse(row.content),
      autoTotals: row.autoTotals,
      version: row.version,
      createdByEmpId: empIds.get(row.createdBy) ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedByEmpId: empIds.get(row.updatedBy) ?? null,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /** The audit row: which copy of which statement and range. Never an amount or a line. */
  private note(tx: Prisma.TransactionClient, actor: Actor, action: string, row: StatementCopy, client: RequestInfo): Promise<void> {
    return this.audit.record(
      {
        actorId: actor.id,
        action,
        targetType: 'statement',
        targetId: `${row.statementType}:${dayOf(row.fromDate)}..${dayOf(row.toDate)}`,
        details: { copyId: row.id, version: row.version },
        ...client,
      },
      tx,
    );
  }
}
