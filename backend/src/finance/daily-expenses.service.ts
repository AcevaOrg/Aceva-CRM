import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, PayloadTooLargeException } from '@nestjs/common';
import type { DailyExpenseInput, DailyExpenseMonthView, DailyExpenseView, RecordDailyExpensesInput } from '@aceva/contracts';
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
import { JournalService, type Db } from './journal.service';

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

/** "September 2026" */
const monthName = (month: string): string => new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(dbDate(firstDayOfMonth(month)));

/**
 * Daily expenses: everyday costs written down one by one (title, amount, day, optional invoice). They are not in the books
 * until the month is over. Then the finance person records the month: ONE journal entry (Dr the expense account, one line
 * per expense / Cr the cash or bank account it was paid from) that waits for approval like every entry, with the invoices
 * attached to it. While that entry stands, the month is locked. A rejected or reversed entry unlocks it, so it can be
 * corrected and recorded again. A month with daily expenses cannot be closed before they are recorded.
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
  ) {}

  // ------------------------------------------------------------------------------------------------ reads

  async month(month = monthOf(this.journal.today())): Promise<DailyExpenseMonthView> {
    const [rows, unrecordedMonths] = await Promise.all([this.rows(this.prisma, month), this.unrecordedMonths()]);
    const entry = rows.map(lockingEntry).find((e) => !!e) ?? null;
    const state = entry ? (entry.status === 'posted' ? 'recorded' : 'waiting') : this.isOver(month) && rows.length ? 'ready' : 'open';
    return {
      month,
      state,
      total: money(sum(rows.map((r) => r.amount))),
      items: rows.map((r) => this.toView(r)),
      entryId: entry?.id ?? null,
      entryNumber: entry?.number ?? null,
      rejectedReason: state === 'ready' ? (rows.find((r) => r.journalEntry?.status === 'rejected')?.journalEntry?.rejectedReason ?? null) : null,
      unrecordedMonths,
    };
  }

  /** How many expenses a month has, and how many of them are not in the books (for the month close checklist). */
  async countForMonth(month: string): Promise<{ total: number; unrecorded: number }> {
    const rows = await this.rows(this.prisma, month);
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

  private toView(r: Row): DailyExpenseView {
    return {
      id: r.id,
      date: dayOf(r.expenseDate),
      title: r.title,
      amount: money(r.amount),
      invoice: r.invoiceKey ? { fileName: r.invoiceFilename!, mimeType: r.invoiceMimeType!, sizeBytes: r.invoiceSizeBytes! } : null,
    };
  }

  private async one(id: string): Promise<DailyExpenseView> {
    return this.toView(await this.existing(this.prisma, id));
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
  private async assertCanChange(tx: Tx, day: string): Promise<void> {
    const month = monthOf(day);
    const entry = (await this.rows(tx, month)).map(lockingEntry).find((e) => !!e);
    if (entry) throw conflict('month_recorded', `${monthName(month)} is already recorded in the accounts (${entry.number}), so its expenses cannot change.`);
    await this.journal.assertOpen(tx, day);
  }

  private assertNotInFuture(day: string): void {
    if (day > this.journal.today()) throw badRequest('date_in_future', 'An expense cannot be dated after today');
  }

  // ------------------------------------------------------------------------------------------------ changes

  async add(actor: Actor, dto: DailyExpenseInput, client: RequestInfo): Promise<DailyExpenseView> {
    this.assertNotInFuture(dto.date);
    const id = await withDbRules(() =>
      this.prisma.$transaction(async (tx) => {
        await this.lockMonth(tx, monthOf(dto.date));
        await this.assertCanChange(tx, dto.date);
        const row = await tx.dailyExpense.create({ data: { expenseDate: dbDate(dto.date), title: dto.title, amount: dec(dto.amount), createdBy: actor.id, updatedBy: actor.id } });
        await this.audit.record({ actorId: actor.id, action: 'finance.daily_expense.added', targetType: 'daily_expense', targetId: row.id, details: { date: dto.date }, ...client }, tx);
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
        await tx.dailyExpense.update({ where: { id }, data: { expenseDate: dbDate(dto.date), title: dto.title, amount: dec(dto.amount), updatedBy: actor.id } });
        await this.audit.record({ actorId: actor.id, action: 'finance.daily_expense.updated', targetType: 'daily_expense', targetId: id, details: { date: dto.date }, ...client }, tx);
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
    if (!this.isOver(month)) throw conflict('month_not_over', `${monthName(month)} is not over yet. You can record it from the 1st of the next month.`);
    try {
      await withDbRules(() =>
        this.prisma.$transaction(async (tx) => {
          await this.lockMonth(tx, month);
          const rows = await this.rows(tx, month);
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
