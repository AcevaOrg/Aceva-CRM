import { Injectable } from '@nestjs/common';
import type { EntryView, SheetCorrectionRequest, SheetCorrectionResultView, SheetLineEditRequest } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { AuditService } from '../access/audit.service';
import type { RequestInfo } from '../access/decorators';
import { isUniqueViolation, withDbRules } from '../common/db-rules';
import { dec } from '../common/money';
import { dayOf, monthOf } from '../common/pakistan-time';
import { conflict, notFound } from '../finance/finance-errors';
import { JournalService, type AuditCtx, type Db, type ManualEntryDto } from '../finance/journal.service';
import { PrismaService } from '../prisma/prisma.service';
import { auditEditsOf, draftLinesOf, lineFactsOf, updateLinesOf } from './rules/sheet-edit-lines';
import { applyLineEdits, assertDraftEditable, planCorrection, type LineEdit } from './rules/sheet-edit-rules';
import type { EditPeriod } from './rules/sheet-rows-rules';
import { sheetRulesSync } from './sheet-http';

/** The audit action of a correction (design 5.4). The draft edit is audited by `JournalService.update` (`finance.entry.updated`). */
export const CORRECTION_AUDIT_ACTION = 'finance.entry.correction_created';
/** The history event written on the ORIGINAL entry of a correction (the original itself is frozen, the history is not). */
export const CORRECTION_EVENT = 'correction_created';

/**
 * Module 11: editing in the spreadsheet (design 4.5, 5.4, Example C).
 *
 *   editLine  `PATCH /journal-entries/:id/lines/:lineId`  a cell of a DRAFT: the maker only, manual source, open month. The pure
 *             `applyLineEdits` makes the new lines; `JournalService.update` validates them again, replaces the lines, writes the history
 *             event `edited` and the audit row `finance.entry.updated`.
 *   correct   `POST /journal-entries/:id/correction`      a cell of a POSTED entry: ONE transaction makes two drafts, a reversal of the
 *             original (`JournalService.reverseTx`) and a corrected copy linked to it (`createDraftTx` with `correctsId`), both dated
 *             `date` (default today, so a closed month is never touched), both made by the caller. History event `correction_created` on the
 *             original, audit `finance.entry.correction_created`. With `submit` both drafts are also submitted in the same transaction.
 *
 * Nothing here posts anything: the Director approves the two drafts (the reversal first: the database trigger and `approve()` refuse the
 * copy until the reversal has posted, or the books would count the entry twice). No confirm-again step here: the approvals carry it.
 * Amounts are PKR base as everywhere; a USD entry is edited in USD and keeps its rate, and the PKR amounts of the new lines follow the
 * normal Module 9 rounding.
 *
 * The permission check is the route's (`finance.view` + `finance.entry_create`: the Finance duty only, the Owner and the Director get
 * 404). The rules are the pure ones of `rules/sheet-edit-rules.ts`; this class loads, writes and audits.
 */
