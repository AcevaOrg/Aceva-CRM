import { Inject, Injectable } from '@nestjs/common';
import type { RecordLinkInput } from '@aceva/contracts';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import type { EntryListQuery, EntryView } from './finance-views';
import type { Actor } from '../access/access.types';
import { AuditService } from '../access/audit.service';
import type { RequestInfo } from '../access/decorators';
import { PermissionService } from '../access/permission.service';
import { correctionOrderProblem } from '../analysis/rules/sheet-edit-rules';
import { StepUpService } from '../auth/step-up.service';
import { Clock } from '../common/clock';
import { isUniqueViolation, withDbRules } from '../common/db-rules';
import { dec, money, round2, sum, type Decimal } from '../common/money';
import { dayOf, dbDate, firstDayOfMonth, lastDayOfMonth, monthOf, pkDate } from '../common/pakistan-time';
import { OutboxService } from '../events/outbox.service';
import type { AccountGroup, Currency, JournalSource, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { DIRECTOR_LEVEL, labelFor, levelCovers, mayFinalizeAlone, ownerNotice, REOPENABLE_SOURCES, requiredApprovalLevel } from './approval-tier';
import { badRequest, conflict, forbidden, notFound } from './finance-errors';
import { FinanceViews } from './finance-views';
import { LedgerLinksService } from './ledger-links.service';

export type Db = Prisma.TransactionClient | PrismaService;

export interface LineDraft {
  accountId: string;
  description?: string | null;
  /** In the entry currency. */
  debit: Decimal;
  credit: Decimal;
  partyId?: string | null;
  employeeId?: string | null;
  /** The account type shown in the ledger; empty = the account's. */
  accountType?: AccountGroup | null;
  /** Internal only (reversals, transfers between currencies, revaluation): the exact PKR amount of the line. */
  baseDebit?: Decimal;
  baseCredit?: Decimal;
}

export interface DraftInput {
  date: string;
  description: string;
  /** The maker's longer note (manual entries only; entries the system creates have none). */
  notes?: string | null;
  source: JournalSource;
  sourceRef?: string | null;
  purpose?: string | null;
  currency: Currency;
  /** PKR per 1 unit of the entry currency; USD without it = the saved rate for the date. */
  exchangeRate?: Decimal | null;
  projectId?: string | null;
  reversalOfId?: string | null;
  /** Module 11: the posted original this draft is the corrected copy of (manual source only; the database refuses anything else). */
  correctsId?: string | null;
  /** The note of the `created` history event (default: none for a manual entry, "Created from <source>" for the others). */
  note?: string | null;
  makerId: string;
  lines: LineDraft[];
  /**
   * A system entry that copies or adjusts existing ledger amounts (a reversal, a USD revaluation): archived accounts and
   * PKR lines on USD accounts are accepted, because the entry mirrors what is already in the books.
   */
  mirror?: boolean;
  /** A hand-made draft may be saved before debits equal credits; it cannot be finalized until they do. */
  allowUnbalanced?: boolean;
}

export interface AuditCtx {
  actorId: string;
  ip?: string | null;
  userAgent?: string | null;
}

interface PreparedLine {
  accountId: string;
  description: string | null;
  debit: Decimal;
  credit: Decimal;
  baseDebit: Decimal;
  baseCredit: Decimal;
  partyId: string | null;
  employeeId: string | null;
  accountType: AccountGroup | null;
}

/**
 * The journal core (plan section 13). Every entry, manual or created by an invoice, bill, payment, payroll or revaluation,
 * goes through here: Draft -> submit -> Pending approval -> approve = Posted, or reject (with a reason) = Rejected.
 * Debits must equal credits (checked here, and again by the database at commit). A posted entry is never edited; it is
 * corrected by a reversing entry that follows the same approval. Every status change writes the entry history and the
 * audit log in the same transaction.
 */
@Injectable()
export class JournalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly clock: Clock,
    private readonly stepUp: StepUpService,
    private readonly permissions: PermissionService,
    private readonly views: FinanceViews,
    private readonly links: LedgerLinksService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** The manual finance workflow (see FINANCE_WORKFLOW in config/env.ts). */
  manualWorkflow(): boolean {
    return this.env.FINANCE_WORKFLOW !== 'classic';
  }

  today(): string {
    return pkDate(this.clock.now());
  }

  // --------------------------------------------------------------------------------------------------------- shared rules

  /**
   * A closed month takes no entries (the database refuses them too). A month waiting for its close approval takes none
   * either: the checklist was complete when the close was asked for, and a new entry would be stranded in a closed month
   * (security review, finding 7). The Director rejects the close to reopen it for entries (D25).
   */
  async assertOpen(db: Db, day: string): Promise<void> {
    const month = monthOf(day);
    const period = await db.financePeriod.findUnique({ where: { month }, select: { status: true } });
    if (period?.status === 'closed') throw conflict('period_closed', `${month} is closed. Ask the Director to reopen it.`);
    if (period?.status === 'closing') throw conflict('period_closing', `${month} is waiting for its close approval. New entries wait until the close is approved or rejected.`);
  }

  async stepUpAbove(db: Db): Promise<Decimal> {
    const row = await db.financeSetting.findUnique({ where: { id: 1 } });
    if (!row) throw conflict('finance_settings_missing', 'Finance settings are not set up');
    return dec(row.stepUpAbove);
  }

  /** Entries above this PKR total are reported to the Owner (view only; they do not wait for the Owner). */
  async ownerNotifyAbove(db: Db): Promise<Decimal> {
    const row = await db.financeSetting.findUnique({ where: { id: 1 } });
    if (!row) throw conflict('finance_settings_missing', 'Finance settings are not set up');
    return dec(row.ownerNotifyAbove);
  }

  /** USD rate saved for a day (PKR per 1 USD), or null. */
  async savedRate(db: Db, day: string): Promise<Decimal | null> {
    const row = await db.exchangeRate.findUnique({ where: { currency_rateDate: { currency: 'USD', rateDate: dbDate(day) } } });
    return row ? dec(row.rate) : null;
  }

  async resolveRate(db: Db, currency: Currency, day: string, given?: Decimal | null): Promise<Decimal> {
    if (currency === 'PKR') {
      if (given && !dec(given).equals(1)) throw badRequest('invalid_rate', 'A PKR entry has the rate 1');
      return dec(1);
    }
    if (given) {
      if (dec(given).lessThanOrEqualTo(0)) throw badRequest('invalid_rate', 'The rate must be more than zero');
      return dec(given).toDecimalPlaces(6);
    }
    const saved = await this.savedRate(db, day);
    if (!saved) throw badRequest('rate_missing', `No USD rate is saved for ${day}. Enter the rate on the entry or save the day's rate first.`);
    return saved;
  }

  /** Validates the lines and works out their PKR amounts. Throws a clear 400 for every problem. */
  async prepare(db: Db, input: DraftInput): Promise<{ rate: Decimal; lines: PreparedLine[]; total: Decimal; totalBase: Decimal }> {
    if (input.lines.length < 2) throw badRequest('unbalanced_entry', 'An entry needs at least two lines');
    for (const [i, l] of input.lines.entries()) {
      const d = dec(l.debit);
      const c = dec(l.credit);
      if (d.isNegative() || c.isNegative() || d.gt(0) === c.gt(0)) throw badRequest('invalid_line', `Line ${i + 1}: a line has a debit or a credit (one of them, more than zero)`);
      if (d.decimalPlaces() > 2 || c.decimalPlaces() > 2) throw badRequest('invalid_line', `Line ${i + 1}: amounts have at most 2 decimals`);
    }
    const totalDebit = sum(input.lines.map((l) => l.debit));
    const totalCredit = sum(input.lines.map((l) => l.credit));
    const balanced = totalDebit.equals(totalCredit);
    if (!balanced && !input.allowUnbalanced) {
      throw badRequest('unbalanced_entry', `Total debits (${money(totalDebit)}) must equal total credits (${money(totalCredit)})`);
    }

    const accountIds = [...new Set(input.lines.map((l) => l.accountId))];
    const accounts = await db.ledgerAccount.findMany({
      where: { id: { in: accountIds } },
      select: { id: true, code: true, archivedAt: true, currency: true, children: { where: { archivedAt: null }, select: { id: true }, take: 1 } },
    });
    const byId = new Map(accounts.map((a) => [a.id, a]));
    for (const id of accountIds) {
      const a = byId.get(id);
      if (!a) throw badRequest('unknown_account', 'An account on a line does not exist');
      if (!input.mirror && a.archivedAt) throw badRequest('account_archived', `Account ${a.code} is archived`);
      if (a.children.length) throw badRequest('header_account', `Account ${a.code} groups other accounts and takes no postings`);
      if (!input.mirror && input.currency === 'PKR' && a.currency === 'USD') {
        throw badRequest('currency_mismatch', `Account ${a.code} is a USD account: enter the entry in USD with its rate`);
      }
    }
    const partyIds = [...new Set(input.lines.map((l) => l.partyId).filter((p): p is string => !!p))];
    if (partyIds.length) {
      const found = await db.party.findMany({ where: { id: { in: partyIds } }, select: { id: true, archivedAt: true } });
      if (found.length !== partyIds.length || (!input.mirror && found.some((p) => p.archivedAt))) throw badRequest('unknown_party', 'A client or vendor on a line does not exist or is archived');
    }
    const employeeIds = [...new Set(input.lines.map((l) => l.employeeId).filter((p): p is string => !!p))];
    if (employeeIds.length) {
      const found = await db.employee.count({ where: { id: { in: employeeIds } } });
      if (found !== employeeIds.length) throw badRequest('unknown_employee', 'An employee on a line does not exist');
    }
    if (input.projectId) {
      const project = await db.financeProject.findUnique({ where: { id: input.projectId }, select: { archivedAt: true } });
      if (!project || (!input.mirror && project.archivedAt)) throw badRequest('unknown_project', 'The project does not exist or is archived');
    }

    const rate = await this.resolveRate(db, input.currency, input.date, input.exchangeRate);
    const lines: PreparedLine[] = input.lines.map((l) => ({
      accountId: l.accountId,
      description: l.description?.trim() || null,
      debit: dec(l.debit),
      credit: dec(l.credit),
      baseDebit: l.baseDebit !== undefined ? round2(l.baseDebit) : round2(dec(l.debit).times(rate)),
      baseCredit: l.baseCredit !== undefined ? round2(l.baseCredit) : round2(dec(l.credit).times(rate)),
      partyId: l.partyId ?? null,
      employeeId: l.employeeId ?? null,
      accountType: l.accountType ?? null,
    }));
    // Rounding each line to paisa can leave the PKR sides a few paisa apart: the largest line on the smaller side absorbs it.
    const bd = sum(lines.map((l) => l.baseDebit));
    const bc = sum(lines.map((l) => l.baseCredit));
    if (balanced && !bd.equals(bc)) {
      const diff = bd.minus(bc);
      const creditSide = diff.gt(0);
      const side = lines.filter((l) => (creditSide ? l.credit.gt(0) : l.debit.gt(0)));
      const target = side.reduce((m, l) => ((creditSide ? l.baseCredit : l.baseDebit).gt(creditSide ? m.baseCredit : m.baseDebit) ? l : m), side[0]);
      if (creditSide) target.baseCredit = target.baseCredit.plus(diff.abs());
      else target.baseDebit = target.baseDebit.plus(diff.abs());
      const note = `PKR rounding adjusted by ${money(diff.abs())}`;
      target.description = target.description ? `${target.description} (${note})` : note;
    }
    const totalBase = sum(lines.map((l) => l.baseDebit));
    if (totalBase.lte(0) && !input.allowUnbalanced) throw badRequest('unbalanced_entry', 'The entry total must be more than zero');
    return { rate, lines, total: totalDebit, totalBase };
  }

  // --------------------------------------------------------------------------------------------------------- write steps (inside a transaction)

  async createDraftTx(tx: Prisma.TransactionClient, input: DraftInput, ctx: AuditCtx) {
    await this.assertOpen(tx, input.date);
    const p = await this.prepare(tx, input);
    const entry = await tx.journalEntry.create({
      data: {
        entryDate: dbDate(input.date),
        description: input.description.trim(),
        notes: input.notes?.trim() || null,
        source: input.source,
        sourceRef: input.sourceRef ?? null,
        purpose: input.purpose ?? null,
        currency: input.currency,
        exchangeRate: p.rate,
        totalBase: p.totalBase,
        status: 'draft',
        projectId: input.projectId ?? null,
        reversalOfId: input.reversalOfId ?? null,
        correctsId: input.correctsId ?? null,
        makerId: input.makerId,
        createdBy: ctx.actorId,
        updatedBy: ctx.actorId,
      },
    });
    await tx.journalLine.createMany({ data: p.lines.map((l, i) => ({ entryId: entry.id, lineNo: i + 1, ...l })) });
    const createdNote = input.note?.trim() || (input.source === 'manual' ? null : `Created from ${input.source}`);
    await tx.journalEntryEvent.create({ data: { entryId: entry.id, action: 'created', actorId: ctx.actorId, note: createdNote } });
    await this.audit.record(
      { actorId: ctx.actorId, action: 'finance.entry.created', targetType: 'journal_entry', targetId: entry.number, details: { source: input.source, currency: input.currency, lines: p.lines.length }, ip: ctx.ip, userAgent: ctx.userAgent },
      tx,
    );
    return entry;
  }

  /**
   * Draft -> Pending approval, with the approval tier the amount needs stored on the entry. `from.importRef` is given only by the commit of
   * a CSV import: it goes into the event so that the whole import makes one "approval waiting" notice for each person. The entry's own
   * history, audit rows and place in the approval inbox are the same either way.
   */
  async submitTx(tx: Prisma.TransactionClient, entryId: string, ctx: AuditCtx, from?: { importRef: string }): Promise<{ id: string; number: string; requiredLevel: number | null; posted: boolean }> {
    const e = await tx.journalEntry.findUnique({
      where: { id: entryId },
      include: { lines: { include: { account: { select: { requiresOwnerApproval: true, statementRole: true } } } }, reversalOf: { select: { approvedBy: true } } },
    });
    if (!e) throw notFound('Entry');
    if (e.status !== 'draft') throw conflict('invalid_transition', 'Only a draft can be submitted');
    await this.assertOpen(tx, dayOf(e.entryDate));
    const d = sum(e.lines.map((l) => l.debit));
    const c = sum(e.lines.map((l) => l.credit));
    const bd = sum(e.lines.map((l) => l.baseDebit));
    const bc = sum(e.lines.map((l) => l.baseCredit));
    if (e.lines.length < 2 || !d.equals(c) || !bd.equals(bc) || !bd.equals(e.totalBase) || d.lte(0)) {
      throw badRequest('unbalanced_entry', 'Total debits must equal total credits');
    }
    const maker = await tx.employee.findUnique({ where: { id: e.makerId }, select: { empId: true, level: { select: { number: true } } } });
    if (maker && (await this.finalizesAlone(tx, e, ctx.actorId))) {
      await this.finalizeTx(tx, e, maker.empId, ctx);
      return { id: e.id, number: e.number, requiredLevel: null, posted: true };
    }
    const tier = requiredApprovalLevel(maker?.level.number ?? null);
    if (!tier.ok || !maker) throw conflict('no_eligible_approver', 'Nobody is senior enough to approve an entry made by its maker');
    const { count } = await tx.journalEntry.updateMany({
      where: { id: entryId, status: 'draft' },
      data: { status: 'pending_approval', submittedAt: this.clock.now(), requiredLevel: tier.level, updatedBy: ctx.actorId },
    });
    if (count === 0) throw conflict('state_changed', 'This entry changed meanwhile; reload it');
    await tx.journalEntryEvent.create({ data: { entryId, action: 'submitted', actorId: ctx.actorId, note: `Needs ${tier.label} approval (level ${tier.level})` } });
    await this.audit.record(
      { actorId: ctx.actorId, action: 'finance.entry.submitted', targetType: 'journal_entry', targetId: e.number, details: { requiredLevel: tier.level }, ip: ctx.ip, userAgent: ctx.userAgent },
      tx,
    );
    // The Owner only views: a large entry or a capital or loan entry is reported to the Owner (the audit log, the Owner reads it).
    const notice = ownerNotice(bd, await this.ownerNotifyAbove(tx), e.lines.some((l) => l.account.requiresOwnerApproval));
    if (notice) {
      await this.audit.record(
        { actorId: ctx.actorId, action: 'finance.entry.owner_notified', targetType: 'journal_entry', targetId: e.number, details: { notice }, ip: ctx.ip, userAgent: ctx.userAgent },
        tx,
      );
    }
    // The Director's "approval waiting" notice (every source, system entries too). Emp-IDs and the number only: no amounts.
    const payload = { entryNumber: e.number, source: e.source, makerEmpId: maker.empId, requiredLevel: tier.level as 1 | 2, ownerNotice: notice };
    await this.outbox.emit({ type: 'ledger.entry.submitted', actor: maker.empId, payload: from ? { ...payload, importRef: from.importRef } : payload }, tx);
    return { id: e.id, number: e.number, requiredLevel: tier.level, posted: false };
  }

  /** Whether finalizing this draft posts it at once: the maker's own, small, hand-made entry in the manual workflow. */
  async finalizesAlone(
    db: Db,
    e: { id: string; makerId: string; source: string; totalBase: Decimal; correctsId: string | null; lines: Array<{ account: { requiresOwnerApproval: boolean; statementRole: string | null } }>; reversalOf?: { approvedBy: string | null } | null },
    actorId: string,
  ): Promise<boolean> {
    if (!this.manualWorkflow() || e.makerId !== actorId) return false;
    // A corrected copy cannot post before its original's reversal: it waits for approval like that reversal does.
    if (e.correctsId && !(await db.journalEntry.findFirst({ where: { reversalOfId: e.correctsId, status: 'posted' }, select: { id: true } }))) return false;
    // An entry the Director once approved (and was opened again) goes back to the Director.
    const approvedBefore = await db.journalEntryEvent.findFirst({ where: { entryId: e.id, action: 'approved' }, select: { id: true } });
    return mayFinalizeAlone({
      source: e.source,
      totalBase: dec(e.totalBase),
      largeAbove: await this.stepUpAbove(db),
      touchesCapitalOrLoan: e.lines.some((l) => l.account.requiresOwnerApproval || l.account.statementRole === 'share_capital' || l.account.statementRole === 'loan'),
      undoesApprovedEntry: !!e.reversalOf?.approvedBy || !!approvedBefore,
    });
  }

  /** Posts a draft on the maker's own authority. The database refuses it above the large-entry amount. */
  private async finalizeTx(tx: Prisma.TransactionClient, e: { id: string; number: string; source: JournalSource; entryDate: Date }, makerEmpId: string, ctx: AuditCtx): Promise<void> {
    const now = this.clock.now();
    const { count } = await tx.journalEntry.updateMany({ where: { id: e.id, status: 'draft' }, data: { status: 'pending_approval', submittedAt: now, requiredLevel: null, updatedBy: ctx.actorId } });
    if (count === 0) throw conflict('state_changed', 'This entry changed meanwhile; reload it');
    await tx.journalEntry.update({ where: { id: e.id }, data: { status: 'posted', finalizedBy: ctx.actorId, postedAt: now } });
    await tx.journalEntryEvent.create({ data: { entryId: e.id, action: 'finalized', actorId: ctx.actorId } });
    await tx.journalEntryEvent.create({ data: { entryId: e.id, action: 'posted', actorId: ctx.actorId } });
    await this.audit.record({ actorId: ctx.actorId, action: 'finance.entry.finalized', targetType: 'journal_entry', targetId: e.number, details: { source: e.source }, ip: ctx.ip, userAgent: ctx.userAgent }, tx);
    await this.outbox.emit({ type: 'ledger.entry.posted', actor: makerEmpId, payload: { entryNumber: e.number, source: e.source, entryDate: dayOf(e.entryDate) } }, tx);
  }

  /** Creates a draft and submits it in the same transaction (invoices, bills, payments, transfers, payroll). */
  async createAndSubmitTx(tx: Prisma.TransactionClient, input: DraftInput, ctx: AuditCtx) {
    const entry = await this.createDraftTx(tx, input, ctx);
    await this.submitTx(tx, entry.id, ctx);
    return entry;
  }

  // --------------------------------------------------------------------------------------------------------- API actions

  async create(actor: Actor, dto: ManualEntryDto, client: RequestInfo): Promise<EntryView> {
    const ctx = { actorId: actor.id, ...client };
    const lines = await this.apiLines(dto.lines);
    const id = await withDbRules(() =>
      this.prisma.$transaction(async (tx) => {
        const allowUnbalanced = this.manualWorkflow() && !dto.submit;
        const entry = await this.createDraftTx(tx, { ...this.headerOf(dto), source: 'manual', makerId: actor.id, lines, allowUnbalanced }, ctx);
        for (const link of dto.links ?? []) await this.links.linkTx(tx, actor.id, { id: entry.id, number: entry.number, entryDate: dto.date }, link, dto.confirmDuplicate === true, client);
        if (dto.submit) await this.submitTx(tx, entry.id, ctx);
        return entry.id;
      }),
    );
    return this.view(actor, id);
  }

  /** Links a record to an entry in any state (posted entries too): a reference, never a change to the books. */
  async addLink(actor: Actor, id: string, dto: RecordLinkInput & { confirmDuplicate?: boolean }, client: RequestInfo): Promise<EntryView> {
    await this.prisma.$transaction(async (tx) => {
      const e = await tx.journalEntry.findFirst({ where: { id, status: { not: 'rejected' } }, select: { id: true, number: true, entryDate: true } });
      if (!e) throw notFound('Entry');
      await this.links.linkTx(tx, actor.id, { id: e.id, number: e.number, entryDate: dayOf(e.entryDate) }, { type: dto.type, id: dto.id }, dto.confirmDuplicate === true, client);
    });
    return this.view(actor, id);
  }

  async removeLink(actor: Actor, id: string, linkId: string, client: RequestInfo): Promise<EntryView> {
    await this.links.unlink(actor, id, linkId, client);
    return this.view(actor, id);
  }

  /**
   * Deletes a draft. The row and its number are kept as a hidden, rejected entry, so nothing disappears from the audit trail;
   * its links are dropped, so the records it was for can be entered again.
   */
  async removeDraft(actor: Actor, id: string, client: RequestInfo): Promise<{ deleted: true }> {
    await withDbRules(() =>
      this.prisma.$transaction(async (tx) => {
        const e = await tx.journalEntry.findUnique({ where: { id } });
        if (!e || e.removedAt) throw notFound('Entry');
        if (e.status !== 'draft') throw conflict('invalid_transition', 'Only a draft can be deleted; a posted entry is reversed instead');
        if (e.makerId !== actor.id) throw forbidden('not_maker', 'Only the person who made this draft can delete it');
        await this.removeTx(tx, actor, e, client);
      }),
    );
    return { deleted: true };
  }

  /** Turns a draft into the hidden, rejected entry that a deleted entry is. */
  private async removeTx(tx: Prisma.TransactionClient, actor: Actor, e: { id: string; number: string; entryDate: Date }, client: RequestInfo, reason?: string): Promise<void> {
    await this.assertOpen(tx, dayOf(e.entryDate));
    await tx.journalEntryLink.deleteMany({ where: { entryId: e.id } });
    const { count } = await tx.journalEntry.updateMany({
      where: { id: e.id, status: 'draft' },
      data: { status: 'rejected', removedAt: this.clock.now(), removedBy: actor.id, rejectedBy: actor.id, rejectedReason: reason ? `Deleted: ${reason}` : 'Draft deleted', updatedBy: actor.id },
    });
    if (count === 0) throw conflict('state_changed', 'This entry changed meanwhile; reload it');
    await tx.journalEntryEvent.create({ data: { entryId: e.id, action: 'deleted', actorId: actor.id, note: reason ?? null } });
    await this.audit.record({ actorId: actor.id, action: reason ? 'finance.entry.deleted' : 'finance.entry.draft_deleted', targetType: 'journal_entry', targetId: e.number, reason, ...client }, tx);
  }

  /**
   * Manual workflow: whoever holds the Finance duty (the route checks it) opens a finalized (or waiting) hand-made entry again,
   * so it can be changed. It becomes a draft: out of the books until it is finalized again. The figures it had are kept in its
   * history. When someone other than its maker opens it, they become its maker (so the rule that nobody approves their own
   * entry keeps holding), and the first maker stays in the history and the audit log.
   */
  async reopen(actor: Actor, id: string, reason: string, client: RequestInfo): Promise<EntryView> {
    await withDbRules(() => this.prisma.$transaction(async (tx) => void (await this.reopenTx(tx, actor, id, reason.trim(), client, { makerOnly: false }))));
    return this.view(actor, id);
  }

  /** Deletes a finalized (or waiting) entry: opened again and removed in one step, so it is never left half done. Its maker only. */
  async removeEntry(actor: Actor, id: string, reason: string, client: RequestInfo): Promise<{ deleted: true }> {
    await withDbRules(() =>
      this.prisma.$transaction(async (tx) => {
        const e = await this.reopenTx(tx, actor, id, reason.trim(), client, { makerOnly: true });
        await this.removeTx(tx, actor, e, client, reason.trim());
      }),
    );
    return { deleted: true };
  }

  private async reopenTx(tx: Prisma.TransactionClient, actor: Actor, id: string, reason: string, client: RequestInfo, opts: { makerOnly: boolean }) {
    const e = await tx.journalEntry.findUnique({
      where: { id },
      include: {
        lines: { orderBy: { lineNo: 'asc' }, include: { account: { select: { code: true, name: true } } } },
        reversedBy: { where: { status: { not: 'rejected' } }, take: 1, select: { number: true } },
      },
    });
    if (!e || e.removedAt) throw notFound('Entry');
    if (e.status !== 'posted' && e.status !== 'pending_approval') throw conflict('invalid_transition', 'Only a finalized entry, or one waiting for approval, can be opened again');
    if (opts.makerOnly && e.makerId !== actor.id) throw forbidden('not_maker', 'Only the person who made this entry can delete it');
    if (!this.manualWorkflow() || !REOPENABLE_SOURCES.includes(e.source)) throw conflict('invalid_transition', 'An entry created by the system cannot be changed by hand; reverse it instead');
    if (e.reversedBy.length > 0) throw conflict('already_reversed', `${e.reversedBy[0].number} reverses this entry; delete that one first`);
    if (e.reversalOfId) {
      const copy = await tx.journalEntry.findFirst({ where: { correctsId: e.reversalOfId, status: { not: 'rejected' } }, select: { number: true } });
      if (copy) throw conflict('already_corrected', `This reversal cancels the entry that was already corrected by ${copy.number}`, { correctedBy: copy.number });
    }
    await this.assertOpen(tx, dayOf(e.entryDate));
    if (await tx.bankStatementLine.count({ where: { matchedLineId: { in: e.lines.map((l) => l.id) } } })) {
      throw conflict('entry_matched', 'This entry is matched to a bank statement line; unmatch it first');
    }

    const was = e.lines.map((l) => `${l.account.code} ${l.account.name} ${dec(l.debit).gt(0) ? `Dr ${money(l.debit)}` : `Cr ${money(l.credit)}`}`).join(', ');
    // Someone else's entry: the person who opens it becomes its maker. The first maker is named in the history and the audit log.
    const takenFrom = e.makerId === actor.id ? null : await tx.employee.findUnique({ where: { id: e.makerId }, select: { empId: true, fullName: true } });
    const madeBy = takenFrom ? ` Made by ${takenFrom.fullName} (${takenFrom.empId}); the person who opened it is now its maker.` : '';
    const note = `${reason}.${madeBy} It was: ${dayOf(e.entryDate)}, ${e.description}, ${e.currency}: ${was}`.slice(0, 2000);
    const { count } = await tx.journalEntry.updateMany({
      where: { id, status: e.status },
      data: { status: 'draft', finalizedBy: null, approvedBy: null, postedAt: null, submittedAt: null, requiredLevel: null, makerId: actor.id, updatedBy: actor.id },
    });
    if (count === 0) throw conflict('state_changed', 'This entry changed meanwhile; reload it');
    await tx.journalEntryEvent.create({ data: { entryId: id, action: 'reopened', actorId: actor.id, note } });
    // No amounts in the audit log: what the entry said is in its own history.
    await this.audit.record(
      { actorId: actor.id, action: 'finance.entry.reopened', targetType: 'journal_entry', targetId: e.number, reason, details: { was: e.status, ...(takenFrom ? { madeBy: takenFrom.empId } : {}) }, ...client },
      tx,
    );
    return e;
  }

  async update(actor: Actor, id: string, dto: Omit<ManualEntryDto, 'submit'>, client: RequestInfo): Promise<EntryView> {
    const lines = await this.apiLines(dto.lines);
    await withDbRules(() =>
      this.prisma.$transaction(async (tx) => {
        const e = await tx.journalEntry.findUnique({ where: { id } });
        if (!e) throw notFound('Entry');
        if (e.status !== 'draft') throw conflict('invalid_transition', 'Only a draft can be edited; a posted entry is reversed instead');
        if (e.makerId !== actor.id) throw forbidden('not_maker', 'Only the person who made this draft can change it');
        if (e.source !== 'manual') throw conflict('invalid_transition', 'An entry created by the system cannot be edited by hand');
        await this.assertOpen(tx, dayOf(e.entryDate));
        const header = this.headerOf(dto);
        await this.assertOpen(tx, header.date);
        const p = await this.prepare(tx, { ...header, source: 'manual', makerId: e.makerId, lines, allowUnbalanced: this.manualWorkflow() });
        await tx.journalLine.deleteMany({ where: { entryId: id } });
        const { count } = await tx.journalEntry.updateMany({
          where: { id, status: 'draft' },
          data: {
            entryDate: dbDate(header.date),
            description: header.description,
            notes: header.notes,
            currency: header.currency,
            exchangeRate: p.rate,
            totalBase: p.totalBase,
            projectId: header.projectId,
            updatedBy: actor.id,
          },
        });
        if (count === 0) throw conflict('state_changed', 'This entry changed meanwhile; reload it');
        await tx.journalLine.createMany({ data: p.lines.map((l, i) => ({ entryId: id, lineNo: i + 1, ...l })) });
        await tx.journalEntryEvent.create({ data: { entryId: id, action: 'edited', actorId: actor.id } });
        await this.audit.record({ actorId: actor.id, action: 'finance.entry.updated', targetType: 'journal_entry', targetId: e.number, details: { lines: p.lines.length }, ...client }, tx);
      }),
    );
    return this.view(actor, id);
  }

  async submit(actor: Actor, id: string, client: RequestInfo): Promise<EntryView> {
    await withDbRules(() =>
      this.prisma.$transaction(async (tx) => {
        const e = await tx.journalEntry.findUnique({ where: { id }, select: { makerId: true } });
        if (!e) throw notFound('Entry');
        if (e.makerId !== actor.id) throw forbidden('not_maker', 'Only the person who made this draft can submit it');
        await this.submitTx(tx, id, { actorId: actor.id, ...client });
      }),
    );
    return this.view(actor, id);
  }

  /** Approve = Posted (plan: "Once approved it is Posted to the ledger"). */
  async approve(actor: Actor, id: string, note: string | undefined, sessionId: string | null, client: RequestInfo): Promise<EntryView> {
    const e = await this.prisma.journalEntry.findUnique({ where: { id } });
    if (!e) throw notFound('Entry');
    if (e.status !== 'pending_approval') throw conflict('invalid_transition', 'Only an entry waiting for approval can be approved');
    await this.assertMayDecide(actor, e, 'approve', client);
    await this.assertCorrectionOrder(e.correctsId);
    await this.assertOpen(this.prisma, dayOf(e.entryDate));
    if (dec(e.totalBase).gt(await this.stepUpAbove(this.prisma))) {
      // Plan section 16: posting large entries asks for the password (and code) again.
      await this.stepUp.require(actor, sessionId, 'finance.entry.approve', { type: 'journal_entry', id: e.number }, client);
    }
    await withDbRules(() =>
      this.prisma.$transaction(async (tx) => {
        const now = this.clock.now();
        const { count } = await tx.journalEntry.updateMany({
          where: { id, status: 'pending_approval' },
          data: { status: 'posted', approvedBy: actor.id, postedAt: now, updatedBy: actor.id },
        });
        if (count === 0) throw conflict('state_changed', 'This entry was already decided');
        await tx.journalEntryEvent.create({ data: { entryId: id, action: 'approved', actorId: actor.id, note: note?.trim() || null } });
        await tx.journalEntryEvent.create({ data: { entryId: id, action: 'posted', actorId: actor.id } });
        await this.audit.record(
          { actorId: actor.id, action: 'finance.entry.approved', targetType: 'journal_entry', targetId: e.number, details: { requiredLevel: e.requiredLevel, approverLevel: actor.levelNumber, source: e.source }, ...client },
          tx,
        );
        await this.outbox.emit({ type: 'ledger.entry.posted', actor: actor.empId, payload: { entryNumber: e.number, source: e.source, entryDate: dayOf(e.entryDate) } }, tx);
      }),
    );
    return this.view(actor, id);
  }

  async reject(actor: Actor, id: string, reason: string, client: RequestInfo): Promise<EntryView> {
    const e = await this.prisma.journalEntry.findUnique({ where: { id } });
    if (!e) throw notFound('Entry');
    if (e.status !== 'pending_approval') throw conflict('invalid_transition', 'Only an entry waiting for approval can be rejected');
    await this.assertMayDecide(actor, e, 'reject', client);
    await withDbRules(() =>
      this.prisma.$transaction(async (tx) => {
        const { count } = await tx.journalEntry.updateMany({
          where: { id, status: 'pending_approval' },
          data: { status: 'rejected', rejectedBy: actor.id, rejectedReason: reason.trim(), updatedBy: actor.id },
        });
        if (count === 0) throw conflict('state_changed', 'This entry was already decided');
        await tx.journalEntryEvent.create({ data: { entryId: id, action: 'rejected', actorId: actor.id, note: reason.trim() } });
        await this.audit.record({ actorId: actor.id, action: 'finance.entry.rejected', targetType: 'journal_entry', targetId: e.number, reason: reason.trim(), details: { requiredLevel: e.requiredLevel }, ...client }, tx);
      }),
    );
    return this.view(actor, id);
  }

  /** A posted entry is corrected by a reversing DRAFT (lines swapped) that then follows the normal approval. Once per entry. */
  async reverse(actor: Actor, id: string, reason: string, date: string | undefined, client: RequestInfo): Promise<EntryView> {
    const ctx = { actorId: actor.id, ...client };
    const reversalId = await withDbRules(async () => {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const draft = await this.reverseTx(tx, ctx, id, reason, date);
          await tx.journalEntryEvent.create({ data: { entryId: id, action: 'reversal_created', actorId: actor.id, note: `${draft.number}: ${reason.trim()}` } });
          await this.audit.record({ actorId: actor.id, action: 'finance.entry.reversal_created', targetType: 'journal_entry', targetId: draft.originalNumber, reason: reason.trim(), details: { reversal: draft.number }, ...client }, tx);
          return draft.id;
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw conflict('already_reversed', 'This entry already has a reversing entry');
        throw error;
      }
    });
    return this.view(actor, reversalId);
  }

  /**
   * The core of a reversal, inside the caller's transaction: the entry must be posted and have no reversal that is not rejected
   * (404, 409 `invalid_transition`, 409 `already_reversed`), and, when it is itself a reversal, the entry it cancels must have no live
   * corrected copy (409 `already_corrected`, naming the copy); then the reversing DRAFT is created (the lines swapped, the original PKR
   * amounts kept, the original currency, rate and project), dated `date` (default today), made by `ctx.actorId`. The draft's own history
   * and audit rows are written by `createDraftTx`. The note on the ORIGINAL entry is the caller's: `reverse()` writes
   * `reversal_created`, a spreadsheet correction (Module 11) writes `correction_created` and makes its corrected copy in the same
   * transaction.
   */
  async reverseTx(tx: Prisma.TransactionClient, ctx: AuditCtx, id: string, reason: string, date?: string): Promise<{ id: string; number: string; originalNumber: string }> {
    const e = await tx.journalEntry.findUnique({ where: { id }, include: { lines: { orderBy: { lineNo: 'asc' } }, reversedBy: { where: { status: { not: 'rejected' } }, take: 1, select: { id: true } } } });
    if (!e) throw notFound('Entry');
    if (e.status !== 'posted') throw conflict('invalid_transition', 'Only a posted entry can be reversed');
    if (e.reversedBy.length > 0) throw conflict('already_reversed', 'This entry already has a reversing entry');
    if (e.reversalOfId) {
      // Module 11: the entry this reversal cancels was corrected (a live corrected copy points at it). Reversing the reversal would
      // bring the original back next to its corrected copy, and the books would count the event twice.
      const copy = await tx.journalEntry.findFirst({ where: { correctsId: e.reversalOfId, status: { not: 'rejected' } }, select: { number: true } });
      if (copy) throw conflict('already_corrected', `This reversal cancels the entry that was already corrected by ${copy.number}; enter a new entry instead`, { correctedBy: copy.number });
    }
    const day = date ?? this.today();
    const draft = await this.createDraftTx(
      tx,
      {
        date: day,
        description: `Reversal of ${e.number}: ${reason.trim()}`.slice(0, 300),
        source: 'reversal',
        currency: e.currency,
        exchangeRate: dec(e.exchangeRate),
        projectId: e.projectId,
        reversalOfId: e.id,
        makerId: ctx.actorId,
        mirror: true,
        lines: e.lines.map((l) => ({
          accountId: l.accountId,
          description: l.description,
          debit: dec(l.credit),
          credit: dec(l.debit),
          baseDebit: dec(l.baseCredit),
          baseCredit: dec(l.baseDebit),
          partyId: l.partyId,
          employeeId: l.employeeId,
        })),
      },
      ctx,
    );
    return { id: draft.id, number: draft.number, originalNumber: e.number };
  }

  /**
   * Module 11: a corrected copy (an entry with `correctsId`) cannot post before the reversal of the entry it corrects has posted, or the
   * books would count the entry twice. 409 `correction_needs_reversal`, naming the reversal to approve first (`waitsFor`). Any other
   * entry passes. The database trigger `journal_entries_correction_order` is the backstop of this check.
   */
  private async assertCorrectionOrder(correctsId: string | null): Promise<void> {
    if (!correctsId) return;
    const [original, reversal] = await Promise.all([
      this.prisma.journalEntry.findUnique({ where: { id: correctsId }, select: { number: true } }),
      this.prisma.journalEntry.findFirst({ where: { reversalOfId: correctsId, status: { not: 'rejected' } }, select: { number: true, status: true } }),
    ]);
    const problem = correctionOrderProblem({ correctsId, correctsNumber: original?.number ?? null }, reversal);
    if (problem) throw conflict(problem.code, problem.message, { waitsFor: problem.waitsForNumber });
  }

  private async assertMayDecide(actor: Actor, e: { id: string; makerId: string; number: string; requiredLevel: number | null }, what: 'approve' | 'reject', client: RequestInfo): Promise<void> {
    const deny = async (reason: string, err: Error): Promise<never> => {
      await this.audit.record({ actorId: actor.id, action: 'access.denied', targetType: 'journal_entry', targetId: e.number, outcome: 'denied', reason, details: { attempted: what }, ...client });
      throw err;
    };
    if (e.makerId === actor.id) await deny('self_approval', forbidden('self_approval', 'You made this entry; a different person decides it'));
    // The approver depends on the maker alone and is stored at submit: the Director, or the Owner for an entry the Director made.
    const required = e.requiredLevel ?? DIRECTOR_LEVEL;
    if (!levelCovers(actor.levelNumber, required)) {
      await deny('approval_limit', forbidden('approval_limit', `This entry needs ${labelFor(required)} approval`));
    }
  }

  // --------------------------------------------------------------------------------------------------------- reads

  async list(actor: Actor, q: EntryListQuery) {
    const where: Prisma.JournalEntryWhereInput = {};
    // Deleted drafts are kept for the record and never listed.
    const and: Prisma.JournalEntryWhereInput[] = [{ removedAt: null }];
    if (q.from) and.push({ entryDate: { gte: dbDate(q.from) } });
    if (q.to) and.push({ entryDate: { lte: dbDate(q.to) } });
    if (q.accountType) {
      and.push({ lines: { some: { OR: [{ accountType: q.accountType }, { accountType: null, account: { group: q.accountType } }] } } });
    }
    if (q.status && q.status !== 'all') {
      if (q.status === 'reversed') and.push({ status: 'posted', reversedBy: { some: { status: 'posted' } } });
      else if (q.status === 'posted') and.push({ status: 'posted', NOT: { reversedBy: { some: { status: 'posted' } } } });
      else and.push({ status: q.status });
    }
    if (q.month) and.push({ entryDate: { gte: dbDate(firstDayOfMonth(q.month)), lte: dbDate(lastDayOfMonth(q.month)) } });
    if (q.source && q.source !== 'all') and.push({ source: q.source });
    if (q.accountId) and.push({ lines: { some: { accountId: q.accountId } } });
    if (q.partyId) and.push({ lines: { some: { partyId: q.partyId } } });
    if (q.projectId) and.push({ projectId: q.projectId });
    if (q.q) {
      const like = { contains: q.q, mode: 'insensitive' as const };
      and.push({ OR: [{ number: like }, { description: like }, { notes: like }, { lines: { some: { OR: [{ description: like }, { account: { name: like } }, { account: { code: like } }] } } }] });
    }
    if (q.awaitingMe === 'true') {
      const canApprove = await this.permissions.can(actor.id, 'finance.entry_approve');
      if (!canApprove) return { items: [], total: 0, page: q.page, pageSize: q.pageSize };
      // The same rule as levelCovers (D26): exactly the actor's level.
      and.push({ status: 'pending_approval', makerId: { not: actor.id }, requiredLevel: actor.levelNumber });
    }
    if (and.length) where.AND = and;
    const [total, rows] = await Promise.all([
      this.prisma.journalEntry.count({ where }),
      this.prisma.journalEntry.findMany({ where, orderBy: [{ entryDate: 'desc' }, { number: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize, select: { id: true } }),
    ]);
    const items = await this.views.entries(actor, rows.map((r) => r.id));
    return { items, total, page: q.page, pageSize: q.pageSize };
  }

  async view(actor: Actor, id: string): Promise<EntryView> {
    const [v] = await this.views.entries(actor, [id]);
    if (!v) throw notFound('Entry');
    return v;
  }

  // --------------------------------------------------------------------------------------------------------- helpers

  private headerOf(dto: Omit<ManualEntryDto, 'submit'>) {
    return {
      date: dto.date,
      description: dto.description.trim(),
      notes: dto.notes?.trim() || null,
      currency: dto.currency,
      exchangeRate: dto.exchangeRate ? dec(dto.exchangeRate) : null,
      projectId: dto.projectId ?? null,
    };
  }

  /** API lines use Emp-IDs; the ledger stores the employee UUID. */
  private async apiLines(lines: ManualEntryDto['lines']): Promise<LineDraft[]> {
    const empIds = [...new Set(lines.map((l) => l.empId).filter((x): x is string => !!x))];
    const employees = empIds.length ? await this.prisma.employee.findMany({ where: { empId: { in: empIds } }, select: { id: true, empId: true } }) : [];
    const byEmp = new Map(employees.map((e) => [e.empId, e.id]));
    return lines.map((l) => {
      if (l.empId && !byEmp.has(l.empId)) throw badRequest('unknown_employee', `Employee ${l.empId} does not exist`);
      return {
        accountId: l.accountId,
        description: l.description ?? null,
        debit: dec(l.debit ?? 0),
        credit: dec(l.credit ?? 0),
        partyId: l.partyId ?? null,
        employeeId: l.empId ? byEmp.get(l.empId)! : null,
        accountType: l.accountType ?? null,
      };
    });
  }
}

export interface ManualEntryDto {
  date: string;
  description: string;
  notes?: string;
  projectId?: string;
  currency: Currency;
  exchangeRate?: string;
  lines: Array<{ accountId: string; description?: string; debit?: string; credit?: string; partyId?: string; empId?: string; accountType?: AccountGroup }>;
  submit?: boolean;
  links?: RecordLinkInput[];
  confirmDuplicate?: boolean;
}


