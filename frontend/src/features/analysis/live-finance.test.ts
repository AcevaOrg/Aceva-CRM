import { afterEach, describe, expect, it, vi } from "vitest";
import type { Account } from "@/features/ledger/types";

// The Home finance cards in live mode: figures from the server's trial balances (posted entries, PKR) and receivables
// aging, by the same rules as the demo. A trial balance is cumulative, so a month's figure is the movement between two.
const ACCOUNTS: Account[] = [
  { id: "bank", code: "1100", name: "Bank", group: "asset", kind: "cash", isBank: true } as Account,
  { id: "ar", code: "1200", name: "Receivable", group: "asset", kind: "receivable" } as Account,
  { id: "sales", code: "4100", name: "Service income", group: "income", kind: "revenue" } as Account,
  { id: "fx", code: "4900", name: "Exchange gain", group: "income", kind: "fx" } as Account,
  { id: "rent", code: "5200", name: "Office", group: "expense", kind: "expense" } as Account,
];

/** Net debit per account on each day the cards ask for (rows: debit when positive, credit when negative). */
let balances: Record<string, Record<string, number>> = {};
let aging = { date: "", buckets: [], items: [] as { dueDate: string }[], total: "0.00" };

vi.mock("@/features/ledger/live-api", () => ({ liveLedgerApi: { accounts: async () => ACCOUNTS } }));
vi.mock("@/lib/api/http", () => ({
  http: {
    get: async (path: string, params: { date: string }) => {
      if (path === "/ledger/reports/ar-aging") return aging;
      const day = balances[params.date] ?? {};
      return { date: params.date, rows: Object.entries(day).map(([accountId, n]) => ({ accountId, debit: String(Math.max(n, 0)), credit: String(Math.max(-n, 0)) })) };
    },
  },
}));

afterEach(() => {
  balances = {};
  aging = { date: "", buckets: [], items: [], total: "0.00" };
});

describe("Home finance cards from the real books", () => {
  const now = new Date(2026, 11, 8, 21, 0); // 8 December 2026

  it("are all PKR 0 when nothing is posted (a fresh start)", async () => {
    const { liveFinanceKpis } = await import("./live-finance");
    const k = await liveFinanceKpis(now);
    expect([k.cash, k.revenue, k.expenses, k.profit, k.unpaidInvoices].map((m) => m.amount)).toEqual(["0.00", "0.00", "0.00", "0.00", "0.00"]);
    expect([k.cashDelta, k.revenueDelta, k.unpaidCount, k.overdueCount]).toEqual([null, null, 0, 0]);
  });

  it("count this month's movement, compare with the same days last month, and read unpaid invoices from the aging", async () => {
    balances = {
      "2026-10-31": { bank: 100_000, sales: -100_000 },
      "2026-11-08": { bank: 150_000, sales: -160_000, rent: 10_000 }, // same day last month: 60k revenue, 10k expenses
      "2026-11-30": { bank: 200_000, sales: -220_000, rent: 20_000 },
      "2026-12-08": { bank: 290_000, ar: 50_000, sales: -340_000, fx: -5_000, rent: 25_000 },
    };
    aging = { date: "2026-12-08", buckets: [], items: [{ dueDate: "2026-12-01" }, { dueDate: "2026-12-20" }], total: "50000.00" };
    const { liveFinanceKpis } = await import("./live-finance");
    const k = await liveFinanceKpis(now);
    expect(k.cash.amount).toBe("290000.00");
    expect(k.cashDelta).toBeCloseTo(45); // 200k at the end of November
    expect(k.revenue.amount).toBe("120000.00"); // 340k - 220k on the revenue account
    expect(k.expenses.amount).toBe("5000.00");
    expect(k.profit.amount).toBe("120000.00"); // 120k revenue + 5k other income - 5k expenses
    expect(k.revenueDelta).toBeCloseTo(100); // 60k on the same days of November
    expect([k.unpaidInvoices.amount, k.unpaidCount, k.overdueCount]).toEqual(["50000.00", 2, 1]);
  });

  it("chart the last six months, the current one up to today", async () => {
    balances = { "2026-11-30": { bank: 40_000, sales: -50_000, rent: 10_000 }, "2026-12-08": { bank: 70_000, sales: -90_000, rent: 20_000 } };
    const { liveRevenueExpense } = await import("./live-finance");
    const s = await liveRevenueExpense(now);
    expect(s.months).toEqual(["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
    expect(s.revenue).toEqual([0, 0, 0, 0, 50_000, 40_000]);
    expect(s.expenses).toEqual([0, 0, 0, 0, 10_000, 10_000]);
    expect(s.profit).toEqual([0, 0, 0, 0, 40_000, 30_000]);
    expect(s.cash).toEqual([0, 0, 0, 0, 40_000, 70_000]);
  });
});
