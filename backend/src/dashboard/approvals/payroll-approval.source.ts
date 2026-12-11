import { Injectable } from '@nestjs/common';
import type { ApprovalItemView, ApprovalTypeName } from '@aceva/contracts';
import type { Actor } from '../../access/access.types';
import { PrismaService } from '../../prisma/prisma.service';
import { approvalHref, formatMonthText, inOversight, payrollWaitingFor, payrollWaitsFor, PAYROLL_WAITING_STAGES, type PayrollWaitFacts } from '../rules/approval-sources';
import { ApprovalSourceSupport, ReadOnlyApprovalSource } from './approval-source-support';

interface WaitingRun extends PayrollWaitFacts {
  id: string;
  number: string;
  month: string;
  headcount: number;
  preparedAt: Date | null;
  createdAt: Date;
}

/**
 * Payroll runs waiting for approval, READ ONLY. A run waits in the stage `prepared` (or `reviewed`, from before decision D25). It waits for
 * THIS person when the rule of `PayrollRunsService.approve` says so (`payrollWaitsFor`): the person holds `payroll.approve`, did not
 * prepare or review it, and the Owner only for a run the Director prepared (D26). `oversight` is every waiting run whose decider is
 * somebody below the viewer (the Owner sees what waits for the Director). Decided on the Payroll screen, with the password asked again.
 *
 * The runs are read straight from the table with NO amount column: the item carries the month, the people count and who prepared it,
 * never a salary or a total. The module's own services are not used here only because they build every run's figures to answer.
 */
@Injectable()
export class PayrollApprovalSource extends ReadOnlyApprovalSource {
  readonly key = 'payroll';
  readonly types: readonly ApprovalTypeName[] = ['payroll'];
  protected readonly type = 'payroll' as const;

  constructor(
    private readonly prisma: PrismaService,
    private readonly support: ApprovalSourceSupport,
  ) {
    super();
  }

  private async waitingRuns(): Promise<WaitingRun[]> {
    const runs = await this.prisma.payrollRun.findMany({
      where: { stage: { in: [...PAYROLL_WAITING_STAGES] as Array<'prepared' | 'reviewed'> } },
      orderBy: { month: 'asc' },
      select: { id: true, number: true, month: true, stage: true, preparedBy: true, preparedAt: true, reviewedBy: true, createdAt: true },
    });
    if (runs.length === 0) return [];
    const people = await this.prisma.employee.findMany({
      where: { id: { in: runs.flatMap((r) => [r.preparedBy, r.reviewedBy]).filter((v): v is string => !!v) } },
      select: { id: true, empId: true, level: { select: { number: true } } },
    });
    const person = new Map(people.map((p) => [p.id, p]));
    const counts = await this.prisma.payrollLine.groupBy({ by: ['runId'], where: { runId: { in: runs.map((r) => r.id) } }, _count: { _all: true } });
    const headcount = new Map(counts.map((c) => [c.runId, c._count._all]));
    return runs.map((r) => ({
      id: r.id,
      number: r.number,
      month: r.month,
      stage: r.stage,
      preparerEmpId: r.preparedBy ? (person.get(r.preparedBy)?.empId ?? null) : null,
      preparerLevel: r.preparedBy ? (person.get(r.preparedBy)?.level.number ?? null) : null,
      reviewerEmpId: r.reviewedBy ? (person.get(r.reviewedBy)?.empId ?? null) : null,
      headcount: headcount.get(r.id) ?? 0,
      preparedAt: r.preparedAt,
      createdAt: r.createdAt,
    }));
  }

  async list(actor: Actor): Promise<ApprovalItemView[]> {
    if (!(await this.support.can(actor, 'payroll.approve'))) return [];
    const runs = await this.waitingRuns();
    const me = { empId: actor.empId, level: actor.levelNumber, canApprove: true };
    return runs.filter((r) => r.preparerEmpId !== null && payrollWaitsFor(r, me)).map(payrollItem);
  }

  async oversight(actor: Actor): Promise<ApprovalItemView[]> {
    if (!(await this.support.can(actor, 'payroll.view'))) return [];
    const [runs, below, holders] = await Promise.all([this.waitingRuns(), this.support.below(actor), this.support.holders()]);
    const out: ApprovalItemView[] = [];
    for (const r of runs) {
      const waitingFor = payrollWaitingFor(r, holders);
      if (waitingFor !== null && r.preparerEmpId !== null && r.preparerEmpId !== actor.empId && inOversight(waitingFor, actor.empId, below)) out.push({ ...payrollItem(r), waitingFor });
    }
    return out;
  }
}

function payrollItem(r: WaitingRun): ApprovalItemView {
  return {
    id: `payroll:${r.id}`,
    type: 'payroll',
    refId: r.id,
    refNumber: r.number,
    title: `Approve ${formatMonthText(r.month)} payroll`,
    subtitle: `${r.headcount} ${r.headcount === 1 ? 'person' : 'people'} · prepared by ${r.preparerEmpId}`,
    requester: r.preparerEmpId as string,
    createdAt: (r.preparedAt ?? r.createdAt).toISOString(),
    href: approvalHref('payroll', r.id),
    needsStepUp: true,
    approveLabel: 'Approve payroll',
    rejectLabel: 'Send back',
  };
}
