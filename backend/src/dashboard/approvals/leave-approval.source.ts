import { Injectable } from '@nestjs/common';
import type { ApprovalItemView, ApprovalTypeName, LeaveRequestView } from '@aceva/contracts';
import type { Actor } from '../../access/access.types';
import { LeaveService } from '../../attendance/leave.service';
import { approvalHref, clipText, formatRangeText, inOversight, leaveWaitingFor } from '../rules/approval-sources';
import { allPages, ApprovalSourceSupport, ReadOnlyApprovalSource, SOURCE_PAGE_SIZE } from './approval-source-support';

/**
 * Leave requests waiting for a decision, READ ONLY (design 5.4). `list` is what `LeaveService.list(actor, team, pending)` says the viewer
 * may decide (`canDecide`: the routed approver of the current step, never the requester, `leave.approve`); `oversight` is what waits for
 * somebody below the viewer. Decided on the Leave screen.
 */
@Injectable()
export class LeaveApprovalSource extends ReadOnlyApprovalSource {
  readonly key = 'leave';
  readonly types: readonly ApprovalTypeName[] = ['leave'];
  protected readonly type = 'leave' as const;

  constructor(
    private readonly leave: LeaveService,
    private readonly support: ApprovalSourceSupport,
  ) {
    super();
  }

  private pending(actor: Actor): Promise<LeaveRequestView[]> {
    return allPages((page) => this.leave.list(actor, { scope: 'team', status: 'pending', page, pageSize: SOURCE_PAGE_SIZE }));
  }

  async list(actor: Actor): Promise<ApprovalItemView[]> {
    if (!(await this.support.can(actor, 'leave.approve'))) return [];
    return (await this.pending(actor)).filter((r) => r.canDecide).map(leaveItem);
  }

  async oversight(actor: Actor): Promise<ApprovalItemView[]> {
    const [requests, below] = await Promise.all([this.pending(actor), this.support.below(actor)]);
    const out: ApprovalItemView[] = [];
    for (const r of requests) {
      const waitingFor = leaveWaitingFor(r.chain);
      if (waitingFor !== null && r.empId !== actor.empId && inOversight(waitingFor, actor.empId, below)) out.push({ ...leaveItem(r), waitingFor });
    }
    return out;
  }
}

export function leaveItem(r: LeaveRequestView): ApprovalItemView {
  return {
    id: `leave:${r.id}`,
    type: 'leave',
    refId: r.id,
    refNumber: r.number,
    title: `${r.leaveTypeName} leave · ${r.days} day${r.days === 1 ? '' : 's'}`,
    subtitle: `${formatRangeText(r.from, r.to)} · “${clipText(r.reason, 160)}”`,
    requester: r.empId,
    from: r.from,
    to: r.to,
    createdAt: r.createdAt,
    href: approvalHref('leave'),
  };
}
