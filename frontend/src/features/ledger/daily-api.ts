/**
 * Daily expenses: everyday costs written down one by one, added to the accounts once their month is over. Mock mode keeps
 * them in the browser; live mode (NEXT_PUBLIC_LIVE_MODULES contains m9) uses the endpoints named below, where the server
 * decides what may still be changed.
 */
import type { DailyExpenseInput, DailyExpenseMonthView, DailyExpenseView, RecordDailyExpensesInput } from "@aceva/contracts";
import { http, isLive } from "@/lib/api/http";
import { ApiError, mock, notFound } from "@/lib/api/mock";
import { getViewer } from "@/lib/auth/viewer";
import { monthKey, pkCalendarDay } from "@/lib/dates";
import { uid } from "@/lib/utils";
import { m2, num } from "./logic";
import { findEntry, saveEntry } from "./store";

export interface SaveDailyExpense {
  /** Missing for a new expense. */
  id?: string;
  input: DailyExpenseInput;
  /** The invoice chosen in the form, if any. */
  file?: File;
}

export interface SavedDailyExpense {
  expense: DailyExpenseView;
  /** The expense is saved, but its invoice could not be added. Saving again would add the expense twice, so this is not an error. */
  invoiceProblem?: string;
}

const liveApi = {
  /** GET /daily-expenses?month */
  month: (month: string) => http.get<DailyExpenseMonthView>("/daily-expenses", { month }),

  /** POST /daily-expenses (or PATCH /daily-expenses/:id), then POST /daily-expenses/:id/invoice when a file was chosen */
  save: async ({ id, input, file }: SaveDailyExpense): Promise<SavedDailyExpense> => {
    const expense = id ? await http.patch<DailyExpenseView>(`/daily-expenses/${id}`, input) : await http.post<DailyExpenseView>("/daily-expenses", input);
    if (!file) return { expense };
    const form = new FormData();
    form.append("file", file, file.name);
    try {
      return { expense: await http.upload<DailyExpenseView>(`/daily-expenses/${expense.id}/invoice`, form) };
    } catch (error) {
      return { expense, invoiceProblem: error instanceof Error ? error.message : "The invoice could not be added." };
    }
  },

  /** DELETE /daily-expenses/:id */
  remove: async (id: string): Promise<void> => {
    await http.delete(`/daily-expenses/${id}`);
  },

  /** GET /daily-expenses/:id/invoice */
  invoice: (id: string) => http.blob(`/daily-expenses/${id}/invoice`),

  /** POST /daily-expenses/months/:month/record */
  record: (month: string, input: RecordDailyExpensesInput) => http.post<DailyExpenseMonthView>(`/daily-expenses/months/${month}/record`, input),
};

// ------------------------------------------------------------------------------------------------ demo (no server)

const rows: DailyExpenseView[] = [];
const files = new Map<string, File>();
/** month -> the ledger entry that holds it */
const recorded = new Map<string, string>();

function guard(change = false) {
  const v = getViewer();
  if (!v.can(change ? "finance.entry_create" : "finance.view")) notFound("Page");
  return v;
}

function entryOf(month: string) {
  const id = recorded.get(month);
  const e = id ? findEntry(id) : undefined;
  return e && (e.status === "pending_approval" || e.status === "posted") ? e : undefined;
}

function assertUnlocked(month: string) {
  if (entryOf(month)) throw new ApiError("conflict", "This month is already recorded in the accounts, so its expenses cannot change.");
}

function monthView(month: string): DailyExpenseMonthView {
  const items = rows.filter((r) => r.date.startsWith(month)).sort((a, b) => a.date.localeCompare(b.date));
  const entry = entryOf(month);
  const over = month < monthKey();
  return {
    month,
    state: entry ? (entry.status === "posted" ? "recorded" : "waiting") : over && items.length ? "ready" : "open",
    total: m2(items.reduce((s, r) => s + num(r.amount), 0)),
    items,
    entryId: entry?.id ?? null,
    entryNumber: entry?.number ?? null,
    rejectedReason: null,
    unrecordedMonths: [...new Set(rows.map((r) => r.date.slice(0, 7)))].filter((m) => m < monthKey() && !entryOf(m)).sort(),
  };
}

const demoApi: typeof liveApi = {
  month: (month) => mock(() => (guard(), monthView(month))),

  save: ({ id, input, file }) =>
    mock(() => {
      guard(true);
      if (input.date > pkCalendarDay()) throw new ApiError("validation", "An expense cannot be dated after today.");
      assertUnlocked(input.date.slice(0, 7));
      let expense = id ? rows.find((r) => r.id === id) : undefined;
      if (id && !expense) notFound("Expense");
      if (expense) {
        assertUnlocked(expense.date.slice(0, 7));
        Object.assign(expense, { ...input, amount: m2(num(input.amount)) });
      } else {
        expense = {
          id: uid("dx"),
          number: `DR-${input.date.slice(0, 4)}-${String(rows.length + 1).padStart(4, "0")}`,
          date: input.date,
          title: input.title,
          amount: m2(num(input.amount)),
          invoice: null,
          type: input.type ?? "expense",
          category: input.category ?? null,
          description: input.description ?? null,
          paymentStatus: input.paymentStatus ?? "paid",
          paidOn: input.paidOn ?? null,
          paymentMethod: input.paymentMethod ?? null,
          ledgerEntries: [],
        };
        rows.push(expense);
      }
      if (file) {
        files.set(expense.id, file);
        expense.invoice = { fileName: file.name, mimeType: file.type, sizeBytes: file.size };
      }
      return { expense };
    }),

  remove: (id) =>
    mock(() => {
      guard(true);
      const i = rows.findIndex((r) => r.id === id);
      if (i < 0) notFound("Expense");
      assertUnlocked(rows[i].date.slice(0, 7));
      rows.splice(i, 1);
    }),

  invoice: (id) =>
    mock<Blob>(() => {
      guard();
      const file = files.get(id);
      if (!file) notFound("Invoice");
      return file;
    }),

  record: (month, input) =>
    mock(() => {
      const v = guard(true);
      assertUnlocked(month);
      const view = monthView(month);
      if (view.state !== "ready") throw new ApiError("conflict", "A month can be recorded after it ends.");
      const entry = saveEntry(
        {
          date: `${month}-28`,
          description: `Daily expenses (${view.items.length} item${view.items.length === 1 ? "" : "s"})`,
          currency: "PKR",
          exchangeRate: "1",
          source: "daily_expense",
          lines: [
            ...view.items.map((r) => ({ accountId: input.expenseAccountId, debit: r.amount, credit: "0.00" })),
            { accountId: input.paidFromAccountId, debit: "0.00", credit: view.total },
          ],
          submit: true,
        },
        v.employee.empId,
      );
      recorded.set(month, entry.id);
      return monthView(month);
    }),
};

export const dailyApi: typeof liveApi = isLive("m9") ? liveApi : demoApi;
