import { Injectable } from '@nestjs/common';
import {
  computeFinanceStatement,
  FINANCE_STATEMENT_SECTIONS,
  FINANCE_STATEMENT_TITLES,
  type CreateFinanceStatementInput,
  type FinanceInsightsBucket,
  type FinanceInsightsView,
  type FinanceInsightsViewKind,
  type FinanceStatementLineInput,
  type FinanceStatementReferenceView,
  type FinanceStatementSummaryView,
  type FinanceStatementType,
  type FinanceStatementView,
  type UpdateFinanceStatementInput,
} from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { AuditService } from '../access/audit.service';
import type { RequestInfo } from '../access/decorators';
import { Clock } from '../common/clock';
import { isUniqueViolation } from '../common/db-rules';
import { dec, money, ZERO } from '../common/money';
import { dayOf, dbDate, firstDayOfMonth, lastDayOfMonth, monthOf, pkDate } from '../common/pakistan-time';
import { badRequest, conflict, notFound } from '../finance/finance-errors';
import { LedgerQueryService, naturalSign } from '../finance/ledger-query.service';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

type Tx = Prisma.TransactionClient;

const AUDIT_TARGET = 'finance_statement';
/** At most this many posted lines are listed beside a statement; a longer period says so. */
const MAX_REFERENCE_LINES = 1000;

const include = { lines: { orderBy: { position: 'asc' }, include: { account: { select: { code: true } } } } } as const satisfies Prisma.FinanceStatementInclude;
type Row = Prisma.FinanceStatementGetPayload<{ include: typeof include }>;

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 'YYYY-MM' moved by n months. */
function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

const monthLabel = (month: string) => `${MONTH_NAMES[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`;

/** The periods the insights show, oldest first: the last 12 months, 8 quarters or 5 finance years up to today. */
export function insightPeriods(view: FinanceInsightsViewKind, today: string, yearStartMonth: number): Array<{ key: string; label: string; from: string; to: string }> {
  const current = monthOf(today);
  const size = view === 'month' ? 1 : view === 'quarter' ? 3 : 12;
  const count = view === 'month' ? 12 : view === 'quarter' ? 8 : 5;
  // Months since the start of the current finance year, so quarters and years follow it.
  const intoYear = (Number(current.slice(5)) - yearStartMonth + 12) % 12;
  const currentStart = view === 'month' ? current : shiftMonth(current, -(intoYear % size));
  return Array.from({ length: count }, (_, i) => {
    const start = shiftMonth(currentStart, -size * (count - 1 - i));
    const end = shiftMonth(start, size - 1);
    const label = view === 'month' ? monthLabel(start) : size === 12 && yearStartMonth === 1 ? start.slice(0, 4) : `${monthLabel(start)} to ${monthLabel(end)}`;
    return { key: start, label, from: firstDayOfMonth(start), to: lastDayOfMonth(end) };
  });
}

/**
 * The statements of one type that make up a period: the one for exactly this period, else those inside it that do not overlap
 * each other (three monthly statements make a quarter). `partial` says they leave part of the period uncovered.
 */
export function statementsFor<T extends { from: string; to: string }>(statements: T[], period: { from: string; to: string }): { used: T[]; partial: boolean } {
  const exact = statements.find((s) => s.from === period.from && s.to === period.to);
  if (exact) return { used: [exact], partial: false };
  const inside = statements.filter((s) => s.from >= period.from && s.to <= period.to).sort((a, b) => a.from.localeCompare(b.from) || b.to.localeCompare(a.to));
  const used: T[] = [];
  let covered = 0;
  const days = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000) + 1;
  for (const s of inside) {
    if (used.length && s.from <= used[used.length - 1].to) continue;
    used.push(s);
    covered += days(s.from, s.to);
  }
  return { used, partial: used.length > 0 && covered < days(period.from, period.to) };
}

