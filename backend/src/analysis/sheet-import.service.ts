import { createHash, randomUUID } from 'node:crypto';
import { HttpException, Injectable, Logger } from '@nestjs/common';
import type { SheetImportCommitView, SheetImportPreviewView } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { AuditService } from '../access/audit.service';
import type { RequestInfo } from '../access/decorators';
import { withDbRules } from '../common/db-rules';
import { dec, money } from '../common/money';
import { dayOf, dbDate } from '../common/pakistan-time';
import { conflict } from '../finance/finance-errors';
import { JournalService, type AuditCtx } from '../finance/journal.service';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { duplicateOfExistingError, importAuditDetails, importErrorOfRefusal, safeImportFileName, sniffNonCsv } from './rules/sheet-import-file';
import {
  IMPORT_MAX_BYTES,
  decodeImportFile,
  entryFingerprint,
  existingLookupKeys,
  importDraftOf,
  importFileErrorStatus,
  parseSheetImport,
  planCommit,
  type ImportAccount,
  type ImportContext,
  type ImportEntryResult,
  type ImportError,
  type ImportExistingEntry,
  type ImportParseResult,
  type ImportProject,
  type ImportSkipped,
} from './rules/sheet-import-rules';

/** The audit action of a commit (design 5.3). The preview changes nothing and writes no audit row. */
export const IMPORT_AUDIT_ACTION = 'finance.sheet.imported';
const IMPORT_AUDIT_TARGET = 'sheet_import';
/** The name of the advisory lock that makes the duplicate check and the save of an entry a single step for every importer at once (see `saveEntry`). */
export const IMPORT_LOCK_KEY = 'sheet_import';
/**
 * The name of the advisory lock that lets ONE import commit run at a time (a second one answers 409 `import_running`). A commit saves
 * its entries four at a time, each on its own connection of a pool of ten, so several commits at once would starve every other request.
 */
export const IMPORT_RUNNING_LOCK = 'sheet_import_commit';
/** One entry is one short transaction; the wait is for another importer's entry, not for a whole file. */
const ENTRY_TX = { maxWait: 15_000, timeout: 30_000 } as const;
/**
 * The transaction that holds the running-commit lock for the whole commit. A real commit takes seconds; the long timeout is only a
 * backstop (the lock is released when the transaction ends, and the database drops it at once if this process dies).
 */
const COMMIT_GUARD_TX = { maxWait: 10_000, timeout: 20 * 60_000 } as const;
/** Entries saved at the same time by one commit (each in its own transaction): a share of the connection pool, never all of it. */
export const SAVE_CONCURRENCY = 4;

/** An uploaded file as the multipart reader hands it over (memory storage). */
export interface UploadedCsv {
  originalname: string;
  buffer: Buffer;
  size: number;
}

interface FileRead {
  fileName: string;
  sha256: string;
  result: ImportParseResult;
}

interface Batch {
  batchId: string;
  fileName: string;
}

/** The short name of one import in the events of the entries it submits: the first 12 hex characters of the batch id. */
export const importRefOf = (batchId: string): string => batchId.replace(/-/g, '').slice(0, 12);

type SavedEntry = { created: { ref: string; id: string; number: string } } | { skipped: ImportSkipped };

/** The answer for a file that cannot be read at all: 400 (413 when too big), the first problem as `code` and `message`, all of them in `errors`. */
function rejectedFile(errors: ImportError[]): HttpException {
  const status = importFileErrorStatus(errors[0].code);
  return new HttpException({ statusCode: status, code: errors[0].code, message: errors[0].message, errors }, status);
}

/** 409 `nothing_to_save`: no entry of the file can be saved; the body lists why, entry by entry. */
function nothingToSave(skipped: ImportSkipped[]): HttpException {
  return conflict('nothing_to_save', 'None of the entries in this file can be saved. Fix the problems listed and import the file again', { skipped });
}