@Injectable()
export class SheetEditService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly journal: JournalService,
    private readonly audit: AuditService,
  ) {}

  // ----------------------------------------------------------------------------------------------------------------- a draft cell

  async editLine(actor: Actor, entryId: string, lineId: string, body: SheetLineEditRequest, client: RequestInfo): Promise<EntryView> {
    const entry = await this.prisma.journalEntry.findUnique({
      where: { id: entryId },
      include: { lines: { orderBy: { lineNo: 'asc' }, include: { employee: { select: { empId: true } } } } },
    });
    if (!entry) throw notFound('Entry');
    const [maker, period] = await Promise.all([
      this.prisma.employee.findUnique({ where: { id: entry.makerId }, select: { empId: true } }),
      this.periodOf(this.prisma, dayOf(entry.entryDate)),
    ]);
    const empIds = new Map(entry.lines.flatMap((l) => (l.employeeId && l.employee ? [[l.employeeId, l.employee.empId] as const] : [])));

    const applied = sheetRulesSync(() => {
      assertDraftEditable({ number: entry.number, status: entry.status, source: entry.source, makerEmpId: maker?.empId ?? '' }, actor.empId, period);
      return applyLineEdits({ lines: lineFactsOf(entry.lines) }, [{ lineId, ...editOf(body) }]);
    });

    // The draft keeps its date, text, project, currency and rate; only the lines change. The whole new line set goes through the
    // normal draft update, which checks everything again (balance, accounts, month) and writes the history and the audit row.
    const dto: ManualEntryDto = {
      date: dayOf(entry.entryDate),
      description: entry.description,
      currency: entry.currency,
      exchangeRate: dec(entry.exchangeRate).toFixed(6),
      ...(entry.projectId ? { projectId: entry.projectId } : {}),
      lines: updateLinesOf(applied.lines, (employeeId) => empIds.get(employeeId)),
    };
    return this.journal.update(actor, entryId, dto, client);
  }

  // ----------------------------------------------------------------------------------------------------------------- a posted row

  async correct(actor: Actor, entryId: string, body: SheetCorrectionRequest, client: RequestInfo): Promise<SheetCorrectionResultView> {
    const ctx: AuditCtx = { actorId: actor.id, ...client };
    const today = this.journal.today();
    const day = body.date ?? today;

    let made: { originalId: string; originalNumber: string; reversalId: string; correctedId: string };
    try {
      made = await withDbRules(() =>
        this.prisma.$transaction(async (tx) => {
          const original = await tx.journalEntry.findUnique({
            where: { id: entryId },
            include: {
              lines: { orderBy: { lineNo: 'asc' } },
              reversedBy: { where: { status: { not: 'rejected' } }, take: 1, select: { number: true, status: true } },
              correctedBy: { where: { status: { not: 'rejected' } }, take: 1, select: { number: true, status: true } },
            },
          });
          if (!original) throw notFound('Entry');
          const period = await this.periodOf(tx, day);

          // The checks, in the design's order (a correction creates both drafts, so "already corrected" is answered before "already reversed").
          const plan = sheetRulesSync(() =>
            planCorrection(
              {
                id: original.id,
                number: original.number,
                status: original.status,
                source: original.source,
                description: original.description,
                currency: original.currency,
                exchangeRate: dec(original.exchangeRate).toFixed(6),
                projectId: original.projectId,
                lines: lineFactsOf(original.lines),
                reversedBy: original.reversedBy[0] ?? null,
                correctedBy: original.correctedBy[0] ?? null,
              },
              { edits: body.edits.map((e): LineEdit => ({ lineId: e.lineId, ...editOf(e) })), reason: body.reason ?? null, date: day, today, period },
            ),
          );

          const reversal = await this.journal.reverseTx(tx, ctx, original.id, plan.reason, plan.date);
          const corrected = await this.journal.createDraftTx(
            tx,
            {
              date: plan.date,
              description: plan.corrected.description,
              notes: original.notes, // the corrected copy keeps the note of the entry it replaces
              source: 'manual',
              currency: original.currency,
              exchangeRate: dec(original.exchangeRate),
              projectId: original.projectId,
              correctsId: original.id,
              makerId: actor.id,
              note: `Correction of ${original.number}: ${plan.reason}`,
              lines: draftLinesOf(plan.corrected.lines),
            },
            ctx,
          );
          await tx.journalEntryEvent.create({
            data: { entryId: original.id, action: CORRECTION_EVENT, actorId: actor.id, note: `${reversal.number} and ${corrected.number}: ${plan.reason}` },
          });
          await this.audit.record(
            {
              actorId: actor.id,
              action: CORRECTION_AUDIT_ACTION,
              targetType: 'journal_entry',
              targetId: original.number,
              reason: plan.reason,
              details: { reversal: reversal.number, corrected: corrected.number, date: plan.date, edits: auditEditsOf(plan.changes), submitted: body.submit },
              ...client,
            },
            tx,
          );
          if (body.submit) {
            await this.journal.submitTx(tx, reversal.id, ctx);
            await this.journal.submitTx(tx, corrected.id, ctx);
          }
          return { originalId: original.id, originalNumber: original.number, reversalId: reversal.id, correctedId: corrected.id };
        }),
      );
    } catch (error) {
      // Two corrections of the same entry at the same moment: the second meets the unique index of the first. Say which one it was.
      if (isUniqueViolation(error)) throw await this.alreadyDone(entryId);
      throw error;
    }

    const [reversal, corrected] = await Promise.all([this.journal.view(actor, made.reversalId), this.journal.view(actor, made.correctedId)]);
    return { original: { id: made.originalId, number: made.originalNumber }, reversal, corrected };
  }

  // ----------------------------------------------------------------------------------------------------------------- helpers

  /** The state of the month a day falls in (no row yet = open). */
  private async periodOf(db: Db, day: string): Promise<EditPeriod> {
    const month = monthOf(day);
    const row = await db.financePeriod.findUnique({ where: { month }, select: { status: true } });
    return row ? { month, status: row.status } : null;
  }

  /** The answer for a correction that lost a race: the entry has a live corrected copy (`already_corrected`), else a live reversal. */
  private async alreadyDone(entryId: string) {
    const copy = await this.prisma.journalEntry.findFirst({ where: { correctsId: entryId, status: { not: 'rejected' } }, select: { number: true } });
    if (copy) return conflict('already_corrected', `This entry is already being corrected by ${copy.number}`, { correctedBy: copy.number });
    const reversal = await this.prisma.journalEntry.findFirst({ where: { reversalOfId: entryId, status: { not: 'rejected' } }, select: { number: true } });
    return conflict('already_reversed', `This entry already has a reversing entry${reversal ? ` (${reversal.number})` : ''}`, reversal ? { reversedBy: reversal.number } : {});
  }
}

/** The fields of an edit the rules read (the request has no other). */
function editOf(e: { description?: string | null; debit?: string; credit?: string }): Omit<LineEdit, 'lineId'> {
  return {
    ...(e.description !== undefined ? { description: e.description } : {}),
    ...(e.debit !== undefined ? { debit: e.debit } : {}),
    ...(e.credit !== undefined ? { credit: e.credit } : {}),
  };
}