/**
 * The statements the finance person prepares by hand (docs/FINANCE-MODULE.md). Nothing here chooses or classifies a figure:
 * a statement holds exactly the lines entered, and the totals are added up by the shared `computeFinanceStatement`. The
 * general ledger is only read, to show beside the statement. Nothing here writes to the books.
 */
@Injectable()
export class FinanceStatementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerQueryService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  // ------------------------------------------------------------------------------------------------ reads

  private async empIds(ids: Array<string | null>): Promise<Map<string, string>> {
    const wanted = [...new Set(ids.filter((x): x is string => !!x))];
    const found = wanted.length ? await this.prisma.employee.findMany({ where: { id: { in: wanted } }, select: { id: true, empId: true } }) : [];
    return new Map(found.map((e) => [e.id, e.empId]));
  }

  private summary(r: Row, emp: Map<string, string>): FinanceStatementSummaryView {
    const type = r.type as FinanceStatementType;
    return {
      id: r.id,
      type,
      title: r.title,
      from: dayOf(r.periodFrom),
      to: dayOf(r.periodTo),
      status: r.status as 'draft' | 'final',
      totals: computeFinanceStatement(type, r.lines.map((l) => ({ section: l.section, amount: money(l.amount) }))),
      updatedByEmpId: emp.get(r.updatedBy) ?? null,
      updatedAt: r.updatedAt.toISOString(),
      finalizedByEmpId: r.finalizedBy ? (emp.get(r.finalizedBy) ?? null) : null,
      finalizedAt: r.finalizedAt?.toISOString() ?? null,
    };
  }

  async list(type?: FinanceStatementType): Promise<FinanceStatementSummaryView[]> {
    const rows = await this.prisma.financeStatement.findMany({ where: { removedAt: null, ...(type ? { type } : {}) }, include, orderBy: [{ periodTo: 'desc' }, { updatedAt: 'desc' }] });
    const emp = await this.empIds(rows.flatMap((r) => [r.updatedBy, r.finalizedBy]));
    return rows.map((r) => this.summary(r, emp));
  }

  async get(id: string): Promise<FinanceStatementView> {
    const r = await this.prisma.financeStatement.findFirst({ where: { id, removedAt: null }, include });
    if (!r) throw notFound('Statement');
    const lineIds = r.lines.map((l) => l.journalLineId).filter((x): x is string => !!x);
    const [journalLines, history] = await Promise.all([
      lineIds.length ? this.prisma.journalLine.findMany({ where: { id: { in: lineIds } }, select: { id: true, entry: { select: { number: true } } } }) : Promise.resolve([]),
      this.prisma.auditLog.findMany({ where: { targetType: AUDIT_TARGET, targetId: id }, orderBy: { occurredAt: 'asc' }, select: { occurredAt: true, action: true, actorId: true, reason: true } }),
    ]);
    const entryOf = new Map(journalLines.map((l) => [l.id, l.entry.number]));
    const emp = await this.empIds([r.createdBy, r.updatedBy, r.finalizedBy, ...history.map((h) => h.actorId)]);
    return {
      ...this.summary(r, emp),
      notes: r.notes,
      version: r.version,
      createdByEmpId: emp.get(r.createdBy) ?? null,
      createdAt: r.createdAt.toISOString(),
      lines: r.lines.map((l) => ({
        id: l.id,
        section: l.section,
        title: l.title,
        amount: money(l.amount),
        note: l.note,
        accountId: l.accountId,
        accountCode: l.account?.code ?? null,
        journalLineId: l.journalLineId,
        entryNumber: l.journalLineId ? (entryOf.get(l.journalLineId) ?? null) : null,
      })),
      history: history.map((h) => ({ at: h.occurredAt.toISOString(), action: h.action.slice(h.action.lastIndexOf('.') + 1), byEmpId: h.actorId ? (emp.get(h.actorId) ?? null) : null, note: h.reason })),
    };
  }

  /** What the general ledger holds for a period: each account's movement and closing balance, and the posted lines. */
  async reference(from: string, to: string): Promise<FinanceStatementReferenceView> {
    if (to < from) throw badRequest('invalid_range', 'The period cannot end before it starts');
    const [accounts, period, closing, lines] = await Promise.all([
      this.prisma.ledgerAccount.findMany({ orderBy: { code: 'asc' }, select: { id: true, code: true, name: true, group: true, archivedAt: true } }),
      this.ledger.balances({ from, to }),
      this.ledger.balances({ to }),
      this.prisma.journalLine.findMany({
        where: { entry: { status: 'posted', entryDate: { gte: dbDate(from), lte: dbDate(to) } } },
        include: { entry: { select: { id: true, number: true, entryDate: true, description: true } }, account: { select: { code: true, name: true } } },
        orderBy: [{ entry: { entryDate: 'asc' } }, { entry: { number: 'asc' } }, { lineNo: 'asc' }],
        take: MAX_REFERENCE_LINES + 1,
      }),
    ]);
    return {
      from,
      to,
      accounts: accounts
        .filter((a) => !a.archivedAt || closing.has(a.id))
        .map((a) => {
          const p = period.get(a.id);
          const c = closing.get(a.id);
          const sign = naturalSign(a.group);
          const debit = p?.baseDebit ?? ZERO;
          const credit = p?.baseCredit ?? ZERO;
          return {
            accountId: a.id,
            code: a.code,
            name: a.name,
            group: a.group,
            debit: money(debit),
            credit: money(credit),
            movement: money(debit.minus(credit).times(sign)),
            balance: money((c ? c.baseDebit.minus(c.baseCredit) : ZERO).times(sign)),
          };
        }),
      lines: lines.slice(0, MAX_REFERENCE_LINES).map((l) => ({
        journalLineId: l.id,
        entryId: l.entry.id,
        entryNumber: l.entry.number,
        date: dayOf(l.entry.entryDate),
        description: l.description ?? l.entry.description,
        accountId: l.accountId,
        accountCode: l.account.code,
        accountName: l.account.name,
        debit: money(l.baseDebit),
        credit: money(l.baseCredit),
      })),
      truncated: lines.length > MAX_REFERENCE_LINES,
    };
  }

  /** Figures for the insights screen, from FINAL statements only. */
  async insights(view: FinanceInsightsViewKind = 'month'): Promise<FinanceInsightsView> {
    const [all, setting] = await Promise.all([this.list(), this.prisma.financeSetting.findUnique({ where: { id: 1 } })]);
    const finals = all.filter((s) => s.status === 'final');
    const ofType = (type: FinanceStatementType) => finals.filter((s) => s.type === type);
    const sum = (list: FinanceStatementSummaryView[], pick: (s: FinanceStatementSummaryView) => string) => money(list.reduce((t, s) => t.plus(pick(s)), ZERO));
    const latestIn = (list: FinanceStatementSummaryView[], period: { from: string; to: string }) =>
      list.filter((s) => s.to >= period.from && s.to <= period.to).sort((a, b) => b.to.localeCompare(a.to) || b.updatedAt.localeCompare(a.updatedAt))[0];
    const buckets = insightPeriods(view, pkDate(this.clock.now()), setting?.financeYearStartMonth ?? 7).map((period): FinanceInsightsBucket => {
      const partial: string[] = [];
      const flow = (type: FinanceStatementType) => {
        const found = statementsFor(ofType(type), period);
        if (found.partial) partial.push(FINANCE_STATEMENT_TITLES[type]);
        return found.used;
      };
      const income = flow('income');
      const cash = flow('cash-flow');
      const sheet = latestIn(ofType('balance-sheet'), period);
      const equity = latestIn(ofType('equity'), period);
      return {
        ...period,
        income: income.length
          ? { revenue: sum(income, (s) => s.totals.groups.revenue), expenses: sum(income, (s) => s.totals.groups.expenses), netProfit: sum(income, (s) => s.totals.results.netProfit) }
          : null,
        cashFlow: cash.length
          ? { inflows: sum(cash, (s) => s.totals.groups.inflows), outflows: sum(cash, (s) => s.totals.groups.outflows), netCashFlow: sum(cash, (s) => s.totals.results.netCashFlow) }
          : null,
        position: sheet
          ? { assets: sheet.totals.groups.assets, liabilities: sheet.totals.groups.liabilities, equity: sheet.totals.groups.equity, asOf: sheet.to, balanced: sheet.totals.balanced === true }
          : null,
        equity: equity ? { closingEquity: equity.totals.results.closingEquity, asOf: equity.to } : null,
        partial,
      };
    });
    return { view, buckets, finalStatements: finals.length, draftStatements: all.length - finals.length };
  }

  // ------------------------------------------------------------------------------------------------ changes

  /** Every line sits in a section of its statement, and points only at an account and a posted ledger line that exist. */
  private async checkLines(tx: Tx, type: FinanceStatementType, lines: FinanceStatementLineInput[]) {
    const sections = new Set(FINANCE_STATEMENT_SECTIONS[type].map((s) => s.key));
    const unknown = lines.find((l) => !sections.has(l.section));
    if (unknown) throw badRequest('unknown_section', `"${unknown.section}" is not a section of the ${FINANCE_STATEMENT_TITLES[type]}`);
    const accountIds = [...new Set(lines.map((l) => l.accountId).filter((x): x is string => !!x))];
    if (accountIds.length && (await tx.ledgerAccount.count({ where: { id: { in: accountIds } } })) !== accountIds.length) throw badRequest('unknown_account', 'An account in this statement does not exist');
    const journalLineIds = [...new Set(lines.map((l) => l.journalLineId).filter((x): x is string => !!x))];
    if (journalLineIds.length && (await tx.journalLine.count({ where: { id: { in: journalLineIds }, entry: { status: 'posted' } } })) !== journalLineIds.length) {
      throw badRequest('unknown_entry_line', 'Only a line of a posted journal entry can be taken into a statement');
    }
    return lines.map((l, i) => ({
      position: i + 1,
      section: l.section,
      title: l.title,
      amount: dec(l.amount),
      note: l.note?.trim() || null,
      accountId: l.accountId ?? null,
      journalLineId: l.journalLineId ?? null,
    }));
  }

  async create(actor: Actor, dto: CreateFinanceStatementInput, client: RequestInfo): Promise<FinanceStatementView> {
    const id = await this.prisma.$transaction(async (tx) => {
      const lines = await this.checkLines(tx, dto.type, dto.lines);
      const row = await tx.financeStatement.create({
        data: {
          type: dto.type,
          title: dto.title,
          periodFrom: dbDate(dto.from),
          periodTo: dbDate(dto.to),
          notes: dto.notes?.trim() || null,
          createdBy: actor.id,
          updatedBy: actor.id,
          lines: { create: lines },
        },
      });
      await this.audit.record({ actorId: actor.id, action: 'statements.manual.created', targetType: AUDIT_TARGET, targetId: row.id, details: { type: dto.type, from: dto.from, to: dto.to, lines: lines.length }, ...client }, tx);
      return row.id;
    });
    return this.get(id);
  }

  /** The row, locked, unless it was deleted. */
  private async lock(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM finance_statements WHERE id = ${id}::uuid FOR UPDATE`;
    const r = await tx.financeStatement.findFirst({ where: { id, removedAt: null }, include: { lines: true } });
    if (!r) throw notFound('Statement');
    return r;
  }

  async update(actor: Actor, id: string, dto: UpdateFinanceStatementInput, client: RequestInfo): Promise<FinanceStatementView> {
    await this.prisma.$transaction(async (tx) => {
      const before = await this.lock(tx, id);
      if (before.status !== 'draft') throw conflict('statement_final', 'This statement is final. Reopen it to change it.');
      if (before.version !== dto.version) throw conflict('version_conflict', 'This statement was changed meanwhile. Reload it, then make your change again.');
      const type = before.type as FinanceStatementType;
      const lines = await this.checkLines(tx, type, dto.lines);
      await tx.financeStatementLine.deleteMany({ where: { statementId: id } });
      await tx.financeStatement.update({
        where: { id },
        data: {
          title: dto.title,
          periodFrom: dbDate(dto.from),
          periodTo: dbDate(dto.to),
          notes: dto.notes?.trim() || null,
          version: before.version + 1,
          updatedBy: actor.id,
          lines: { create: lines },
        },
      });
      const was = computeFinanceStatement(type, before.lines.map((l) => ({ section: l.section, amount: money(l.amount) })));
      await this.audit.record({ actorId: actor.id, action: 'statements.manual.updated', targetType: AUDIT_TARGET, targetId: id, details: { type, lines: lines.length, wasLines: before.lines.length, was: was.results }, ...client }, tx);
    });
    return this.get(id);
  }

  /** Locks the statement as the figures for its period. An unbalanced balance sheet is refused; nothing is ever adjusted. */
  async finalize(actor: Actor, id: string, client: RequestInfo): Promise<FinanceStatementView> {
    try {
      await this.prisma.$transaction(async (tx) => {
        const r = await this.lock(tx, id);
        if (r.status !== 'draft') throw conflict('statement_final', 'This statement is already final');
        if (!r.lines.length) throw conflict('statement_empty', 'Add at least one line before finalizing the statement');
        const type = r.type as FinanceStatementType;
        const totals = computeFinanceStatement(type, r.lines.map((l) => ({ section: l.section, amount: money(l.amount) })));
        if (totals.balanced === false) {
          throw conflict('unbalanced_statement', `Assets and liabilities plus equity differ by PKR ${totals.results.difference}. Correct the lines before finalizing.`, { difference: totals.results.difference });
        }
        await tx.financeStatement.update({ where: { id }, data: { status: 'final', finalizedAt: this.clock.now(), finalizedBy: actor.id, updatedBy: actor.id, version: r.version + 1 } });
        await this.audit.record({ actorId: actor.id, action: 'statements.manual.finalized', targetType: AUDIT_TARGET, targetId: id, details: { type, from: dayOf(r.periodFrom), to: dayOf(r.periodTo), results: totals.results }, ...client }, tx);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict('already_final', 'Another final statement of this type already covers exactly this period. Reopen or delete that one first.');
      throw error;
    }
    return this.get(id);
  }

  async reopen(actor: Actor, id: string, reason: string, client: RequestInfo): Promise<FinanceStatementView> {
    await this.prisma.$transaction(async (tx) => {
      const r = await this.lock(tx, id);
      if (r.status !== 'final') throw conflict('invalid_transition', 'Only a final statement can be reopened');
      await tx.financeStatement.update({ where: { id }, data: { status: 'draft', finalizedAt: null, finalizedBy: null, updatedBy: actor.id, version: r.version + 1 } });
      await this.audit.record({ actorId: actor.id, action: 'statements.manual.reopened', targetType: AUDIT_TARGET, targetId: id, reason: reason.trim(), ...client }, tx);
    });
    return this.get(id);
  }

  /** Deletes a draft. A final statement is history: reopen it first. The row is kept. */
  async remove(actor: Actor, id: string, client: RequestInfo): Promise<{ removed: true }> {
    await this.prisma.$transaction(async (tx) => {
      const r = await this.lock(tx, id);
      if (r.status !== 'draft') throw conflict('statement_final', 'A final statement is kept. Reopen it first if it really must be deleted.');
      await tx.financeStatement.update({ where: { id }, data: { removedAt: this.clock.now(), removedBy: actor.id, updatedBy: actor.id } });
      await this.audit.record({ actorId: actor.id, action: 'statements.manual.removed', targetType: AUDIT_TARGET, targetId: id, details: { type: r.type, title: r.title }, ...client }, tx);
    });
    return { removed: true };
  }
}
