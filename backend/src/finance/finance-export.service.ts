import { Injectable } from '@nestjs/common';
import type { Actor } from '../access/access.types';
import type { RequestInfo } from '../access/decorators';
import { money } from '../common/money';
import { dayOf, dbDate } from '../common/pakistan-time';
import { csvCell, startsLikeFormula } from '../common/text-safety';
import { ExportRecorder } from '../exports/export-recorder.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * The one CSV cell helper and its formula guard live in common/text-safety.ts; they are re-exported here for the code that
 * imports them from this file (the billing export and the hardening tests).
 */
export { csvCell, startsLikeFormula };

/**
 * Export of posted ledger lines (plan section 16, export control): only levels 1 to 3 hold finance.export; it asks for the
 * password again, every file carries the "Confidential, exported by ..." watermark line, and every export is logged. The three
 * steps (confirm again, watermark, audit row and the row count for the large-export alert) are the shared ExportRecorder's.
 */
@Injectable()
export class FinanceExportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly exportRecorder: ExportRecorder,
  ) {}

  async ledgerCsv(actor: Actor, from: string, to: string, sessionId: string | null, client: RequestInfo): Promise<string> {
    const target = { type: 'ledger', id: `${from}..${to}` };
    const { watermark } = await this.exportRecorder.begin(actor, sessionId, { action: 'finance.export', permissionChecked: true, target, cls: 'confidential', stepUp: true }, client);
    const lines = await this.prisma.journalLine.findMany({
      where: { entry: { status: 'posted', entryDate: { gte: dbDate(from), lte: dbDate(to) } } },
      include: {
        account: { select: { code: true, name: true } },
        party: { select: { name: true } },
        employee: { select: { empId: true } },
        entry: { select: { number: true, entryDate: true, description: true, currency: true, exchangeRate: true, source: true, project: { select: { code: true } } } },
      },
      orderBy: [{ entry: { entryDate: 'asc' } }, { entry: { number: 'asc' } }, { lineNo: 'asc' }],
    });
    const out = [
      csvCell(watermark),
      ['date', 'entry', 'source', 'account_code', 'account', 'description', 'client_or_vendor', 'project', 'employee', 'currency', 'rate', 'debit', 'credit', 'base_debit', 'base_credit'].join(','),
      ...lines.map((l) =>
        [
          dayOf(l.entry.entryDate),
          l.entry.number,
          l.entry.source,
          l.account.code,
          l.account.name,
          l.description ?? l.entry.description,
          l.party?.name ?? '',
          l.entry.project?.code ?? '',
          l.employee?.empId ?? '',
          l.entry.currency,
          l.entry.exchangeRate.toFixed(6),
          money(l.debit),
          money(l.credit),
          money(l.baseDebit),
          money(l.baseCredit),
        ]
          .map(csvCell)
          .join(','),
      ),
    ];
    await this.exportRecorder.record(actor, { action: 'finance.export', target, format: 'csv', rows: lines.length }, client);
    return out.join('\r\n') + '\r\n';
  }
}
