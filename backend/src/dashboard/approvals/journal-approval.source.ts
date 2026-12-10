import { Injectable } from '@nestjs/common';
import type { ApprovalItemView, ApprovalTypeName, EntryView } from '@aceva/contracts';
import type { Actor } from '../../access/access.types';
import { JournalService } from '../../finance/journal.service';
import { approvalHref, clipText, inOversight, journalWaitingFor } from '../rules/approval-sources';
import { allPages, ApprovalSourceSupport, ReadOnlyApprovalSource, SOURCE_PAGE_SIZE } from './approval-source-support';

const SOURCE_LABEL: Readonly<Record<string, string>> = {
  manual: 'Manual',
  invoice: 'Invoice',
  bill: 'Bill',
  payroll: 'Payroll',
  payment: 'Payment',
  reversal: 'Reversal',
  revaluation: 'Revaluation',
  transfer: 'Transfer',
  opening: 'Opening balance',
  payroll_payment: 'Salary payment',
  advance: 'Salary advance',
};

/**
 * Journal entries waiting for approval, READ ONLY. `list` is `JournalService.list(actor, awaitingMe)`: entries `pending_approval` whose
 * stored required level is exactly the viewer's level, made by somebody else, the viewer holding `finance.entry_approve` (the Director for
 * what Finance prepared, the Owner for what the Director made). `oversight` is every entry waiting for somebody below the viewer.
 * Decided in the ledger. The item carries NO amount (the number, the description, the source and who must approve).
 */
@Injectable()
export class JournalApprovalSource extends ReadOnlyApprovalSource {
  readonly key = 'journal';
  readonly types: readonly ApprovalTypeName[] = ['journal_entry'];
  protected readonly type = 'journal_entry' as const;

  constructor(
    private readonly journal: JournalService,
    private readonly support: ApprovalSourceSupport,
  ) {
    super();
  }

  async list(actor: Actor): Promise<ApprovalItemView[]> {
    if (!(await this.support.can(actor, 'finance.entry_approve'))) return [];
    const entries = await allPages((page) => this.journal.list(actor, { page, pageSize: SOURCE_PAGE_SIZE, status: 'all', awaitingMe: 'true' }));
    // A corrected copy that waits for the reversal of its original is listed too (its subtitle says which entry to approve first).
    return entries.filter((e) => e.canApprove || !!e.approvalWaitsForNumber).map(journalItem);
  }

  async oversight(actor: Actor): Promise<ApprovalItemView[]> {
    // The ledger is for people who may see finance: the CTO, who may see all activity, may not see an entry.
    if (!(await this.support.can(actor, 'finance.view'))) return [];
    const [entries, below, holders] = await Promise.all([
      allPages((page) => this.journal.list(actor, { page, pageSize: SOURCE_PAGE_SIZE, status: 'pending_approval' })),
      this.support.below(actor),
      this.support.holders(),
    ]);
    const out: ApprovalItemView[] = [];
    for (const e of entries) {
      const waitingFor = journalWaitingFor(e.requiredLevel, holders);
      if (waitingFor !== null && e.makerEmpId !== actor.empId && e.makerEmpId !== waitingFor && inOversight(waitingFor, actor.empId, below)) out.push({ ...journalItem(e), waitingFor });
    }
    return out;
  }
}

export function journalItem(e: EntryView): ApprovalItemView {
  const source = SOURCE_LABEL[e.source] ?? e.source;
  const first = e.approvalWaitsForNumber ? `Approve ${e.approvalWaitsForNumber} first · ` : '';
  return {
    id: `journal_entry:${e.id}`,
    type: 'journal_entry',
    refId: e.id,
    refNumber: e.number,
    title: clipText(e.description, 300) || e.number,
    subtitle: `${first}${source} · Needs ${e.requiredApproverLabel ?? 'approval'}${e.currency === 'USD' ? ' · USD entry' : ''}`,
    requester: e.makerEmpId,
    createdAt: e.submittedAt ?? e.createdAt,
    href: approvalHref('journal_entry', e.id),
    needsStepUp: e.needsStepUp,
    approveLabel: 'Approve and post',
  };
}
