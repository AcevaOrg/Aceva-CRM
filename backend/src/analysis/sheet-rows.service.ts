import { Injectable } from '@nestjs/common';
import type { SheetRowView, SheetRowsPage } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import type { RequestInfo } from '../access/decorators';
import { PermissionService } from '../access/permission.service';
import { Clock } from '../common/clock';
import { dec, money, ZERO, type Decimal } from '../common/money';
import { dayOf, pkDate } from '../common/pakistan-time';
import { ExportRecorder } from '../exports/export-recorder.service';
import { badRequest } from '../finance/finance-errors';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { usdDisplay, type DisplayCurrency } from '../statements/rules/statement-usd';
import { StatementDataService } from '../statements/statement-data.service';
import { SHEET_EXPORT_CLASS, buildSheetCsv, sheetCsvFileName, withBom, type SheetCsvRow } from './sheet-csv';
import { isFiltered, withLiteralSearch, type SheetRowSort, type SheetRowsRequest } from './rules/sheet-rows-query';
import {
  SHEET_MAX_ROWS,
  assertRowCap,
  includesUnposted,
  rowEditMode,
  rowWhere,
  shownStatus,
  type EditPeriod,
  type PeriodStatus,
  type RowWhere,
  type SheetRowFilters,
  type StoredEntryStatus,
} from './rules/sheet-rows-rules';
import { sheetRulesSync } from './sheet-http';

/** The audit action of a finished sheet export, and the action named in the confirm-again (a refusal is audited under it). */
export const SHEET_EXPORT_ACTION = 'sheet.exported';
export const SHEET_EXPORT_STEP_UP_ACTION = 'sheet.export';
export const SHEET_EXPORT_TARGET_TYPE = 'sheet';

/** One consistent view of the books for the whole read (the count, the totals and the lines come from the same moment). */
const READ_OPTIONS = { timeout: 60_000, maxWait: 10_000, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead };

const LINE_INCLUDE = {
  account: { select: { code: true, name: true, group: true } },
  party: { select: { name: true, kind: true } },
  employee: { select: { empId: true, fullName: true } },
  entry: {
    select: {
      id: true,
      number: true,
      entryDate: true,
      description: true,
      source: true,
      sourceRef: true,
      currency: true,
      exchangeRate: true,
      status: true,
      makerId: true,
      project: { select: { id: true, code: true, name: true } },
      // at most one of each is not rejected (partial unique indexes), so `take: 1` loses nothing
      reversedBy: { where: { status: { not: 'rejected' as const } }, take: 1, select: { number: true, status: true } },
      correctedBy: { where: { status: { not: 'rejected' as const } }, take: 1, select: { number: true, status: true } },
      corrects: { select: { number: true } },
    },
  },
} satisfies Prisma.JournalLineInclude;

type LoadedLine = Prisma.JournalLineGetPayload<{ include: typeof LINE_INCLUDE }>;
type Db = PrismaService | Prisma.TransactionClient;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The order of the sheet (newest first, as the screen shows it) or its mirror image. */
function orderBy(sort: SheetRowSort): Prisma.JournalLineOrderByWithRelationInput[] {
  const way = sort === 'date_asc' ? 'asc' : 'desc';
  return [{ entry: { entryDate: way } }, { entry: { number: way } }, { lineNo: 'asc' }];
}

/** What the lines of one window add up to, in one pass over the database (never a sum in memory). */
interface Measured {
  lines: number;
  baseDebit: Decimal;
  baseCredit: Decimal;
  byCurrency: Array<{ currency: 'PKR' | 'USD'; lines: number; debit: Decimal; credit: Decimal }>;
}

/** What the rows of the sheet need besides the lines themselves. */
interface RowContext {
  actorEmpId: string;
  permissions: readonly string[];
  /** Emp-ID of the maker, by user id. */
  makers: Map<string, string>;
  /** Status of the month an entry is dated in, by month ('YYYY-MM'). A month with no row is open. */
  periods: Map<string, PeriodStatus>;
  /** Number of the invoice or bill a system entry was made from, by the entry's `sourceRef`. */
  documents: Map<string, string>;
}

