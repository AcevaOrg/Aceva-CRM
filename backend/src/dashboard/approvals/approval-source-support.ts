import { ConflictException, Injectable } from '@nestjs/common';
import type { ApprovalItemView, ApprovalTypeName, DecideApprovalRequest } from '@aceva/contracts';
import type { Actor } from '../../access/access.types';
import type { RequestInfo } from '../../access/decorators';
import { PermissionService } from '../../access/permission.service';
import { ScopeService } from '../../access/scope.service';
import type { ApprovalProvider } from '../../approvals/approvals-inbox.service';
import { PrismaService } from '../../prisma/prisma.service';
import { decideInModuleBody, type DashboardApprovalType, type DecisionHolders } from '../rules/approval-sources';

/** The most items one source reads in one call: pages of this size, never more than `MAX_PAGES` of them. */
export const SOURCE_PAGE_SIZE = 100;
export const MAX_PAGES = 5;

/** Collects a paged list (never more than `MAX_PAGES` pages). */
export async function allPages<T>(page: (n: number) => Promise<{ items: T[]; total: number }>): Promise<T[]> {
  const out: T[] = [];
  for (let n = 1; n <= MAX_PAGES; n++) {
    const res = await page(n);
    out.push(...res.items);
    if (res.items.length === 0 || out.length >= res.total) break;
  }
  return out;
}

/**
 * Small shared lookups of the five approval sources: a permission check, who is below the viewer, and who holds the two decisions (the
 * Director and the Owner). Nothing here writes.
 */
@Injectable()
export class ApprovalSourceSupport {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: ScopeService,
    private readonly permissions: PermissionService,
  ) {}

  can(actor: Actor, permission: string): Promise<boolean> {
    return this.permissions.can(actor.id, permission);
  }

  /** The Emp-IDs of the people strictly below the viewer in the reporting line (the Owner: everyone else). */
  async below(actor: Actor): Promise<Set<string>> {
    const rows = await this.prisma.employee.findMany({ where: this.scope.employeeWhere(actor.id, 'below'), select: { empId: true } });
    return new Set(rows.map((r) => r.empId));
  }

  /** The Director and the Owner who have not left (the first by Emp-ID if there were ever two). */
  async holders(): Promise<DecisionHolders> {
    const rows = await this.prisma.employee.findMany({
      where: { role: { key: { in: ['director', 'owner'] } }, status: { not: 'left' } },
      orderBy: { empId: 'asc' },
      select: { empId: true, role: { select: { key: true } } },
    });
    return { director: rows.find((r) => r.role.key === 'director')?.empId ?? null, owner: rows.find((r) => r.role.key === 'owner')?.empId ?? null };
  }
}

/**
 * The base of the five READ-ONLY providers: `list` and `oversight` wrap the owning module, `decide` always refuses with
 * `409 decide_in_module` and the link of the module's own screen (the module's own endpoints stay the only way to decide). There is no
 * `routedUp`: the frontend adds the server's count to its own, so a count here would be counted twice for these types.
 */
export abstract class ReadOnlyApprovalSource implements ApprovalProvider {
  abstract readonly key: string;
  abstract readonly types: readonly ApprovalTypeName[];
  protected abstract readonly type: DashboardApprovalType;

  abstract list(actor: Actor): Promise<ApprovalItemView[]>;
  abstract oversight(actor: Actor): Promise<ApprovalItemView[]>;

  decide(_actor: Actor, item: { type: ApprovalTypeName; refId: string }, _decision: 'approve' | 'reject', _input: DecideApprovalRequest, _client: RequestInfo): Promise<void> {
    return Promise.reject(new ConflictException(decideInModuleBody(this.type, item.refId)));
  }
}
