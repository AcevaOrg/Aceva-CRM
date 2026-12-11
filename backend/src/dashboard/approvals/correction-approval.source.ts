import { Injectable } from '@nestjs/common';
import type { ApprovalItemView, ApprovalTypeName, CorrectionView } from '@aceva/contracts';
import type { Actor } from '../../access/access.types';
import { CorrectionsService } from '../../attendance/corrections.service';
import { pkMinuteOfDay } from '../../common/pakistan-time';
import { approvalHref, clipText, formatDayText, inOversight } from '../rules/approval-sources';
import { allPages, ApprovalSourceSupport, ReadOnlyApprovalSource, SOURCE_PAGE_SIZE } from './approval-source-support';

/**
 * Attendance corrections waiting for a decision, READ ONLY. `list` is what `CorrectionsService.list(actor, team, pending)` marks
 * `canDecide` (the routed approver: the Director for everyone below, the Owner for the Director's own); `oversight` is what waits for
 * somebody below the viewer. Decided on the Attendance screen.
 */
@Injectable()
export class CorrectionApprovalSource extends ReadOnlyApprovalSource {
  readonly key = 'attendance_corrections';
  readonly types: readonly ApprovalTypeName[] = ['attendance_correction'];
  protected readonly type = 'attendance_correction' as const;

  constructor(
    private readonly corrections: CorrectionsService,
    private readonly support: ApprovalSourceSupport,
  ) {
    super();
  }

  private pending(actor: Actor): Promise<CorrectionView[]> {
    return allPages((page) => this.corrections.list(actor, { scope: 'team', status: 'pending', page, pageSize: SOURCE_PAGE_SIZE }));
  }

  async list(actor: Actor): Promise<ApprovalItemView[]> {
    if (!(await this.support.can(actor, 'attendance.approve_correction'))) return [];
    return (await this.pending(actor)).filter((c) => c.canDecide).map(correctionItem);
  }

  async oversight(actor: Actor): Promise<ApprovalItemView[]> {
    // The team list is refused to a person who may neither decide nor view team attendance; they have nothing to oversee here.
    if (!(await this.support.can(actor, 'attendance.approve_correction')) && !(await this.support.can(actor, 'attendance.view_team'))) return [];
    const [requests, below] = await Promise.all([this.pending(actor), this.support.below(actor)]);
    const out: ApprovalItemView[] = [];
    for (const c of requests) {
      if (c.approverEmpId !== null && c.empId !== actor.empId && inOversight(c.approverEmpId, actor.empId, below)) out.push({ ...correctionItem(c), waitingFor: c.approverEmpId });
    }
    return out;
  }
}

/** `HH:MM` in Pakistan time, or a dash. */
function clock(iso: string | null): string {
  if (!iso) return '—';
  const minutes = pkMinuteOfDay(new Date(iso));
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

export function correctionItem(c: CorrectionView): ApprovalItemView {
  return {
    id: `attendance_correction:${c.id}`,
    type: 'attendance_correction',
    refId: c.id,
    title: `Attendance correction for ${formatDayText(c.date)}`,
    subtitle: `In ${clock(c.original.checkIn)} → ${clock(c.requested.checkIn)}, out ${clock(c.original.checkOut)} → ${clock(c.requested.checkOut)} · “${clipText(c.reason, 160)}”`,
    requester: c.empId,
    createdAt: c.createdAt,
    href: approvalHref('attendance_correction'),
  };
}