/**
 * Module 11: the spreadsheet rows (design 4.4, 5.1) and their CSV export. Every ledger line is one row; the window is cut by the
 * filters of the request, the totals are the exact sums of the WHOLE window (done by the database on `Decimal`, never on floats), and
 * a window of more than 20,000 lines is refused (400 `too_many_rows`, "narrow the dates").
 *
 * The filter itself is one thing: `rowWhere` of the rules file, used by the page, its totals and the export alike, so the rows, the
 * count and the totals can never disagree. Rule S1 (a caller without `payroll.view` gets no payroll lines) is part of that filter.
 * The search text is made literal first (`%` and `_` are ordinary letters, see `escapeLike`).
 *
 * The export goes through the one `ExportRecorder`: the level check and "confirm again" first, then the books, then the file, then the
 * audit row `sheet.exported` (never the data) and the row count that feeds the large-export alert. PKR unless USD is asked for.
 */
@Injectable()
export class SheetRowsService {
  /**
   * The most lines one page window or one export may hold. A property, not read from the constant at the point of use, so a test can
   * lower it (`SHEET_MAX_ROWS` stays the production value).
   */
  maxRows = SHEET_MAX_ROWS;

  constructor(
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionService,
    private readonly recorder: ExportRecorder,
    private readonly data: StatementDataService,
    private readonly clock: Clock,
  ) {}

  // ----------------------------------------------------------------------------------------------------------------- the page

  /** `GET /ledger/rows`: one page of the window, the exact totals of the whole window, and whether unposted lines may be in it. */
  async page(actor: Actor, request: SheetRowsRequest): Promise<SheetRowsPage> {
    const permissions = await this.permissionsOf(actor);
    const where = this.whereOf(request, permissions);
    return this.prisma.$transaction(async (tx) => {
      const measured = await this.measure(tx, where, request);
      sheetRulesSync(() => assertRowCap(measured.lines, this.maxRows));
      const window = { skip: (request.page - 1) * request.pageSize, take: request.pageSize };
      const lines = measured.lines === 0 || window.skip >= measured.lines ? [] : await this.lines(tx, where, request.sort, window);
      const context = await this.contextOf(tx, lines, actor, permissions);
      return {
        items: lines.map((line) => this.rowView(line, context)),
        total: measured.lines,
        page: request.page,
        pageSize: request.pageSize,
        totals: {
          baseCurrency: 'PKR' as const,
          lines: measured.lines,
          debit: money(measured.baseDebit),
          credit: money(measured.baseCredit),
          byCurrency: measured.byCurrency.filter((c) => c.lines > 0).map((c) => ({ currency: c.currency, debit: money(c.debit), credit: money(c.credit) })),
        },
        includesUnposted: includesUnposted(request.status),
      };
    }, READ_OPTIONS);
  }

  // ----------------------------------------------------------------------------------------------------------------- the export

  /**
   * `GET /ledger/rows/export`: the CSV of the same window, without paging. Owner and Director only (the route needs `finance.export`).
   * Order: a range that cannot work is refused first (nobody confirms again for it); `ExportRecorder.begin` (level check, confirm
   * again, watermark); the books; the file; `ExportRecorder.record`.
   */
  async exportCsv(
    actor: Actor,
    request: SheetRowsRequest,
    display: 'PKR' | 'USD',
    sessionId: string | null,
    client: RequestInfo,
  ): Promise<{ body: string; headers: Record<string, string>; fileName: string }> {
    const target = { type: SHEET_EXPORT_TARGET_TYPE, id: `${request.from ?? 'start'}..${request.to ?? 'end'}` };
    const { watermark } = await this.recorder.begin(
      actor,
      sessionId,
      { action: SHEET_EXPORT_STEP_UP_ACTION, permissionChecked: true, target, cls: SHEET_EXPORT_CLASS, stepUp: true },
      client,
    );

    const permissions = await this.permissionsOf(actor);
    const where = this.whereOf(request, permissions);
    const { rows, shownCurrency } = await this.prisma.$transaction(async (tx) => {
      const measured = await this.measure(tx, where, request);
      sheetRulesSync(() => assertRowCap(measured.lines, this.maxRows));
      const shown = display === 'USD' ? await this.usdDisplayFor(tx, request.to ?? pkDate(this.clock.now())) : undefined;
      const lines = measured.lines === 0 ? [] : await this.lines(tx, where, request.sort);
      return { rows: lines.map((line) => this.csvRow(line)), shownCurrency: shown };
    }, READ_OPTIONS);

    const body = withBom(buildSheetCsv(rows, { watermark, ...(shownCurrency ? { display: shownCurrency } : {}) }));
    const fileName = sheetCsvFileName(request.from, request.to);
    const headers = this.recorder.fileHeaders('csv', fileName);
    await this.recorder.record(
      actor,
      {
        action: SHEET_EXPORT_ACTION,
        target,
        format: 'csv',
        rows: rows.length,
        extra: { currency: display, status: request.status, filtered: isFiltered(request), from: request.from, to: request.to },
      },
      client,
    );
    return { body, headers, fileName };
  }

