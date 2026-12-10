"use client";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isLive } from "@/lib/api/http";
import { useSession } from "@/lib/auth/session";
import { useCan } from "@/lib/auth/viewer";
import { analysisApi } from "./api";
import { applyDraftEdit } from "./logic";
import type { DraftEditResult, DrillKind, EditField, InsightsParams, SavedViewInput, SavedViewPatch, SheetData, SheetQuery } from "./types";

const useUser = () => useSession((s) => s.empId);

/**
 * These are finance screens with a 10-minute idle limit: every request counts as activity, so nothing here refetches on a timer or
 * when the window gets focus again (the query client already turns focus refetching off). A person reloads on purpose.
 */
const NO_TIMER = { refetchInterval: false, refetchOnWindowFocus: false } as const;

/** `enabled: false` holds the request back until the finance year is known and the toolbar has a period. */
export function useSheetRows(query: SheetQuery | null) {
  const u = useUser();
  return useQuery({ queryKey: ["analysis", "rows", u, query], queryFn: () => analysisApi.rows(query!), enabled: !!u && !!query, placeholderData: keepPreviousData, ...NO_TIMER });
}

export function useSavedViews() {
  const u = useUser();
  return useQuery({ queryKey: ["analysis", "views", u], queryFn: analysisApi.views, enabled: !!u, ...NO_TIMER });
}

/**
 * The first month of the finance year (the period presets depend on it). The demo keeps July and needs no request, so the screen opens at
 * once; live mode reads `GET /settings/finance`. A failed read leaves `undefined` and the screens fall back to July.
 */
export function useFinanceYearStartMonth() {
  const u = useSession((s) => s.empId);
  return useQuery({
    queryKey: ["analysis", "finance-year-start", u],
    queryFn: analysisApi.financeYearStartMonth,
    enabled: !!u,
    staleTime: 5 * 60_000,
    retry: false,
    initialData: isLive("m11") ? undefined : 7,
    ...NO_TIMER,
  });
}

export function useInsights(p: InsightsParams) {
  const u = useUser();
  return useQuery({ queryKey: ["analysis", "insights", u, p], queryFn: () => analysisApi.insights(p), enabled: !!u, placeholderData: keepPreviousData, ...NO_TIMER });
}

export function useDrill(kind: DrillKind | null, key: string | null, p: InsightsParams) {
  return useQuery({ queryKey: ["analysis", "drill", kind, key, p], queryFn: () => analysisApi.drill(kind!, key!, p), enabled: !!kind && !!key, ...NO_TIMER });
}

/**
 * Home dashboard: finance KPI cards (spec §9.12).
 * Returns FinanceKpis: { asOf, currency, cash, cashDelta, revenue, revenueDelta, expenses, expensesDelta,
 * profit, profitDelta, unpaidInvoices, unpaidCount, overdueCount } — Money values in PKR, deltas in % (null when
 * there is nothing to compare with).
 * Revenue/expenses/profit are month to date; deltas compare with the same days last month.
 */
export function useFinanceKpis() {
  const u = useUser();
  const allowed = useCan("insights.view");
  return useQuery({ queryKey: ["analysis", "kpis", u], queryFn: () => analysisApi.kpis("PKR"), enabled: !!u && allowed, ...NO_TIMER });
}

/**
 * Home dashboard: revenue vs expenses for the last 6 months (PKR).
 * Returns MonthlySeries: { currency, months: "YYYY-MM"[], labels: "Jun"[], revenue[], expenses[], profit[], cash[] }.
 */
export function useRevenueExpenseSeries() {
  const u = useUser();
  const allowed = useCan("insights.view");
  return useQuery({ queryKey: ["analysis", "revenue-expense", u], queryFn: analysisApi.revenueExpense, enabled: !!u && allowed, ...NO_TIMER });
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ["analysis"] });
    qc.invalidateQueries({ queryKey: ["ledger"] });
    qc.invalidateQueries({ queryKey: ["statements"] });
    qc.invalidateQueries({ queryKey: ["approvals"] });
  };
}

/** Only the saved views changed: the rows and the graphs stay as they are. */
function useInvalidateViews() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["analysis", "views"] });
}

export function useSaveView() {
  const done = useInvalidateViews();
  return useMutation({ mutationFn: (v: SavedViewInput) => analysisApi.saveView(v), onSuccess: done });
}

export function useUpdateView() {
  const done = useInvalidateViews();
  return useMutation({ mutationFn: ({ id, patch }: { id: string; patch: SavedViewPatch }) => analysisApi.updateView(id, patch), onSuccess: done });
}

export function useDeleteView() {
  const done = useInvalidateViews();
  return useMutation({ mutationFn: (id: string) => analysisApi.deleteView(id), onSuccess: done });
}

export function useImportPreview() {
  return useMutation({ mutationFn: (file: File) => analysisApi.importPreview(file) });
}

export function useImportCommit() {
  const done = useInvalidate();
  return useMutation({ mutationFn: ({ file, submit }: { file: File; submit: boolean }) => analysisApi.importCommit(file, submit), onSuccess: done });
}

/**
 * A draft cell edit. The server re-creates the lines of the draft on every edit, so the answer's NEW line ids are written into the rows
 * the grid shows at once (the next edit must use them); the rows are then read again so the totals of the footer are the server's.
 */
export function useUpdateDraftLine() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ entryId, lineId, field, value }: { entryId: string; lineId: string; field: EditField; value: string }) => analysisApi.updateDraftLine(entryId, lineId, field, value),
    onSuccess: (edit: DraftEditResult) => {
      qc.setQueriesData<SheetData>({ queryKey: ["analysis", "rows"] }, (old) => (old ? applyDraftEdit(old, edit) : old));
      qc.invalidateQueries({ queryKey: ["analysis", "rows"] });
      qc.invalidateQueries({ queryKey: ["ledger"] });
      qc.invalidateQueries({ queryKey: ["approvals"] });
    },
  });
}