/** The code and the plain sentence of a 400 or 409 the ledger gave, or null for any other kind of error (a real fault, passed on). */
function refusalOf(error: unknown): { code: string | undefined; message: string } | null {
  if (!(error instanceof HttpException)) return null;
  const status = error.getStatus();
  if (status !== 400 && status !== 409) return null;
  const body = error.getResponse();
  if (typeof body !== 'object' || body === null) return { code: undefined, message: String(body) };
  const { code, message } = body as { code?: unknown; message?: unknown };
  return { code: typeof code === 'string' ? code : undefined, message: typeof message === 'string' ? message : error.message };
}

/**
 * Module 11: CSV import into the spreadsheet (design 4.6, 5.3, 4.9 Example B).
 *
 *   preview  `POST /sheet/import`         reads the file and lists every row and entry with its problems. Saves nothing.
 *   commit   `POST /sheet/import/commit`  reads THE FILE AGAIN (never rows sent by the browser), checks it again against the books as
 *                                         they are now, and saves each good entry as a DRAFT in its own transaction through
 *                                         `JournalService.createDraftTx` (source `manual`, `sourceRef` `import:<batchId>`, `purpose`
 *                                         `sheet:<ref>`, history note "Imported from <file name> (batch ...)"). With `submit` each saved
 *                                         draft is also submitted through `submitTx`, so the approval tier, the Owner's notice, the audit
 *                                         rows and the event are the normal ones. The event also names the import, so the approver (and
 *                                         the Owner, for large, capital or loan entries) gets ONE notice and mail for the whole import,
 *                                         not thousands (security review L1). Nothing is ever posted here.
 *
 * Why it is safe to hand a file from outside to the ledger:
 *   - the content decides (zip, Excel, picture, PDF, a NUL byte, bytes that are not UTF-8 are refused with "Save it as CSV (UTF-8)");
 *   - the parser (pure, `rules/sheet-import-rules.ts`) never evaluates a cell: a description that starts with = + - or @ is stored as the
 *     text it is, and the CSV export neutralises it again; an amount that is a formula is an error; PKR only; accounts and projects by code;
 *   - one commit runs at a time (a second one is refused at once with 409 `import_running`), and the duplicate check is made twice: once
 *     with the whole file, and again for each entry under an advisory lock together with the insert, so every entry exists once even
 *     if a commit starts the moment another one finished (its entries are `skipped` as duplicates);
 *   - an entry the ledger refuses at save time (a month closed a moment ago, an account archived) is `skipped`, never a failed commit;
 *   - the audit row `finance.sheet.imported` holds the file name, its SHA-256, counts, the numbers of the drafts and the references of the
 *     entries that were skipped, never a cell of the file.
 *
 * The permission check is the route's (`finance.view` + `sheet.import`, and `finance.entry_create` for the commit): the Finance duty only.
 */
@Injectable()
export class SheetImportService {
  private readonly log = new Logger('SheetImport');

  constructor(
    private readonly prisma: PrismaService,
    private readonly journal: JournalService,
    private readonly audit: AuditService,
  ) {}

  // ----------------------------------------------------------------------------------------------------------------- preview

  async preview(file: UploadedCsv | undefined): Promise<SheetImportPreviewView> {
    const { fileName, sha256, result } = await this.read(file);
    const s = result.summary;
    return {
      fileName,
      sha256,
      rowCount: s.rowCount,
      entryCount: s.entryCount,
      goodEntryCount: s.goodEntryCount,
      goodRowCount: s.goodRowCount,
      errorRowCount: s.errorRowCount,
      rows: result.rows,
      entries: result.entries.map((e) => ({ ref: e.ref, rows: e.rows, total: e.total, ready: e.ready })),
    };
  }

  // ----------------------------------------------------------------------------------------------------------------- commit

