import { Inject, Injectable } from '@nestjs/common';
import type { EntryStatus, EntryView, ReceiptView } from '@aceva/contracts';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import type { Actor } from '../access/access.types';
import { PermissionService } from '../access/permission.service';
import { correctionOrderProblem } from '../analysis/rules/sheet-edit-rules';
import { dec, money } from '../common/money';
import { dayOf } from '../common/pakistan-time';
import type { AccountGroup, JournalEntryStatus, JournalSource } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { DIRECTOR_LEVEL, labelFor, levelCovers, mayFinalizeAlone, REOPENABLE_SOURCES, requiredApprovalLevel } from './approval-tier';
import { LedgerLinksService } from './ledger-links.service';

export type { EntryView };

export interface EntryListQuery {
  page: number;
  pageSize: number;
  status?: EntryStatus | 'all';
  month?: string;
  source?: JournalSource | 'all';
  accountId?: string;
  partyId?: string;
  projectId?: string;
  awaitingMe?: 'true' | 'false';
  from?: string;
  to?: string;
  accountType?: AccountGroup;
  q?: string;
}

const EVENT_ORDER: Record<string, number> = { created: 0, edited: 1, submitted: 2, approved: 3, rejected: 3, finalized: 3, posted: 4, reversal_created: 5, correction_created: 5, reopened: 5, deleted: 6 };

/** The status people see: a posted entry whose reversing entry is posted shows as "reversed" (never stored). */
export function shownStatus(status: JournalEntryStatus, reversedByStatus: JournalEntryStatus | null | undefined): EntryStatus {
  return status === 'posted' && reversedByStatus === 'posted' ? 'reversed' : status;
}

export function receiptView(r: { id: string; originalFilename: string; mimeType: string; sizeBytes: number; createdAt: Date }): ReceiptView {
  return { id: r.id, fileName: r.originalFilename, mimeType: r.mimeType, sizeBytes: r.sizeBytes, uploadedAt: r.createdAt.toISOString() };
}

