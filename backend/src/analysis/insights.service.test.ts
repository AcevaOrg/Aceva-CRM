import { describe, expect, it } from 'vitest';
import type { InsightDrillQuery } from '@aceva/contracts';
import type { PermissionService } from '../access/permission.service';
import type { Clock } from '../common/clock';
import { ZERO } from '../common/money';
import type { PrismaService } from '../prisma/prisma.service';
import { PKR_DISPLAY } from '../statements/rules/statement-usd';
import type { StatementDataService } from '../statements/statement-data.service';
import { InsightsService } from './insights.service';
import { PAYROLL_SOURCES } from './rules/sheet-rows-rules';

/**
 * Review fix F2a, with a stub caller (no database): the insights drill-down asks the data layer to leave out payroll, payroll payment
 * and advance lines (and reversals of them) for a caller without `payroll.view`, exactly as the rows of the sheet do (rule S1). Today
 * every holder of `insights.view` also holds `payroll.view`, so the real routes cannot show the difference; this test can.
 */
const WITH_PAYROLL = ['finance.view', 'insights.view', 'payroll.view'];
const WITHOUT_PAYROLL = ['finance.view', 'insights.view'];

function build(permissionsOf: Record<string, string[]>) {
  const asked: Array<{ kind: string; hidden: readonly string[] | undefined }> = [];
  const prisma = { $transaction: async <T>(fn: (db: unknown) => Promise<T>) => fn({}) } as unknown as PrismaService;
  const data = {
    displayRate: async () => PKR_DISPLAY,
    drill: async (_db: unknown, kind: string, _key: string, _from: string, _to: string, _top: unknown, _limit: number, hidden?: readonly string[]) => {
      asked.push({ kind, hidden });
      return { kind: 'lines' as const, label: undefined, items: [], count: 0, total: ZERO };
    },
  } as unknown as StatementDataService;
  const clock = { now: () => new Date('2026-11-24T10:00:00.000Z') } as unknown as Clock;
  const permissions = {
    getEffectiveAccess: async (id: string) => ({ permissions: new Set(permissionsOf[id] ?? []) }),
  } as unknown as PermissionService;
  return { service: new InsightsService(prisma, data, clock, permissions), asked };
}

const query = (kind: InsightDrillQuery['kind'], key: string): InsightDrillQuery => ({ kind, key, currency: 'PKR' }) as InsightDrillQuery;

describe('the insights drill-down and rule S1 (payroll lines)', () => {
  const { service, asked } = build({ finance: WITH_PAYROLL, nopay: WITHOUT_PAYROLL, nobody: [] });

  it('a caller with payroll.view hides nothing', async () => {
    asked.length = 0;
    await service.drill(query('expense-month', '2026-11'), { id: 'finance' });
    expect(asked).toEqual([{ kind: 'expense-month', hidden: [] }]);
  });

  it('a caller without payroll.view has the three payroll sources hidden, for every drill-down of ledger lines', async () => {
    for (const [kind, key] of [
      ['revenue-month', '2026-11'],
      ['expense-month', '2026-11'],
      ['profit-month', '2026-11'],
      ['cash-month', '2026-11'],
      ['project', 'none'],
      ['client', 'none'],
      ['expense-account', 'other'],
    ] as const) {
      asked.length = 0;
      await service.drill(query(kind, key), { id: 'nopay' });
      expect(asked, kind).toEqual([{ kind, hidden: [...PAYROLL_SOURCES] }]);
    }
  });

  it('a caller with no permission at all is treated as one without payroll.view (fail closed)', async () => {
    asked.length = 0;
    await service.drill(query('cash-month', '2026-11'), { id: 'nobody' });
    expect(asked[0].hidden).toEqual(['payroll', 'payroll_payment', 'advance']);
  });
});