  /**
   * Saves the good entries of the file as drafts. Only ONE commit runs at a time, in the whole system: a second one that arrives while
   * another is running is answered 409 `import_running` at once (nothing is read or saved) and the person tries again in a moment. The
   * guard is a Postgres transaction-level advisory lock taken with `pg_try_advisory_xact_lock`: it works across every server process,
   * is released in every outcome (the guard transaction ends, whether the commit saved, was refused or failed), and is dropped by the
   * database itself if the process dies. Nothing is written in the guard transaction; it only holds the lock.
   */
  async commit(actor: Actor, file: UploadedCsv | undefined, submit: boolean, client: RequestInfo): Promise<SheetImportCommitView> {
    return this.prisma.$transaction(async (guard) => {
      const [lock] = await guard.$queryRaw<Array<{ got: boolean }>>`SELECT pg_try_advisory_xact_lock(hashtext(${IMPORT_RUNNING_LOCK}::text)) AS got`;
      if (!lock?.got) throw conflict('import_running', 'Another import is being saved right now. Wait until it has finished, then import the file again');
      return this.commitFile(actor, file, submit, client);
    }, COMMIT_GUARD_TX);
  }

  private async commitFile(actor: Actor, file: UploadedCsv | undefined, submit: boolean, client: RequestInfo): Promise<SheetImportCommitView> {
    const read = await this.read(file);
    const plan = planCommit(read.result);
    if (plan.creatable.length === 0) throw nothingToSave(plan.skipped);

    const batch: Batch = { batchId: randomUUID(), fileName: read.fileName };
    const ctx: AuditCtx = { actorId: actor.id, ...client };
    const created: Array<{ ref: string; id: string; number: string }> = [];
    const skipped: ImportSkipped[] = [...plan.skipped];
    const { saved, failure } = await this.saveAll(actor, plan.creatable, batch, submit, ctx);
    for (const one of saved) {
      if (one === undefined) continue; // not reached: the commit stopped on a fault before this entry
      if ('created' in one) created.push(one.created);
      else skipped.push(one.skipped);
    }

    // What was saved is recorded even when a later entry met a real fault (the drafts exist; the audit row says the commit stopped).
    if (created.length > 0) {
      try {
        await this.audit.record(
          {
            actorId: actor.id,
            action: IMPORT_AUDIT_ACTION,
            targetType: IMPORT_AUDIT_TARGET,
            targetId: `batch:${batch.batchId}`,
            details: importAuditDetails({
              fileName: batch.fileName,
              sha256: read.sha256,
              rows: read.result.summary.rowCount,
              entries: read.result.summary.entryCount,
              created: created.map((c) => c.number),
              skipped: skipped.map((s) => s.ref),
              submit,
              incomplete: failure !== null,
            }),
            ...client,
          },
        );
      } catch (error) {
        this.log.error(`Could not write the audit row of import batch ${batch.batchId}: ${(error as Error).message}`);
        if (failure === null) throw error;
      }
    }
    if (failure !== null) throw failure;
    if (created.length === 0) throw nothingToSave(skipped);
    return { batchId: batch.batchId, created, skipped, submitted: submit };
  }

  /**
   * Saves the entries, each in its own transaction, a few at a time (the entries are independent; one at a time would take 30 seconds for
   * a file of 5,000 rows on an ordinary machine). The answers keep the order of the file. On a real fault no new entry is started; those
   * already running finish, and the first fault is handed back with whatever was saved.
   */
  private async saveAll(actor: Actor, entries: readonly ImportEntryResult[], batch: Batch, submit: boolean, ctx: AuditCtx): Promise<{ saved: Array<SavedEntry | undefined>; failure: unknown }> {
    const saved: Array<SavedEntry | undefined> = new Array<SavedEntry | undefined>(entries.length).fill(undefined);
    let next = 0;
    let failure: unknown = null;
    const worker = async (): Promise<void> => {
      while (failure === null) {
        const index = next++;
        if (index >= entries.length) return;
        try {
          saved[index] = await this.saveEntry(actor, entries[index], batch, submit, ctx);
        } catch (error) {
          if (failure === null) failure = error;
          return;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(SAVE_CONCURRENCY, entries.length) }, () => worker()));
    return { saved, failure };
  }