/** Builds API views of journal entries (Emp-IDs, never UUIDs, for people; money as 2-decimal strings). */
@Injectable()
export class FinanceViews {
  constructor(
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionService,
    private readonly links: LedgerLinksService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async entries(actor: Actor, ids: string[]): Promise<EntryView[]> {
    if (!ids.length) return [];
    const rows = await this.prisma.journalEntry.findMany({
      where: { id: { in: ids }, removedAt: null },
      include: {
        lines: {
          orderBy: { lineNo: 'asc' },
          include: { account: { select: { code: true, name: true, group: true, requiresOwnerApproval: true, statementRole: true } }, party: { select: { name: true } }, employee: { select: { empId: true } } },
        },
        events: { orderBy: [{ createdAt: 'asc' }] },
        project: { select: { code: true } },
        reversalOf: { select: { number: true, approvedBy: true } },
        reversedBy: { where: { status: { not: 'rejected' } }, take: 1, select: { id: true, number: true, status: true } },
        // Module 11: the posted original a corrected copy replaces, and the live corrected copy of a posted entry (a rejected copy does not count).
        corrects: { select: { number: true } },
        correctedBy: { where: { status: { not: 'rejected' } }, take: 1, select: { id: true, number: true } },
        receipts: { where: { archivedAt: null }, orderBy: { createdAt: 'asc' } },
      },
    });
    // A corrected copy that is not decided yet waits for the reversal of its original: one lookup for the whole page.
    const waitingCopies = rows.filter((r) => r.correctsId !== null && (r.status === 'draft' || r.status === 'pending_approval'));
    const reversalsOfOriginals = waitingCopies.length
      ? await this.prisma.journalEntry.findMany({
          where: { reversalOfId: { in: waitingCopies.map((r) => r.correctsId as string) }, status: { not: 'rejected' } },
          select: { reversalOfId: true, number: true, status: true },
        })
      : [];
    const reversalByOriginal = new Map(reversalsOfOriginals.map((r) => [r.reversalOfId as string, { number: r.number, status: r.status }]));
    const peopleIds = new Set<string>();
    const linksByEntry = await this.links.linksOf(rows.map((r) => r.id));
    const manual = this.env.FINANCE_WORKFLOW !== 'classic';
    for (const r of rows) {
      peopleIds.add(r.makerId);
      if (r.finalizedBy) peopleIds.add(r.finalizedBy);
      if (r.approvedBy) peopleIds.add(r.approvedBy);
      if (r.rejectedBy) peopleIds.add(r.rejectedBy);
      for (const ev of r.events) if (ev.actorId) peopleIds.add(ev.actorId);
    }
    const people = await this.prisma.employee.findMany({ where: { id: { in: [...peopleIds] } }, select: { id: true, empId: true, fullName: true, level: { select: { number: true } } } });
    const person = new Map(people.map((p) => [p.id, p]));
    const settings = await this.prisma.financeSetting.findUnique({ where: { id: 1 } });
    const stepUpAbove = settings ? dec(settings.stepUpAbove) : dec(0);
    const mayApprove = await this.permissions.can(actor.id, 'finance.entry_approve');
    const mayCreate = await this.permissions.can(actor.id, 'finance.entry_create');
    // What stops an entry from being opened again, one lookup for the whole page: a month that is closed (or being closed) and a
    // line that is matched to a bank statement line. Such an entry is corrected with a reversal instead.
    const liveRows = rows.filter((r) => r.status === 'posted' || r.status === 'pending_approval');
    const lockedMonths = new Set(
      liveRows.length
        ? (await this.prisma.financePeriod.findMany({ where: { month: { in: [...new Set(liveRows.map((r) => dayOf(r.entryDate).slice(0, 7)))] }, status: { in: ['closed', 'closing'] } }, select: { month: true } })).map((p) => p.month)
        : [],
    );
    const matchedLines = new Set(
      liveRows.length
        ? (await this.prisma.bankStatementLine.findMany({ where: { matchedLineId: { in: liveRows.flatMap((r) => r.lines.map((l) => l.id)) } }, select: { matchedLineId: true } })).map((m) => m.matchedLineId)
        : [],
    );

    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids
      .map((id) => byId.get(id))
      .filter((r): r is NonNullable<typeof r> => !!r)
      .map((r) => {
        const maker = person.get(r.makerId);
        let requiredLevel = r.requiredLevel;
        if (requiredLevel === null && r.status === 'draft') {
          const t = requiredApprovalLevel(maker?.level.number ?? null);
          requiredLevel = t.ok ? t.level : null;
        }
        const total = r.lines.reduce((s, l) => s.plus(l.debit), dec(0));
        // Module 11: a corrected copy cannot be approved before the reversal of its original is posted ("Approve JE-... first").
        const orderProblem =
          r.correctsId !== null && (r.status === 'draft' || r.status === 'pending_approval')
            ? correctionOrderProblem({ correctsId: r.correctsId, correctsNumber: r.corrects?.number ?? null }, reversalByOriginal.get(r.correctsId))
            : null;
        // The maker's own draft in the manual workflow: finalizing posts it at once, or it goes to the Director.
        const finalizesAlone =
          r.status === 'draft' && r.makerId === actor.id
            ? manual &&
              (r.correctsId === null || reversalByOriginal.get(r.correctsId)?.status === 'posted') &&
              mayFinalizeAlone({
                source: r.source,
                totalBase: dec(r.totalBase),
                largeAbove: stepUpAbove,
                touchesCapitalOrLoan: r.lines.some((l) => l.account.requiresOwnerApproval || l.account.statementRole === 'share_capital' || l.account.statementRole === 'loan'),
                undoesApprovedEntry: !!r.reversalOf?.approvedBy || r.events.some((ev) => ev.action === 'approved'),
              })
            : undefined;
        if (finalizesAlone) requiredLevel = null;
        return {
          id: r.id,
          number: r.number,
          date: dayOf(r.entryDate),
          description: r.description,
          notes: r.notes,
          source: r.source,
          sourceRef: r.sourceRef,
          purpose: r.purpose,
          projectId: r.projectId,
          projectCode: r.project?.code ?? null,
          currency: r.currency,
          exchangeRate: dec(r.exchangeRate).toFixed(6),
          total: money(total),
          totalBase: money(r.totalBase),
          status: shownStatus(r.status, r.reversedBy[0]?.status),
          requiredLevel,
          requiredApproverLabel: requiredLevel ? labelFor(requiredLevel) : null,
          needsStepUp: dec(r.totalBase).gt(stepUpAbove),
          canApprove: mayApprove && r.status === 'pending_approval' && r.makerId !== actor.id && levelCovers(actor.levelNumber, r.requiredLevel ?? DIRECTOR_LEVEL) && orderProblem === null,
          makerEmpId: maker?.empId ?? '',
          makerName: maker?.fullName ?? '',
          createdAt: r.createdAt.toISOString(),
          submittedAt: r.submittedAt?.toISOString() ?? null,
          approvedByEmpId: r.approvedBy ? (person.get(r.approvedBy)?.empId ?? null) : null,
          postedAt: r.postedAt?.toISOString() ?? null,
          rejectedByEmpId: r.rejectedBy ? (person.get(r.rejectedBy)?.empId ?? null) : null,
          rejectedReason: r.rejectedReason,
          reversalOfId: r.reversalOfId,
          reversalOfNumber: r.reversalOf?.number ?? null,
          reversedById: r.reversedBy[0]?.id ?? null,
          reversedByNumber: r.reversedBy[0]?.number ?? null,
          correctsId: r.correctsId,
          correctsNumber: r.corrects?.number ?? null,
          correctedById: r.correctedBy[0]?.id ?? null,
          correctedByNumber: r.correctedBy[0]?.number ?? null,
          approvalWaitsForNumber: orderProblem?.waitsForNumber ?? null,
          finalizedByEmpId: r.finalizedBy ? (person.get(r.finalizedBy)?.empId ?? null) : null,
          finalizesAlone,
          // Anyone with the Finance duty may open a hand-made entry again to edit it: not once it is reversed, in a closed month or
          // when a bank statement line is matched to it (then it is reversed instead).
          canEdit:
            manual &&
            mayCreate &&
            (r.status === 'posted' || r.status === 'pending_approval') &&
            r.source === 'manual' &&
            r.reversedBy.length === 0 &&
            !lockedMonths.has(dayOf(r.entryDate).slice(0, 7)) &&
            !r.lines.some((l) => matchedLines.has(l.id)),
          // Its maker may also delete it, under the same locks.
          canChange:
            manual &&
            mayCreate &&
            r.makerId === actor.id &&
            (r.status === 'posted' || r.status === 'pending_approval') &&
            REOPENABLE_SOURCES.includes(r.source) &&
            r.reversedBy.length === 0 &&
            !lockedMonths.has(dayOf(r.entryDate).slice(0, 7)) &&
            !r.lines.some((l) => matchedLines.has(l.id)),
          links: linksByEntry.get(r.id) ?? [],
          lines: r.lines.map((l) => ({
            id: l.id,
            lineNo: l.lineNo,
            accountId: l.accountId,
            accountCode: l.account.code,
            accountName: l.account.name,
            description: l.description,
            debit: money(l.debit),
            credit: money(l.credit),
            baseDebit: money(l.baseDebit),
            baseCredit: money(l.baseCredit),
            partyId: l.partyId,
            partyName: l.party?.name ?? null,
            empId: l.employee?.empId ?? null,
            accountType: l.accountType ?? l.account.group,
          })),
          // Events written in one transaction share its timestamp: break ties by the natural order of the steps.
          events: [...r.events].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (EVENT_ORDER[a.action] ?? 9) - (EVENT_ORDER[b.action] ?? 9)).map((ev) => {
            const who = ev.actorId ? person.get(ev.actorId) : undefined;
            return { at: ev.createdAt.toISOString(), action: ev.action, byEmpId: who?.empId ?? null, byName: who?.fullName ?? null, note: ev.note };
          }),
          receipts: r.receipts.map(receiptView),
        };
      });
  }
}