  // ----------------------------------------------------------------------------------------------------------------- helpers

  /** The permission keys of the caller (read fresh, like every guard does). */
  private async permissionsOf(actor: Actor): Promise<string[]> {
    return [...(await this.permissions.getEffectiveAccess(actor.id)).permissions];
  }

  /** The line filter: the rules' `rowWhere` with the search text made literal. */
  private whereOf(filters: SheetRowFilters, permissions: readonly string[]): RowWhere {
    return rowWhere(withLiteralSearch(filters), permissions);
  }

  /** The USD display at the latest saved rate on or before `day`; 400 `rate_missing` when none is saved. */
  private async usdDisplayFor(db: Db, day: string): Promise<DisplayCurrency> {
    const saved = await this.data.rateOn(db, day);
    if (!saved) throw badRequest('rate_missing', `No USD rate is saved on or before ${day}. Save the rate first, or export in PKR.`);
    return usdDisplay(saved.rate, saved.date);
  }

  /**
   * How many lines the window holds and what they add up to, in PKR and in the currency of each entry, from the database. One
   * aggregate per currency (the window can hold PKR and USD entries); a currency filter asks for only its own.
   */
  private async measure(db: Db, where: RowWhere, filters: SheetRowFilters): Promise<Measured> {
    const currencies: Array<'PKR' | 'USD'> = filters.currency === null ? ['PKR', 'USD'] : [filters.currency];
    const result: Measured = { lines: 0, baseDebit: ZERO, baseCredit: ZERO, byCurrency: [] };
    for (const currency of currencies) {
      const scoped = { ...where, entry: { AND: [...where.entry.AND, { currency }] } } as Prisma.JournalLineWhereInput;
      const part = await db.journalLine.aggregate({
        where: scoped,
        _count: { _all: true },
        _sum: { debit: true, credit: true, baseDebit: true, baseCredit: true },
      });
      const lines = part._count._all;
      result.lines += lines;
      result.baseDebit = result.baseDebit.plus(dec(part._sum.baseDebit));
      result.baseCredit = result.baseCredit.plus(dec(part._sum.baseCredit));
      result.byCurrency.push({ currency, lines, debit: dec(part._sum.debit), credit: dec(part._sum.credit) });
    }
    return result;
  }

  private lines(db: Db, where: RowWhere, sort: SheetRowSort, window?: { skip: number; take: number }): Promise<LoadedLine[]> {
    return db.journalLine.findMany({ where: where as Prisma.JournalLineWhereInput, orderBy: orderBy(sort), include: LINE_INCLUDE, ...(window ?? {}) });
  }

