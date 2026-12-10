import { Injectable } from '@nestjs/common';
import type { ApprovalItemView, ApprovalTypeName, PeriodView } from '@aceva/contracts';
import type { Actor } from '../../access/access.types';
import { PeriodsService } from '../../finance/periods.service';
import { PrismaService } from '../../prisma/prisma.service';
import { approvalHref, formatMonthText, inOversight, monthCloseWaitingFor } from '../rules/approval-sources';
import { ApprovalSourceSupport, ReadOnlyApprovalSource } from './approval-source-support';

/**
 * Month closes waiting for approval, READ ONLY. A month waits when the finance person has run the close (status `closing`). It waits for
 * THIS person when `PeriodsService.get(...).canApproveClose` says so: the person holds `finance.close_approve` and did not run the close.
 * `oversight` is every closing month whose decider (the Director) is below the viewer. Decided on the Month close screen.
 */
@Injectable()
export class MonthCloseApprovalSource extends ReadOnlyApprovalSource {
  readonly key = 'month_close';
  readonly types: readonly ApprovalTypeName[] = ['month_close'];
  protected readonly type = 'month_close' as const;

  constructor(
    private readonly periods: PeriodsService,
    private readonly prisma: PrismaService,
    private readonly support: ApprovalSourceSupport,
  ) {
    super();
  }

  /** The months waiting for approval, as the viewer sees them (`PeriodsService.get`), oldest first. */
  private async closing(actor: Actor): Promise<PeriodView[]> {
    const rows = await this.prisma.financePeriod.findMany({ where: { status: 'closing' }, orderBy: { month: 'asc' }, select: { month: true } });
    const out: PeriodView[] = [];
    for (const row of rows) out.push(await this.periods.get(actor, row.month));
    return out;
  }

  async list(actor: Actor): Promise<ApprovalItemView[]> {
    if (!(await this.support.can(actor, 'finance.close_approve'))) return [];
    return (await this.closing(actor)).filter((p): p is Requested => p.status === 'closing' && p.canApproveClose && isRequested(p)).map(closeItem);
  }

  async oversight(actor: Actor): Promise<ApprovalItemView[]> {
    if (!(await this.support.can(actor, 'finance.view'))) return [];
    const [periods, below, holders] = await Promise.all([this.closing(actor), this.support.below(actor), this.support.holders()]);
    const out: ApprovalItemView[] = [];
    for (const p of periods) {
      const waitingFor = monthCloseWaitingFor(p.closeRequestedByEmpId, holders);
      if (waitingFor !== null && p.status === 'closing' && isRequested(p) && p.closeRequestedByEmpId !== actor.empId && inOversight(waitingFor, actor.empId, below)) {
        out.push({ ...closeItem(p), waitingFor });
      }
    }
    return out;
  }
}

/** A month waiting for approval always says who ran the close and when; one that does not is left out rather than shown half-empty. */
type Requested = PeriodView & { closeRequestedByEmpId: string; closeRequestedAt: string };
function isRequested(p: PeriodView): p is Requested {
  return p.closeRequestedByEmpId !== null && p.closeRequestedAt !== null;
}

function closeItem(p: Requested): ApprovalItemView {
  return {
    id: `month_close:${p.month}`,
    type: 'month_close',
    refId: p.month,
    refNumber: p.month,
    title: `Close ${formatMonthText(p.month)}`,
    subtitle: `Run by ${p.closeRequestedByEmpId}. Checklist complete. Approving locks the month.`,
    requester: p.closeRequestedByEmpId,
    createdAt: p.closeRequestedAt,
    href: approvalHref('month_close'),
    approveLabel: 'Approve close',
  };
}