  /**
   * One entry, one transaction: the lock, the duplicate check again, the draft, and (with `submit`) its submission. A refusal of the
   * ledger (400 or 409: a month closed meanwhile, an archived account) makes the entry `skipped`; any other error is a fault and passes on.
   *
   * The lock is `pg_advisory_xact_lock(hashtext('sheet_import:<date>|<total>'))`: entries that can be the same business event (same day,
   * same PKR total) wait for each other, whoever imports them, so the second finds the first; entries that cannot be duplicates do not
   * wait. The check and the insert are in the same transaction, so the lock is released only when the draft is visible to everyone.
   */
  private async saveEntry(actor: Actor, entry: ImportEntryResult, batch: Batch, submit: boolean, ctx: AuditCtx): Promise<SavedEntry> {
    const draft = importDraftOf(entry, batch);
    const lockKey = `${IMPORT_LOCK_KEY}:${draft.date}|${entry.total}`;
    try {
      return await withDbRules(() =>
        this.prisma.$transaction(async (tx): Promise<SavedEntry> => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}::text))`;
          const duplicate = await this.duplicateOf(tx, entry);
          if (duplicate) return { skipped: { ref: entry.ref, errors: [duplicate] } };
          const made = await this.journal.createDraftTx(
            tx,
            {
              date: draft.date,
              description: draft.description,
              source: draft.source,
              sourceRef: draft.sourceRef,
              purpose: draft.purpose,
              currency: draft.currency,
              projectId: draft.projectId,
              note: draft.note,
              makerId: actor.id,
              lines: draft.lines.map((l) => ({ accountId: l.accountId, description: l.description, debit: dec(l.debit), credit: dec(l.credit) })),
            },
            ctx,
          );
          if (submit) await this.journal.submitTx(tx, made.id, ctx, { importRef: importRefOf(batch.batchId) });
          return { created: { ref: entry.ref, id: made.id, number: made.number } };
        }, ENTRY_TX),
      );
    } catch (error) {
      const refusal = refusalOf(error);
      if (!refusal) throw error;
      return { skipped: { ref: entry.ref, errors: [importErrorOfRefusal(refusal.code, refusal.message, draft.date)] } };
    }
  }

  /** The same business event already in the books (same date, PKR total and lines, not rejected), looked up again under the lock. */
  private async duplicateOf(tx: Prisma.TransactionClient, entry: ImportEntryResult): Promise<ImportError | null> {
    const date = entry.date as string;
    const where = { entryDate: dbDate(date), totalBase: dec(entry.total), status: { not: 'rejected' as const } };
    // The usual answer is "nothing with this date and total": one cheap count (plain SQL: it runs once per entry). Only when something
    // is there are the lines of the (few) candidates read.
    const [found] = await tx.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*)::bigint AS n FROM journal_entries
      WHERE entry_date = ${dbDate(date)}::date AND total_base = ${entry.total}::numeric AND status <> 'rejected'`;
    if (!found || found.n === 0n) return null;
    const same = await tx.journalEntry.findMany({
      where,
      orderBy: { number: 'asc' },
      select: { number: true, status: true, lines: { select: { baseDebit: true, baseCredit: true, account: { select: { code: true } } } } },
    });
    const wanted = entryFingerprint({ date, lines: entry.lines.map((l) => ({ accountCode: l.accountCode, debit: l.debit, credit: l.credit })) });
    for (const row of same) {
      const found = entryFingerprint({ date, lines: row.lines.map((l) => ({ accountCode: l.account.code, debit: l.baseDebit, credit: l.baseCredit })) });
      if (found === wanted) return duplicateOfExistingError({ number: row.number, status: row.status, date }, entry.total);
    }
    return null;
  }