  /** Makers, the state of the months and the documents that system entries came from: a few small queries for the whole page. */
  private async contextOf(db: Db, lines: readonly LoadedLine[], actor: Actor, permissions: readonly string[]): Promise<RowContext> {
    const entries = [...new Map(lines.map((l) => [l.entry.id, l.entry])).values()];
    const makerIds = [...new Set(entries.map((e) => e.makerId))];
    const months = [...new Set(entries.map((e) => dayOf(e.entryDate).slice(0, 7)))];
    const invoiceIds = new Set<string>();
    const billIds = new Set<string>();
    for (const e of entries) {
      if (e.status !== 'posted' || e.sourceRef === null || !UUID.test(e.sourceRef)) continue;
      if (e.source === 'invoice') invoiceIds.add(e.sourceRef);
      if (e.source === 'bill') billIds.add(e.sourceRef);
    }
    const [makers, periods, invoices, bills] = await Promise.all([
      makerIds.length ? db.employee.findMany({ where: { id: { in: makerIds } }, select: { id: true, empId: true } }) : [],
      months.length ? db.financePeriod.findMany({ where: { month: { in: months } }, select: { month: true, status: true } }) : [],
      invoiceIds.size ? db.invoice.findMany({ where: { id: { in: [...invoiceIds] } }, select: { id: true, number: true } }) : [],
      billIds.size ? db.bill.findMany({ where: { id: { in: [...billIds] } }, select: { id: true, number: true } }) : [],
    ]);
    return {
      actorEmpId: actor.empId,
      permissions,
      makers: new Map(makers.map((m) => [m.id, m.empId])),
      periods: new Map(periods.map((p) => [p.month, p.status])),
      documents: new Map([...invoices, ...bills].map((d) => [d.id, d.number])),
    };
  }

  /** One ledger line as the API shows it. */
  private rowView(line: LoadedLine, context: RowContext): SheetRowView {
    const entry = line.entry;
    const reversal = entry.reversedBy[0] ?? null;
    const correction = entry.correctedBy[0] ?? null;
    const month = dayOf(entry.entryDate).slice(0, 7);
    const periodStatus = context.periods.get(month);
    const period: EditPeriod = periodStatus === undefined ? null : { month, status: periodStatus };
    const mode = rowEditMode(
      {
        number: entry.number,
        status: entry.status,
        source: entry.source,
        makerEmpId: context.makers.get(entry.makerId) ?? '',
        sourceDocument: entry.sourceRef === null ? null : (context.documents.get(entry.sourceRef) ?? null),
        reversedBy: reversal === null ? null : { number: reversal.number, status: reversal.status },
        correctedBy: correction === null ? null : { number: correction.number, status: correction.status },
      },
      { empId: context.actorEmpId, permissions: context.permissions },
      period,
    );
    return {
      id: line.id,
      entryId: entry.id,
      entryNumber: entry.number,
      lineNo: line.lineNo,
      date: dayOf(entry.entryDate),
      accountId: line.accountId,
      accountCode: line.account.code,
      accountName: line.account.name,
      group: line.account.group,
      description: line.description ?? entry.description,
      partyId: line.partyId,
      partyName: line.party?.name ?? null,
      partyKind: line.party?.kind ?? null,
      projectId: entry.project?.id ?? null,
      projectCode: entry.project?.code ?? null,
      projectName: entry.project?.name ?? null,
      empId: line.employee?.empId ?? null,
      employeeName: line.employee?.fullName ?? null,
      currency: entry.currency,
      exchangeRate: dec(entry.exchangeRate).toFixed(6),
      debit: money(line.debit),
      credit: money(line.credit),
      baseDebit: money(line.baseDebit),
      baseCredit: money(line.baseCredit),
      status: shownStatus(entry.status as StoredEntryStatus, reversal?.status as StoredEntryStatus | undefined),
      source: entry.source,
      editMode: mode.mode,
      lockedReason: mode.reason,
      correctsNumber: entry.corrects?.number ?? null,
      reversedByNumber: reversal?.number ?? null,
    };
  }

  /** One ledger line as a row of the CSV file (the same facts as the screen, without the edit state). */
  private csvRow(line: LoadedLine): SheetCsvRow {
    const entry = line.entry;
    return {
      date: dayOf(entry.entryDate),
      entryNumber: entry.number,
      status: shownStatus(entry.status as StoredEntryStatus, entry.reversedBy[0]?.status as StoredEntryStatus | undefined),
      source: entry.source,
      accountCode: line.account.code,
      accountName: line.account.name,
      description: line.description ?? entry.description,
      partyName: line.party?.name ?? null,
      projectCode: entry.project?.code ?? null,
      empId: line.employee?.empId ?? null,
      currency: entry.currency,
      exchangeRate: dec(entry.exchangeRate).toFixed(6),
      debit: money(line.debit),
      credit: money(line.credit),
      baseDebit: money(line.baseDebit),
      baseCredit: money(line.baseCredit),
    };
  }
}
