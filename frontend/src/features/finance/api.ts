/**
 * The finance sections that live only on the server (docs/FINANCE-MODULE.md): daily records, record links in the general
 * ledger and the statements the Finance Manager prepares by hand. There is no in-browser demo data for them: without the
 * server the screens say they are not connected (see `FinanceLive`), so no sample figures are ever shown as real ones.
 */
import type { z } from "zod";
import type {
  BillView, createBillSchema, CreateFinanceStatementInput, createPaymentSchema, DailyExpenseInput, DailyExpenseView, DailyRecordListQuery, DailyRecordListView, DailyRecordMonthSummary,
  EntryView, FinanceInsightsView, FinanceInsightsViewKind, FinanceStatementReferenceView, FinanceStatementSummaryView, FinanceStatementType,
  FinanceStatementView, LinkableRecordView, LinkedRecordType, Page, PaymentView, UpdateBillInput, UpdateFinanceStatementInput,
} from "@aceva/contracts";
import { http, isLive } from "@/lib/api/http";

/** Whether these sections are connected to the server. */
export const FINANCE_LIVE = isLive("m9");

export interface LedgerFilters {
  from?: string;
  to?: string;
  accountId?: string;
  accountType?: string;
  status?: string;
  q?: string;
  page?: number;
}

export interface SaveRecordInput {
  id?: string;
  input: DailyExpenseInput;
  file?: File;
}

export type CreateBillInput = z.input<typeof createBillSchema>;
export type CreatePaymentInput = z.input<typeof createPaymentSchema>;

/** Every row of a paged list: the totals on the screen are added up from it. */
async function everyPage<T>(path: string, query: Record<string, string | undefined> = {}): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; page <= 50; page++) {
    const got = await http.get<Page<T>>(path, { ...query, page, pageSize: 200 });
    all.push(...got.items);
    if (!got.items.length || all.length >= got.total) break;
  }
  return all;
}

export const financeApi = {
  // ------------------------------------------------------------------------------------------------ bills
  bills: () => everyPage<BillView>("/bills"),
  createBill: (input: CreateBillInput) => http.post<BillView>("/bills", input),
  updateBill: (id: string, input: UpdateBillInput) => http.patch<BillView>(`/bills/${id}`, input),
  cancelBill: (id: string, reason: string) => http.post(`/bills/${id}/cancel`, { reason }),
  billNotes: (id: string, notes: string) => http.put<BillView>(`/bills/${id}/notes`, { notes: notes.trim() }),
  addBillFile: async (id: string, file: File) => {
    const form = new FormData();
    form.append("file", file, file.name);
    await http.upload(`/bills/${id}/receipt`, form);
  },
  receiptFile: (id: string) => http.blob(`/receipts/${id}`),
  removeReceipt: (id: string) => http.delete(`/receipts/${id}`),

  // ------------------------------------------------------------------------------------------------ payments
  paymentsMade: (partyId: string) => everyPage<PaymentView>("/payments", { partyId, direction: "made" }),
  pay: (input: CreatePaymentInput) => http.post<PaymentView>("/payments", input),
  removePayment: (id: string, reason: string) => http.post(`/payments/${id}/remove`, { reason }),

  // ------------------------------------------------------------------------------------------------ daily records
  records: (q: DailyRecordListQuery) => http.get<DailyRecordListView>("/daily-expenses/records", { ...q }),
  months: () => http.get<DailyRecordMonthSummary[]>("/daily-expenses/months"),

  /** Saves the record, then its file. A refused file leaves the record saved, and says why. */
  saveRecord: async ({ id, input, file }: SaveRecordInput): Promise<{ record: DailyExpenseView; fileProblem?: string }> => {
    const record = id ? await http.patch<DailyExpenseView>(`/daily-expenses/${id}`, input) : await http.post<DailyExpenseView>("/daily-expenses", input);
    if (!file) return { record };
    const form = new FormData();
    form.append("file", file, file.name);
    try {
      return { record: await http.upload<DailyExpenseView>(`/daily-expenses/${record.id}/invoice`, form) };
    } catch (error) {
      return { record, fileProblem: error instanceof Error ? error.message : "The file could not be added." };
    }
  },
  removeRecord: (id: string) => http.delete(`/daily-expenses/${id}`),
  recordFile: (id: string) => http.blob(`/daily-expenses/${id}/invoice`),

  // ------------------------------------------------------------------------------------------------ general ledger
  entries: (f: LedgerFilters) => http.get<Page<EntryView>>("/journal-entries", { ...f, pageSize: 50 }),
  entry: (id: string) => http.get<EntryView>(`/journal-entries/${id}`),
  finalize: (id: string) => http.post<EntryView>(`/journal-entries/${id}/submit`),
  removeDraft: (id: string) => http.delete(`/journal-entries/${id}`),
  /** Your own finalized or waiting entry goes back to draft, to be changed. */
  reopenEntry: (input: { id: string; reason: string }) => http.post(`/journal-entries/${input.id}/reopen`, { reason: input.reason }),
  /** Your own finalized or waiting entry leaves the books for good. */
  deleteEntry: (input: { id: string; reason: string }) => http.post(`/journal-entries/${input.id}/delete`, { reason: input.reason }),
  linkable: (type: LinkedRecordType, q?: string) => http.get<LinkableRecordView[]>("/journal-entries/linkable", { type, q }),
  addLink: (entryId: string, type: LinkedRecordType, id: string, confirmDuplicate?: boolean) =>
    http.post<EntryView>(`/journal-entries/${entryId}/links`, { type, id, ...(confirmDuplicate ? { confirmDuplicate } : {}) }),
  removeLink: (entryId: string, linkId: string) => http.delete(`/journal-entries/${entryId}/links/${linkId}`),

  // ------------------------------------------------------------------------------------------------ prepared statements
  statements: (type?: FinanceStatementType) => http.get<FinanceStatementSummaryView[]>("/finance-statements", { type }),
  statement: (id: string) => http.get<FinanceStatementView>(`/finance-statements/${id}`),
  reference: (from: string, to: string) => http.get<FinanceStatementReferenceView>("/finance-statements/reference", { from, to }),
  insights: (view: FinanceInsightsViewKind) => http.get<FinanceInsightsView>("/finance-statements/insights", { view }),
  createStatement: (input: CreateFinanceStatementInput) => http.post<FinanceStatementView>("/finance-statements", input),
  updateStatement: (id: string, input: UpdateFinanceStatementInput) => http.put<FinanceStatementView>(`/finance-statements/${id}`, input),
  finalizeStatement: (id: string) => http.post<FinanceStatementView>(`/finance-statements/${id}/finalize`),
  reopenStatement: (id: string, reason: string) => http.post<FinanceStatementView>(`/finance-statements/${id}/reopen`, { reason }),
  removeStatement: (id: string) => http.delete(`/finance-statements/${id}`),
};