  // ----------------------------------------------------------------------------------------------------------------- reading the file

  /**
   * The upload as a checked file: judged by its bytes (not its name or declared type), decoded as UTF-8, read against the chart, the
   * projects, the closed months and the entries already in the books. A file that cannot be read at all is a 400 (413 when too big)
   * with the same `errors` list the rows carry.
   */
  private async read(file: UploadedCsv | undefined): Promise<FileRead> {
    if (!file || !Buffer.isBuffer(file.buffer)) throw rejectedFile([{ code: 'no_file', message: 'Choose a CSV file to import' }]);
    const bytes = file.buffer;
    const sniffed = bytes.length <= IMPORT_MAX_BYTES ? sniffNonCsv(bytes) : null;
    if (sniffed) throw rejectedFile([sniffed]);
    const decoded = decodeImportFile(bytes);
    if (!decoded.ok) throw rejectedFile(decoded.fileErrors);
    const sha256 = createHash('sha256').update(bytes).digest('hex');

    const base = await this.worldOfTheBooks();
    const first = parseSheetImport(decoded.text, { ...base, existing: [] });
    if (first.fileErrors.length > 0) throw rejectedFile(first.fileErrors);
    const existing = await this.existingEntries(existingLookupKeys(first));
    const result = existing.length > 0 ? parseSheetImport(decoded.text, { ...base, existing }) : first;
    return { fileName: safeImportFileName(file.originalname), sha256, result };
  }

  /** The chart, the projects and the closed months, as they are right now. */
  private async worldOfTheBooks(): Promise<Omit<ImportContext, 'existing'>> {
    const [accounts, projects, periods] = await Promise.all([
      this.prisma.ledgerAccount.findMany({
        select: { id: true, code: true, name: true, currency: true, archivedAt: true, children: { where: { archivedAt: null }, select: { id: true }, take: 1 } },
      }),
      this.prisma.financeProject.findMany({ select: { id: true, code: true, name: true, archivedAt: true } }),
      this.prisma.financePeriod.findMany({ where: { status: { in: ['closed', 'closing'] } }, select: { month: true, status: true } }),
    ]);
    return {
      accounts: accounts.map((a): ImportAccount => ({ id: a.id, code: a.code, name: a.name, currency: a.currency, archived: a.archivedAt !== null, isHeader: a.children.length > 0 })),
      projects: projects.map((p): ImportProject => ({ id: p.id, code: p.code, name: p.name, archived: p.archivedAt !== null })),
      closedMonths: periods.filter((p) => p.status === 'closed').map((p) => p.month),
      closingMonths: periods.filter((p) => p.status === 'closing').map((p) => p.month),
    };
  }

  /** Entries not rejected with one of the (date, total) pairs of the file: a small set, compared in memory by the pure rules. */
  private async existingEntries(keys: Array<{ date: string; total: string }>): Promise<ImportExistingEntry[]> {
    if (keys.length === 0) return [];
    const wanted = new Set(keys.map((k) => `${k.date}|${k.total}`));
    const rows = await this.prisma.journalEntry.findMany({
      where: {
        status: { not: 'rejected' },
        entryDate: { in: [...new Set(keys.map((k) => k.date))].map(dbDate) },
        totalBase: { in: [...new Set(keys.map((k) => k.total))].map((t) => dec(t)) },
      },
      select: { number: true, status: true, entryDate: true, totalBase: true, lines: { select: { baseDebit: true, baseCredit: true, account: { select: { code: true } } } } },
      orderBy: { number: 'asc' },
    });
    return rows
      .filter((r) => wanted.has(`${dayOf(r.entryDate)}|${money(r.totalBase)}`))
      .map((r): ImportExistingEntry => ({
        number: r.number,
        date: dayOf(r.entryDate),
        status: r.status,
        lines: r.lines.map((l) => ({ accountCode: l.account.code, debit: l.baseDebit, credit: l.baseCredit })),
      }));
  }
}
