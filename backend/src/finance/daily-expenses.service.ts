import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, PayloadTooLargeException } from '@nestjs/common';
import type {
  DailyExpenseInput,
  DailyExpenseMonthView,
  DailyExpenseView,
  DailyPaymentStatus,
  DailyRecordCategoryTotal,
  DailyRecordListQuery,
  DailyRecordListView,
  DailyRecordMonthSummary,
  DailyRecordTotals,
  DailyRecordType,
  LedgerRefView,
  RecordDailyExpensesInput,
} from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { AuditService } from '../access/audit.service';
import type { RequestInfo } from '../access/decorators';
import { isUniqueViolation, withDbRules } from '../common/db-rules';
import { dec, money, sum, ZERO } from '../common/money';
import { dayOf, dbDate, firstDayOfMonth, lastDayOfMonth, monthOf } from '../common/pakistan-time';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { acceptAttachment } from '../storage/attachment-upload';
import { MALWARE_SCANNER, MalwareScanner } from '../storage/malware-scanner';
import { FILE_STORAGE, type FileStorage } from '../storage/file-storage';
import { FinanceDocumentsService, MAX_RECEIPT_BYTES, RECEIPT_TYPES, type UploadedFileData } from './finance-documents.service';
import { badRequest, conflict, notFound } from './finance-errors';
import { shownStatus } from './finance-views';
import { JournalService, type Db } from './journal.service';
import { LedgerLinksService } from './ledger-links.service';

type Tx = Prisma.TransactionClient;

const WITH_ENTRY = {
  journalEntry: { select: { id: true, number: true, status: true, rejectedReason: true, reversedBy: { where: { status: 'posted' as const }, take: 1, select: { id: true } } } },
};
type Row = Prisma.DailyExpenseGetPayload<{ include: typeof WITH_ENTRY }>;

/** The entry that holds an expense in the books: not one that was rejected, or taken back by a posted reversing entry. */
function lockingEntry(row: Row) {
  const e = row.journalEntry;
  return e && e.status !== 'rejected' && e.reversedBy.length === 0 ? e : null;
}

/** What these records add up to. Money is never netted across statuses: each figure says what it counts. */
function totalsOf(rows: Row[]): DailyRecordTotals {
  const add = (type: DailyRecordType, statuses?: DailyPaymentStatus[]) =>
    sum(rows.filter((r) => r.recordType === type && (!statuses || statuses.includes(r.paymentStatus as DailyPaymentStatus))).map((r) => r.amount));
  const income = add('income');
  const expense = add('expense');
  return {
    count: rows.length,
    income: money(income),
    expense: money(expense),
    net: money(income.minus(expense)),
    received: money(add('income', ['paid'])),
    paymentsMade: money(add('expense', ['paid'])),
    payable: money(add('expense', ['unpaid', 'pending'])),
    receivable: money(add('income', ['unpaid', 'pending'])),
  };
}

function categoriesOf(rows: Row[]): DailyRecordCategoryTotal[] {
  const map = new Map<string, { category: string; type: DailyRecordType; rows: Row[] }>();
  for (const r of rows) {
    const category = r.category ?? 'No category';
    const key = `${r.recordType}:${category.toLowerCase()}`;
    const entry = map.get(key) ?? { category, type: r.recordType as DailyRecordType, rows: [] };
    entry.rows.push(r);
    map.set(key, entry);
  }
  return [...map.values()]
    .map((c) => ({ category: c.category, type: c.type, total: money(sum(c.rows.map((r) => r.amount))) }))
    .sort((a, b) => a.type.localeCompare(b.type) || dec(b.total).comparedTo(dec(a.total)));
}

/** "September 2026" */
const monthName = (month: string): string => new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(dbDate(firstDayOfMonth(month)));

/**
 * Daily records: everyday money written down one by one (date, title, amount, income or expense, paid or not, category,
 * description, optional invoice). Recording one never touches the books (docs/FINANCE-MODULE.md): the finance person writes
 * the journal entry and links it. Months are summarised from the records.
 *
 * With FINANCE_WORKFLOW=classic a finished month can also be recorded in the books in one go: ONE journal entry (Dr the
 * expense account, one line per expense / Cr the cash or bank account) that waits for approval. While that entry stands, the
 * month is locked; a rejected or reversed entry unlocks it.
 */
