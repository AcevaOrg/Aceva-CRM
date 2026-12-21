import { Injectable } from '@nestjs/common';
import type { AgingView, BillsDueView, GeneralLedgerView, ProfitView, TrialBalanceView } from '@aceva/contracts';
import { dec, money, sum, ZERO, type Decimal } from '../common/money';
import { dayOf, dbDate } from '../common/pakistan-time';
import type { AccountGroup, JournalEntryStatus, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { notFound } from './finance-errors';
import { naturalSign } from './figures/account-classes';

export interface Balance {
  baseDebit: Decimal;
  baseCredit: Decimal;
  /** Debit minus credit of the lines of USD entries, in USD. */
  foreign: Decimal;
}

type Db = PrismaService | Prisma.TransactionClient;

/** How an entry counts for payments. "reversed" is never stored: posted, and a POSTED reversing entry has taken it back. */
export type EntryStanding = JournalEntryStatus | 'reversed';

/**
 * The standing of each entry, and the day it is dated. A payment whose entry is "reversed" (for example a bounced receipt) is
 * neither paid nor committed. A reversing entry still in draft or waiting for approval changes nothing: the ledger counts
 * posted lines only, and releasing the amount before the decision would let a replacement be recorded beside a payment that
 * still stands if the reversal is rejected. A rejected reversal changes nothing. A posted reversing entry that is itself
 * reversed (posted) gives the payment back, as the ledger does.
 * `asOf` (a day, YYYY-MM-DD) gives the standing the ledger showed at the end of that day: only reversing entries dated on or
 * before it take anything back (the ledger counts posted lines by the date of the entry). Without it every posted reversing
 * entry counts.
 */
export async function entryStandings(db: Db, ids: string[], asOf?: string): Promise<Map<string, { standing: EntryStanding; postedAt: Date | null; day: string }>> {
  const wanted = [...new Set(ids)];
  if (!wanted.length) return new Map();
  const entries = await db.journalEntry.findMany({ where: { id: { in: wanted } }, select: { id: true, status: true, postedAt: true, entryDate: true } });
  // Follow the chain of POSTED reversals level by level (an entry has at most one reversal that is not rejected).
  const reversal = new Map<string, string>();
  let level = entries.filter((e) => e.status === 'posted').map((e) => e.id);
  while (level.length) {
    const rows = await db.journalEntry.findMany({ where: { reversalOfId: { in: level }, status: 'posted', ...(asOf ? { entryDate: { lte: dbDate(asOf) } } : {}) }, select: { id: true, reversalOfId: true } });
    for (const r of rows) reversal.set(r.reversalOfId!, r.id);
    level = rows.map((r) => r.id);
  }
  const takenBack = (id: string): boolean => {
    const by = reversal.get(id);
    return !!by && !takenBack(by);
  };
  return new Map(entries.map((e) => [e.id, { standing: takenBack(e.id) ? ('reversed' as const) : e.status, postedAt: e.postedAt, day: dayOf(e.entryDate) }]));
}

/** +1 when the account's natural balance is a debit (assets, expenses). The one definition is in figures/account-classes.ts. */
export { naturalSign };

const DAY_MS = 86_400_000;
const daysFrom = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/**
 * Read-only ledger queries (balances, trial balance, general ledger, aging, profit). Everything is read from POSTED lines only;
 * drafts, entries waiting for approval and rejected entries never count. Module 10 (statements) reuses this service.
 */
@Injectable()
export class LedgerQueryService {
  constructor(private readonly prisma: PrismaService) {}

  private postedWhere(range: { from?: string; to?: string }, extra: Prisma.JournalEntryWhereInput = {}): Prisma.JournalEntryWhereInput {
    const entryDate: Prisma.DateTimeFilter = {};
    if (range.from) entryDate.gte = dbDate(range.from);
    if (range.to) entryDate.lte = dbDate(range.to);
    return { status: 'posted', ...(range.from || range.to ? { entryDate } : {}), ...extra };
  }

  /** Posted totals per account, optionally within a date range and for some accounts. */
  async balances(range: { from?: string; to?: string } = {}, accountIds?: string[], db: Db = this.prisma): Promise<Map<string, Balance>> {
    const where: Prisma.JournalLineWhereInput = { entry: this.postedWhere(range), ...(accountIds ? { accountId: { in: accountIds } } : {}) };
    const [base, foreign] = await Promise.all([
      db.journalLine.groupBy({ by: ['accountId'], where, _sum: { baseDebit: true, baseCredit: true } }),
      db.journalLine.groupBy({ by: ['accountId'], where: { ...where, entry: this.postedWhere(range, { currency: 'USD' }) }, _sum: { debit: true, credit: true } }),
    ]);
    const map = new Map<string, Balance>();
    for (const b of base) map.set(b.accountId, { baseDebit: dec(b._sum.baseDebit), baseCredit: dec(b._sum.baseCredit), foreign: ZERO });
    for (const f of foreign) {
      const cur = map.get(f.accountId) ?? { baseDebit: ZERO, baseCredit: ZERO, foreign: ZERO };
      cur.foreign = dec(f._sum.debit).minus(dec(f._sum.credit));
      map.set(f.accountId, cur);
    }
    return map;
  }

  async trialBalance(date: string): Promise<TrialBalanceView> {
    const [accounts, balances] = await Promise.all([this.prisma.ledgerAccount.findMany({ orderBy: { code: 'asc' } }), this.balances({ to: date })]);
    const rows: TrialBalanceView['rows'] = [];
    for (const a of accounts) {
      const b = balances.get(a.id);
      if (!b) continue;
      const net = b.baseDebit.minus(b.baseCredit);
      if (net.isZero()) continue;
      rows.push({ accountId: a.id, code: a.code, name: a.name, group: a.group, debit: money(net.gt(0) ? net : 0), credit: money(net.lt(0) ? net.abs() : 0) });
    }
    const totalDebit = sum(rows.map((r) => r.debit));
    const totalCredit = sum(rows.map((r) => r.credit));
    return { date, rows, totalDebit: money(totalDebit), totalCredit: money(totalCredit), balanced: totalDebit.equals(totalCredit) };
  }

  /** Posted PKR debits and credits up to a day (the "trial balance balanced" close check). */
  async postedTotals(to: string, db: Db = this.prisma): Promise<{ debit: Decimal; credit: Decimal }> {
    const r = await db.journalLine.aggregate({ where: { entry: this.postedWhere({ to }) }, _sum: { baseDebit: true, baseCredit: true } });
    return { debit: dec(r._sum.baseDebit), credit: dec(r._sum.baseCredit) };
  }

  async generalLedger(accountId: string, from: string, to: string): Promise<GeneralLedgerView> {
    const account = await this.prisma.ledgerAccount.findUnique({ where: { id: accountId } });
    if (!account) throw notFound('Account');
    const sign = naturalSign(account.group);
    const before = await this.prisma.journalLine.aggregate({
      where: { accountId, entry: { status: 'posted', entryDate: { lt: dbDate(from) } } },
      _sum: { baseDebit: true, baseCredit: true },
    });
    const opening = dec(before._sum.baseDebit).minus(dec(before._sum.baseCredit)).times(sign);
    const lines = await this.prisma.journalLine.findMany({
      where: { accountId, entry: this.postedWhere({ from, to }) },
      include: { entry: { select: { id: true, number: true, entryDate: true, description: true } } },
      orderBy: [{ entry: { entryDate: 'asc' } }, { entry: { number: 'asc' } }, { lineNo: 'asc' }],
    });
    let running = opening;
    const out = lines.map((l) => {
      running = running.plus(dec(l.baseDebit).minus(l.baseCredit).times(sign));
      return {
        date: dayOf(l.entry.entryDate),
        entryId: l.entry.id,
        entryNumber: l.entry.number,
        description: l.description ?? l.entry.description,
        debit: money(l.baseDebit),
        credit: money(l.baseCredit),
        balance: money(running),
      };
    });
    return { accountId, code: account.code, name: account.name, from, to, opening: money(opening), lines: out, closing: money(running) };
  }

  /**
   * What has been paid on invoices / bills: `paid` counts allocations of payments whose entries are POSTED; `committed` counts
   * every allocation whose payment entry is not rejected (so the same open amount cannot be allocated twice). A payment taken
   * back by a posted reversing entry counts in neither (see entryStandings).
   * `asOf` (a day, YYYY-MM-DD) is for reports "as at" a past day: `paid` then counts only payment entries dated on or before
   * that day and not taken back by a posted reversing entry dated on or before it, so an invoice paid later still shows as
   * open and one whose payment was reversed later still shows as paid on that day. Without it (the default) every posted
   * payment that has not been taken back counts. `committed` is never limited by `asOf`: it exists to stop double
   * allocation today.
   */
  async allocationTotals(kind: 'invoice' | 'bill', ids: string[], db: Db = this.prisma, asOf?: string): Promise<Map<string, { paid: Decimal; committed: Decimal }>> {
    const map = new Map<string, { paid: Decimal; committed: Decimal }>();
    if (!ids.length) return map;
    const field = kind === 'invoice' ? 'invoiceId' : 'billId';
    const rows = await db.paymentAllocation.findMany({
      // A payment that was taken back (recorded by mistake) counts nowhere.
      where: { [field]: { in: ids }, payment: { removedAt: null } },
      select: { invoiceId: true, billId: true, amount: true, payment: { select: { journalEntryId: true, paymentDate: true } } },
    });
    const entryIds = [...new Set(rows.map((r) => r.payment.journalEntryId).filter((x): x is string => !!x))];
    const today = await entryStandings(db, entryIds);
    const onDay = asOf ? await entryStandings(db, entryIds, asOf) : today;
    for (const r of rows) {
      const id = (kind === 'invoice' ? r.invoiceId : r.billId)!;
      const entryId = r.payment.journalEntryId;
      const s = entryId ? today.get(entryId)?.standing : undefined;
      const then = entryId ? onDay.get(entryId) : undefined;
      const cur = map.get(id) ?? { paid: ZERO, committed: ZERO };
      if (!entryId) {
        // Recorded without a ledger entry (the manual workflow): paid from the day it was made.
        cur.committed = cur.committed.plus(r.amount);
        if (!asOf || dayOf(r.payment.paymentDate) <= asOf) cur.paid = cur.paid.plus(r.amount);
        map.set(id, cur);
        continue;
      }
      if (then?.standing === 'posted' && (!asOf || then.day <= asOf)) cur.paid = cur.paid.plus(r.amount);
      if (s && s !== 'rejected' && s !== 'reversed') cur.committed = cur.committed.plus(r.amount);
      map.set(id, cur);
    }
    return map;
  }

  /** The latest payment of each document that still stands: its day and how it was paid. */
  async lastPayments(kind: 'invoice' | 'bill', ids: string[], db: Db = this.prisma): Promise<Map<string, { paidOn: string; method: string | null }>> {
    const map = new Map<string, { paidOn: string; method: string | null }>();
    if (!ids.length) return map;
    const field = kind === 'invoice' ? 'invoiceId' : 'billId';
    const rows = await db.paymentAllocation.findMany({
      where: { [field]: { in: ids }, payment: { removedAt: null } },
      select: { invoiceId: true, billId: true, payment: { select: { journalEntryId: true, paymentDate: true, method: true } } },
      orderBy: [{ payment: { paymentDate: 'desc' } }, { createdAt: 'desc' }],
    });
    const standings = await entryStandings(db, rows.map((r) => r.payment.journalEntryId).filter((x): x is string => !!x));
    for (const r of rows) {
      const id = (kind === 'invoice' ? r.invoiceId : r.billId)!;
      if (map.has(id)) continue;
      if (r.payment.journalEntryId && standings.get(r.payment.journalEntryId)?.standing !== 'posted') continue;
      map.set(id, { paidOn: dayOf(r.payment.paymentDate), method: r.payment.method });
    }
    return map;
  }

  /** Calculated document status (never stored). */
  static documentStatus(total: Decimal, paid: Decimal): 'unpaid' | 'part_paid' | 'paid' {
    if (paid.gte(total)) return 'paid';
    return paid.gt(0) ? 'part_paid' : 'unpaid';
  }

  /** Unpaid client invoices (issued; with a ledger entry only once it is posted) by age since the issue date: 0-30, 31-60, 61-90, 90+ days. */
  async receivablesAging(date: string): Promise<AgingView> {
    const invoices = await this.prisma.invoice.findMany({
      where: { cancelledAt: null, status: 'issued', issueDate: { lte: dbDate(date) } },
      include: { party: { select: { name: true } } },
      orderBy: { issueDate: 'asc' },
    });
    const entries = await this.postedIds(invoices.map((i) => i.journalEntryId).filter((x): x is string => !!x));
    const posted = invoices.filter((i) => !i.journalEntryId || entries.has(i.journalEntryId));
    // "As at" the given day: a payment dated after it does not count as paid yet.
    const paid = await this.allocationTotals('invoice', posted.map((i) => i.id), this.prisma, date);
    const buckets: AgingView['buckets'] = [
      { label: '0-30', amount: '0.00', count: 0 },
      { label: '31-60', amount: '0.00', count: 0 },
      { label: '61-90', amount: '0.00', count: 0 },
      { label: '90+', amount: '0.00', count: 0 },
    ];
    const items: AgingView['items'] = [];
    let total = ZERO;
    for (const inv of posted) {
      const open = dec(inv.total).minus(paid.get(inv.id)?.paid ?? ZERO);
      if (open.lte(0)) continue;
      const age = daysFrom(dayOf(inv.issueDate), date);
      const bucket = age <= 30 ? buckets[0] : age <= 60 ? buckets[1] : age <= 90 ? buckets[2] : buckets[3];
      const openBase = open.times(inv.exchangeRate).toDecimalPlaces(2);
      bucket.amount = money(dec(bucket.amount).plus(openBase));
      bucket.count++;
      total = total.plus(openBase);
      items.push({ id: inv.id, number: inv.number, partyId: inv.partyId, partyName: inv.party.name, issueDate: dayOf(inv.issueDate), dueDate: dayOf(inv.dueDate), ageDays: age, bucket: bucket.label, currency: inv.currency, open: money(open), openBase: money(openBase) });
    }
    return { date, buckets, items, total: money(total) };
  }

  /** Vendor bills with an amount still to pay (with a ledger entry only once it is posted), earliest due first. */
  async billsToPay(date: string): Promise<BillsDueView> {
    const bills = await this.prisma.bill.findMany({
      where: { cancelledAt: null },
      include: { party: { select: { name: true } } },
      orderBy: { dueDate: 'asc' },
    });
    const entries = await this.postedIds(bills.map((b) => b.journalEntryId).filter((x): x is string => !!x));
    const posted = bills.filter((b) => !b.journalEntryId || entries.has(b.journalEntryId));
    const paid = await this.allocationTotals('bill', posted.map((b) => b.id));
    const items: BillsDueView['items'] = [];
    let total = ZERO;
    for (const b of posted) {
      const open = dec(b.total).minus(paid.get(b.id)?.paid ?? ZERO);
      if (open.lte(0)) continue;
      const openBase = open.times(b.exchangeRate).toDecimalPlaces(2);
      total = total.plus(openBase);
      items.push({ id: b.id, number: b.number, partyId: b.partyId, partyName: b.party.name, dueDate: dayOf(b.dueDate), overdueDays: Math.max(0, daysFrom(dayOf(b.dueDate), date)), currency: b.currency, open: money(open), openBase: money(openBase) });
    }
    return { date, items, total: money(total) };
  }

  /** Income minus expenses (PKR, posted) by project tag. */
  async profitByProject(from: string, to: string): Promise<ProfitView> {
    const lines = await this.prisma.journalLine.findMany({
      where: { entry: this.postedWhere({ from, to }), account: { group: { in: ['income', 'expense'] } } },
      select: { baseDebit: true, baseCredit: true, account: { select: { group: true } }, entry: { select: { projectId: true, project: { select: { code: true, name: true } } } } },
    });
    return { from, to, rows: this.profitRows(lines.map((l) => ({ key: l.entry.projectId, label: l.entry.project ? `${l.entry.project.code} ${l.entry.project.name}` : 'No project', group: l.account.group, dr: l.baseDebit, cr: l.baseCredit }))) };
  }

  /** Income minus expenses (PKR, posted) by the client tagged on the income / expense line. */
  async profitByClient(from: string, to: string): Promise<ProfitView> {
    const lines = await this.prisma.journalLine.findMany({
      where: { entry: this.postedWhere({ from, to }), account: { group: { in: ['income', 'expense'] } } },
      select: { baseDebit: true, baseCredit: true, partyId: true, party: { select: { name: true, kind: true } }, account: { select: { group: true } } },
    });
    return {
      from,
      to,
      rows: this.profitRows(
        lines.map((l) => {
          const client = l.party?.kind === 'client';
          return { key: client ? l.partyId : null, label: client ? l.party!.name : 'No client', group: l.account.group, dr: l.baseDebit, cr: l.baseCredit };
        }),
      ),
    };
  }

  private profitRows(lines: Array<{ key: string | null; label: string; group: AccountGroup; dr: Decimal; cr: Decimal }>): ProfitView['rows'] {
    const map = new Map<string, { id: string | null; label: string; income: Decimal; expense: Decimal }>();
    for (const l of lines) {
      const k = l.key ?? '';
      const cur = map.get(k) ?? { id: l.key, label: l.label, income: ZERO, expense: ZERO };
      if (l.group === 'income') cur.income = cur.income.plus(dec(l.cr).minus(l.dr));
      else cur.expense = cur.expense.plus(dec(l.dr).minus(l.cr));
      map.set(k, cur);
    }
    return [...map.values()]
      .map((r) => ({ id: r.id, label: r.label, income: money(r.income), expense: money(r.expense), profit: money(r.income.minus(r.expense)) }))
      .sort((a, b) => dec(b.profit).comparedTo(dec(a.profit)));
  }

  private async postedIds(ids: string[]): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const rows = await this.prisma.journalEntry.findMany({ where: { id: { in: ids }, status: 'posted' }, select: { id: true } });
    return new Set(rows.map((r) => r.id));
  }
}
