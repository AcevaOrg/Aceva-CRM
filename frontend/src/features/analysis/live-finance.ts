/**
 * The Home finance cards and the revenue-vs-expenses chart from the real books (the ledger, Module 9, live): the server's
 * trial balance (posted entries, PKR) and receivables aging. The rules are the demo's (computeKpis and computeSeries in
 * ./api): revenue is income on revenue accounts, other income counts toward profit only, expenses are the expense
 * accounts, cash is the bank accounts, and each change compares with the same days of last month (cash: with the end of
 * last month). With nothing posted, every figure is PKR 0.
 */
import type { AgingView, TrialBalanceView } from "@aceva/contracts";
import { liveLedgerApi } from "@/features/ledger/live-api";
import type { Account } from "@/features/ledger/types";
import { http } from "@/lib/api/http";
import { formatMonthShort, isoDay, monthKey } from "@/lib/dates";
import { pctChange } from "./logic";
import type { FinanceKpis, MonthlySeries } from "./types";

/** Each account's net debit (debit minus credit, PKR) over every posted entry up to and including the day. */
async function netByAccount(day: string): Promise<Map<string, number>> {
  const tb = await http.get<TrialBalanceView>("/ledger/reports/trial-balance", { date: day });
  return new Map(tb.rows.map((r) => [r.accountId, Number(r.debit) - Number(r.credit)]));
}

/** The day before month `m` of year `y` starts (m may run past 0..11: the date rolls over). */
const dayBeforeMonth = (y: number, m: number) => isoDay(new Date(y, m, 0));

/** Revenue, expenses and profit between two trial balances (the movement on each account). */
export function plBetween(accounts: Account[], before: Map<string, number>, after: Map<string, number>) {
  let revenue = 0;
  let expenses = 0;
  let other = 0;
  for (const a of accounts) {
    const move = (after.get(a.id) ?? 0) - (before.get(a.id) ?? 0);
    if (a.group === "income") {
      if (a.kind === "revenue") revenue -= move;
      else other -= move;
    } else if (a.group === "expense") expenses += move;
  }
  return { revenue, expenses, profit: revenue + other - expenses };
}

/** Cash and bank: the bank accounts' balances in a trial balance. */
export function cashIn(accounts: Account[], net: Map<string, number>) {
  return accounts.filter((a) => a.kind === "cash").reduce((s, a) => s + (net.get(a.id) ?? 0), 0);
}

const round2 = (n: number) => Math.round(n * 100) / 100 || 0; // "|| 0" turns -0 into 0
const pkr = (n: number) => ({ amount: round2(n).toFixed(2), currency: "PKR" as const });

/** GET /ledger/reports/trial-balance (4 days) + GET /ledger/reports/ar-aging → the five Home finance cards. */
export async function liveFinanceKpis(now: Date = new Date()): Promise<FinanceKpis> {
  const y = now.getFullYear();
  const m = now.getMonth();
  const today = isoDay(now);
  const lastMonthEnd = dayBeforeMonth(y, m);
  const sameDayLastMonth = isoDay(new Date(y, m - 1, Math.min(now.getDate(), new Date(y, m, 0).getDate())));
  const [accounts, nowNet, lastEndNet, sameDayNet, monthBeforeEndNet, aging] = await Promise.all([
    liveLedgerApi.accounts(),
    netByAccount(today),
    netByAccount(lastMonthEnd),
    netByAccount(sameDayLastMonth),
    netByAccount(dayBeforeMonth(y, m - 1)),
    http.get<AgingView>("/ledger/reports/ar-aging", { date: today }),
  ]);
  const cur = plBetween(accounts, lastEndNet, nowNet);
  const prev = plBetween(accounts, monthBeforeEndNet, sameDayNet);
  const cashNow = cashIn(accounts, nowNet);
  const cashPrev = cashIn(accounts, lastEndNet);
  return {
    asOf: now.toISOString(),
    currency: "PKR",
    cash: pkr(cashNow),
    cashDelta: pctChange(cashNow, cashPrev),
    revenue: pkr(cur.revenue),
    revenueDelta: pctChange(cur.revenue, prev.revenue),
    expenses: pkr(cur.expenses),
    expensesDelta: pctChange(cur.expenses, prev.expenses),
    profit: pkr(cur.profit),
    profitDelta: pctChange(cur.profit, prev.profit),
    unpaidInvoices: { amount: aging.total, currency: "PKR" },
    unpaidCount: aging.items.length,
    overdueCount: aging.items.filter((i) => i.dueDate < today).length,
  };
}

/** GET /ledger/reports/trial-balance at each month end → revenue, expenses, profit and cash for the last 6 months. */
export async function liveRevenueExpense(now: Date = new Date()): Promise<MonthlySeries> {
  const y = now.getFullYear();
  const m = now.getMonth();
  const months = [-5, -4, -3, -2, -1, 0].map((k) => new Date(y, m + k, 1));
  // Each month ends on its last day; the current month "ends" today.
  const ends = months.map((d, i) => (i === months.length - 1 ? isoDay(now) : dayBeforeMonth(d.getFullYear(), d.getMonth() + 1)));
  const [accounts, start, nets] = await Promise.all([liveLedgerApi.accounts(), netByAccount(dayBeforeMonth(y, m - 5)), Promise.all(ends.map(netByAccount))]);
  const s: MonthlySeries = { currency: "PKR", months: [], labels: [], revenue: [], expenses: [], profit: [], cash: [] };
  months.forEach((d, i) => {
    const pl = plBetween(accounts, i === 0 ? start : nets[i - 1], nets[i]);
    s.months.push(monthKey(d));
    s.labels.push(formatMonthShort(d));
    s.revenue.push(Math.round(pl.revenue));
    s.expenses.push(Math.round(pl.expenses));
    s.profit.push(Math.round(pl.profit));
    s.cash.push(Math.round(cashIn(accounts, nets[i])));
  });
  return s;
}