@Injectable()
export class DailyExpensesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly journal: JournalService,
    private readonly docs: FinanceDocumentsService,
    private readonly audit: AuditService,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(MALWARE_SCANNER) private readonly scanner: MalwareScanner,
    private readonly links: LedgerLinksService,
  ) {}

  // ------------------------------------------------------------------------------------------------ reads

  async month(month = monthOf(this.journal.today())): Promise<DailyExpenseMonthView> {
    const manual = this.journal.manualWorkflow();
    const [rows, unrecordedMonths] = await Promise.all([this.rows(this.prisma, month), manual ? Promise.resolve([]) : this.unrecordedMonths()]);
    const entry = rows.map(lockingEntry).find((e) => !!e) ?? null;
    // In the manual workflow nothing is ever "ready to record": the finance person writes entries in the ledger.
    const state = entry ? (entry.status === 'posted' ? 'recorded' : 'waiting') : !manual && this.isOver(month) && rows.length ? 'ready' : 'open';
    return {
      month,
      state,
      // The month view counts expenses; income records have their own totals in records() and months().
      total: money(sum(rows.filter((r) => r.recordType === 'expense').map((r) => r.amount))),
      items: await this.toViews(rows),
      entryId: entry?.id ?? null,
      entryNumber: entry?.number ?? null,
      rejectedReason: state === 'ready' ? (rows.find((r) => r.journalEntry?.status === 'rejected')?.journalEntry?.rejectedReason ?? null) : null,
      unrecordedMonths,
    };
  }

  /** The records of a date range with their filters, and what they add up to. */
  async records(q: DailyRecordListQuery): Promise<DailyRecordListView> {
    if (q.to < q.from) throw badRequest('invalid_range', 'The period cannot end before it starts');
    const like = q.q ? { contains: q.q, mode: 'insensitive' as const } : null;
    const rows = await this.prisma.dailyExpense.findMany({
      where: {
        removedAt: null,
        expenseDate: { gte: dbDate(q.from), lte: dbDate(q.to) },
        ...(q.type ? { recordType: q.type } : {}),
        ...(q.status ? { paymentStatus: q.status } : {}),
        ...(q.category ? { category: { equals: q.category, mode: 'insensitive' as const } } : {}),
        ...(like ? { OR: [{ title: like }, { description: like }, { category: like }, { number: like }] } : {}),
      },
      include: WITH_ENTRY,
      orderBy: [{ expenseDate: 'desc' }, { createdAt: 'desc' }],
    });
    return { from: q.from, to: q.to, items: await this.toViews(rows), totals: totalsOf(rows) };
  }

  /** One summary per month that has records, newest first; a finished month's figures are its closing summary. */
  async months(): Promise<DailyRecordMonthSummary[]> {
    const [rows, closed] = await Promise.all([
      this.prisma.dailyExpense.findMany({ where: { removedAt: null }, include: WITH_ENTRY, orderBy: { expenseDate: 'desc' } }),
      this.prisma.financePeriod.findMany({ where: { status: 'closed' }, select: { month: true } }),
    ]);
    const closedMonths = new Set(closed.map((p) => p.month));
    const byMonth = new Map<string, Row[]>();
    for (const r of rows) {
      const month = monthOf(dayOf(r.expenseDate));
      byMonth.set(month, [...(byMonth.get(month) ?? []), r]);
    }
    return [...byMonth].map(([month, list]) => ({ month, finished: this.isOver(month), closed: closedMonths.has(month), totals: totalsOf(list), byCategory: categoriesOf(list) }));
  }

  /** How many expenses a month has, and how many of them are not in the books (for the classic month close checklist). */
  async countForMonth(month: string): Promise<{ total: number; unrecorded: number }> {
    if (this.journal.manualWorkflow()) return { total: 0, unrecorded: 0 };
    const rows = (await this.rows(this.prisma, month)).filter((r) => r.recordType === 'expense');
    return { total: rows.length, unrecorded: rows.filter((r) => !lockingEntry(r)).length };
  }

  private rows(db: Db, month: string): Promise<Row[]> {
    return db.dailyExpense.findMany({
      where: { removedAt: null, expenseDate: { gte: dbDate(firstDayOfMonth(month)), lte: dbDate(lastDayOfMonth(month)) } },
      include: WITH_ENTRY,
      orderBy: [{ expenseDate: 'asc' }, { createdAt: 'asc' }],
    });
  }

  /** Finished months with expenses that are not in the books yet, oldest first. */
  private async unrecordedMonths(): Promise<string[]> {
    const rows = await this.prisma.dailyExpense.findMany({
      where: {
        removedAt: null,
        expenseDate: { lt: dbDate(firstDayOfMonth(monthOf(this.journal.today()))) },
        OR: [{ journalEntryId: null }, { journalEntry: { is: { status: 'rejected' } } }, { journalEntry: { is: { reversedBy: { some: { status: 'posted' } } } } }],
      },
      select: { expenseDate: true },
      orderBy: { expenseDate: 'asc' },
    });
    return [...new Set(rows.map((r) => monthOf(dayOf(r.expenseDate))))];
  }

  private async toViews(rows: Row[]): Promise<DailyExpenseView[]> {
    const refs = await this.links.refsFor('daily_record', rows.map((r) => r.id));
    return rows.map((r) => {
      // The month entry of the classic workflow first, then the entries linked by hand.
      const own: LedgerRefView[] =
        r.journalEntry && r.journalEntry.status !== 'rejected'
          ? [{ entryId: r.journalEntry.id, number: r.journalEntry.number, status: shownStatus(r.journalEntry.status, r.journalEntry.reversedBy.length ? 'posted' : null) }]
          : [];
      return {
        id: r.id,
        number: r.number,
        date: dayOf(r.expenseDate),
        title: r.title,
        amount: money(r.amount),
        type: r.recordType as DailyRecordType,
        category: r.category,
        description: r.description,
        paymentStatus: r.paymentStatus as DailyPaymentStatus,
        paidOn: r.paidOn ? dayOf(r.paidOn) : null,
        paymentMethod: r.paymentMethod,
        invoice: r.invoiceKey ? { fileName: r.invoiceFilename!, mimeType: r.invoiceMimeType!, sizeBytes: r.invoiceSizeBytes! } : null,
        ledgerEntries: [...own, ...(refs.get(r.id) ?? []).filter((x) => !own.some((o) => o.entryId === x.entryId))],
      };
    });
  }

  private async one(id: string): Promise<DailyExpenseView> {
    return (await this.toViews([await this.existing(this.prisma, id)]))[0];
  }

  /**
   * The columns a request sets. A field that was not sent keeps what the record has; blank text clears it. A record that is
   * not paid has no paid day.
   */
  private fields(dto: DailyExpenseInput, before?: Row) {
    const status = (dto.paymentStatus ?? before?.paymentStatus ?? 'paid') as DailyPaymentStatus;
    const text = (value: string | undefined, kept: string | null | undefined) => (value === undefined ? (kept ?? null) : value.trim() || null);
    const paidOn = status !== 'paid' ? null : dbDate(dto.paidOn ?? (before?.paidOn ? dayOf(before.paidOn) : dto.date));
    return {
      expenseDate: dbDate(dto.date),
      title: dto.title,
      amount: dec(dto.amount),
      recordType: dto.type ?? before?.recordType ?? 'expense',
      category: text(dto.category, before?.category),
      description: text(dto.description, before?.description),
      paymentStatus: status,
      paidOn,
      paymentMethod: text(dto.paymentMethod, before?.paymentMethod),
    };
  }

  private async existing(db: Db, id: string): Promise<Row> {
    const row = await db.dailyExpense.findFirst({ where: { id, removedAt: null }, include: WITH_ENTRY });
    if (!row) throw notFound('Expense');
    return row;
  }

  // ------------------------------------------------------------------------------------------------ rules

  private isOver(month: string): boolean {
    return month < monthOf(this.journal.today());
  }

  /** One change at a time per month, so nothing slips in while the month is being recorded. */
  private async lockMonth(tx: Tx, month: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`daily-expenses:${month}`}))`;
  }

  /** A month takes changes while it is not in the books and the ledger month is open. */
  /** A month takes changes while the ledger month is open (and, classic workflow, while it is not in the books). */
  private async assertCanChange(tx: Tx, day: string): Promise<void> {
    const month = monthOf(day);
    const entry = (await this.rows(tx, month)).map(lockingEntry).find((e) => !!e);
    if (entry) throw conflict('month_recorded', `${monthName(month)} is already recorded in the accounts (${entry.number}), so its expenses cannot change.`);
    await this.journal.assertOpen(tx, day);
  }

  private assertNotInFuture(day: string): void {
    if (day > this.journal.today()) throw badRequest('date_in_future', 'A record cannot be dated after today');
  }

  // ------------------------------------------------------------------------------------------------ changes

  async add(actor: Actor, dto: DailyExpenseInput, client: RequestInfo): Promise<DailyExpenseView> {
    this.assertNotInFuture(dto.date);
    const id = await withDbRules(() =>
      this.prisma.$transaction(async (tx) => {
        await this.lockMonth(tx, monthOf(dto.date));
        await this.assertCanChange(tx, dto.date);
        const row = await tx.dailyExpense.create({ data: { ...this.fields(dto), createdBy: actor.id, updatedBy: actor.id } });
        await this.audit.record({ actorId: actor.id, action: 'finance.daily_expense.added', targetType: 'daily_expense', targetId: row.id, details: { date: dto.date, number: row.number, type: row.recordType }, ...client }, tx);
        return row.id;
      }),
    );
    return this.one(id);
  }

  async update(actor: Actor, id: string, dto: DailyExpenseInput, client: RequestInfo): Promise<DailyExpenseView> {
    this.assertNotInFuture(dto.date);
    const before = dayOf((await this.existing(this.prisma, id)).expenseDate);
    await withDbRules(() =>
      this.prisma.$transaction(async (tx) => {
        // Both months, always in the same order, so two edits cannot wait for each other.
        for (const month of [...new Set([monthOf(before), monthOf(dto.date)])].sort()) await this.lockMonth(tx, month);
        const row = await this.existing(tx, id);
        await this.assertCanChange(tx, dayOf(row.expenseDate));
        await this.assertCanChange(tx, dto.date);
        await tx.dailyExpense.update({ where: { id }, data: { ...this.fields(dto, row), updatedBy: actor.id } });
        // What the record said before, so a correction can be traced.
        await this.audit.record(
          { actorId: actor.id, action: 'finance.daily_expense.updated', targetType: 'daily_expense', targetId: id, details: { date: dto.date, number: row.number, was: { date: dayOf(row.expenseDate), amount: money(row.amount), type: row.recordType, paymentStatus: row.paymentStatus } }, ...client },
          tx,
        );
      }),
    );
    return this.one(id);
  }

  /** The row is kept (marked removed), and so is its invoice file. */
  async remove(actor: Actor, id: string, client: RequestInfo): Promise<{ removed: true }> {
    const day = dayOf((await this.existing(this.prisma, id)).expenseDate);
    await this.prisma.$transaction(async (tx) => {
      await this.lockMonth(tx, monthOf(day));
      const row = await this.existing(tx, id);
      await this.assertCanChange(tx, dayOf(row.expenseDate));
      await tx.dailyExpense.update({ where: { id }, data: { removedAt: new Date(), removedBy: actor.id, updatedBy: actor.id } });
      await this.audit.record({ actorId: actor.id, action: 'finance.daily_expense.removed', targetType: 'daily_expense', targetId: id, details: { date: dayOf(row.expenseDate) }, ...client }, tx);
    });
    return { removed: true };
  }

  // ------------------------------------------------------------------------------------------------ invoice file (private storage)

  /** Adds or replaces the invoice of an expense: PDF, PNG, JPEG, Excel or ZIP by its real content, at most 10 MB. */
  async uploadInvoice(actor: Actor, id: string, file: UploadedFileData | undefined, client: RequestInfo): Promise<DailyExpenseView> {
    const day = dayOf((await this.existing(this.prisma, id)).expenseDate);
    if (!file || file.size === 0) throw badRequest('no_file', 'Choose a file to upload');
    if (file.size > MAX_RECEIPT_BYTES) throw new PayloadTooLargeException({ statusCode: 413, code: 'file_too_large', message: 'The file is too large (limit 10 MB)' });
    const detected = await acceptAttachment(file.buffer, file.originalname, { allowed: RECEIPT_TYPES, notAllowed: 'An invoice must be a PDF, PNG, JPEG, Excel (.xlsx, .xls, .csv) or ZIP file', scanner: this.scanner });
    const key = `finance/daily-expenses/${id}/${randomUUID()}${detected.ext}`; // generated, never the uploaded name
    await this.storage.put(key, file.buffer);
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.lockMonth(tx, monthOf(day));
        const row = await this.existing(tx, id);
        await this.assertCanChange(tx, dayOf(row.expenseDate));
        // A replaced file stays in storage: a rejected entry may still point at it.
        await tx.dailyExpense.update({
          where: { id },
          data: { invoiceKey: key, invoiceFilename: detected.fileName, invoiceMimeType: detected.mime, invoiceSizeBytes: file.size, invoiceSha256: createHash('sha256').update(file.buffer).digest('hex'), updatedBy: actor.id },
        });
        await this.audit.record({ actorId: actor.id, action: 'finance.daily_expense.invoice_uploaded', targetType: 'daily_expense', targetId: id, details: { mimeType: detected.mime, sizeBytes: file.size }, ...client }, tx);
      });
    } catch (error) {
      await this.storage.remove(key);
      throw error;
    }
    return this.one(id);
  }

  async downloadInvoice(actor: Actor, id: string, client: RequestInfo): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
    const row = await this.existing(this.prisma, id);
    if (!row.invoiceKey) throw notFound('Invoice');
    const buffer = await this.storage.get(row.invoiceKey);
    await this.audit.record({ actorId: actor.id, action: 'finance.daily_expense.invoice_downloaded', targetType: 'daily_expense', targetId: id, ...client });
    return { buffer, mimeType: row.invoiceMimeType!, fileName: row.invoiceFilename! };
  }

  // ------------------------------------------------------------------------------------------------ recording a month

  async record(actor: Actor, month: string, dto: RecordDailyExpensesInput, client: RequestInfo): Promise<DailyExpenseMonthView> {
    if (this.journal.manualWorkflow()) throw conflict('manual_workflow', 'Records are not posted automatically. Write the journal entry in the General Ledger and link these records to it.');
    if (!this.isOver(month)) throw conflict('month_not_over', `${monthName(month)} is not over yet. You can record it from the 1st of the next month.`);
    try {
      await withDbRules(() =>
        this.prisma.$transaction(async (tx) => {
          await this.lockMonth(tx, month);
          const rows = (await this.rows(tx, month)).filter((r) => r.recordType === 'expense');
          const standing = rows.map(lockingEntry).find((e) => !!e);
          if (standing) throw conflict('month_recorded', `${monthName(month)} is already recorded in the accounts (${standing.number}).`);
          if (!rows.length) throw conflict('nothing_to_record', `${monthName(month)} has no daily expenses to record.`);
          const expense = await this.docs.postingAccount(tx, { accountId: dto.expenseAccountId }, ['expense'], 'expense');
          const paidFrom = await this.paidFromAccount(tx, dto.paidFromAccountId);
          const total = sum(rows.map((r) => r.amount));
          const description = `Daily expenses, ${monthName(month)} (${rows.length} item${rows.length === 1 ? '' : 's'})`;
          // A rejected or reversed try keeps its (source, ref, purpose); the next one gets the next number.
          const earlier = await tx.journalEntry.count({ where: { source: 'daily_expense', sourceRef: month } });
          const entry = await this.journal.createAndSubmitTx(
            tx,
            {
              date: lastDayOfMonth(month),
              description,
              source: 'daily_expense',
              sourceRef: month,
              purpose: earlier === 0 ? 'daily_expense' : `daily_expense-${earlier + 1}`,
              currency: 'PKR',
              makerId: actor.id,
              lines: [
                ...rows.map((r) => ({ accountId: expense.id, debit: dec(r.amount), credit: ZERO, description: `${dayOf(r.expenseDate)}: ${r.title}` })),
                { accountId: paidFrom.id, debit: ZERO, credit: total, description },
              ],
            },
            { actorId: actor.id, ...client },
          );
          await tx.dailyExpense.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { journalEntryId: entry.id, updatedBy: actor.id } });
          // The invoices go with the entry, so the person who approves it can open them.
          for (const r of rows) {
            if (!r.invoiceKey) continue;
            await tx.receipt.upsert({
              where: { storageKey: r.invoiceKey },
              create: { entryId: entry.id, storageKey: r.invoiceKey, originalFilename: r.invoiceFilename!, mimeType: r.invoiceMimeType!, sizeBytes: r.invoiceSizeBytes!, sha256: r.invoiceSha256!, createdBy: actor.id },
              update: { entryId: entry.id },
            });
          }
          await this.audit.record({ actorId: actor.id, action: 'finance.daily_expenses.recorded', targetType: 'finance_period', targetId: month, details: { entry: entry.number, items: rows.length }, ...client }, tx);
        }),
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict('state_changed', 'The month changed meanwhile; reload it');
      throw error;
    }
    return this.month(month);
  }

  /** Cash or a bank account: an active PKR asset account that takes postings and has no automatic role (not receivables). */
  private async paidFromAccount(tx: Tx, id: string) {
    const a = await tx.ledgerAccount.findUnique({ where: { id }, include: { children: { where: { archivedAt: null }, select: { id: true }, take: 1 } } });
    if (!a || a.archivedAt || a.children.length || a.group !== 'asset' || a.currency !== 'PKR' || a.systemRole) {
      throw badRequest('invalid_account', 'Choose the cash or bank account (in PKR) the money was paid from');
    }
    return a;
  }
}
