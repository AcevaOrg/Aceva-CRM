"use client";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DailyRecordListQuery, FinanceInsightsViewKind, FinanceStatementType, LinkedRecordType } from "@aceva/contracts";
import { useInvalidateFinance } from "@/features/ledger/hooks";
import { useSession } from "@/lib/auth/session";
import { financeApi, type LedgerFilters } from "./api";

// Every key starts with "ledger", so any change to the books refreshes these lists too (useInvalidateFinance).
const useUser = () => useSession((s) => s.empId);

export function useRecords(q: DailyRecordListQuery) {
  const u = useUser();
  return useQuery({ queryKey: ["ledger", "records", u, q], queryFn: () => financeApi.records(q), enabled: !!u, placeholderData: keepPreviousData });
}

export function useRecordMonths() {
  const u = useUser();
  return useQuery({ queryKey: ["ledger", "record-months", u], queryFn: financeApi.months, enabled: !!u });
}

export function useBillRows() {
  const u = useUser();
  return useQuery({ queryKey: ["ledger", "bill-rows", u], queryFn: financeApi.bills, enabled: !!u });
}

export function usePaymentsMade(partyId: string | undefined) {
  return useQuery({ queryKey: ["ledger", "payments-made", partyId], queryFn: () => financeApi.paymentsMade(partyId!), enabled: !!partyId });
}

export function useLedgerEntries(filters: LedgerFilters) {
  const u = useUser();
  return useQuery({ queryKey: ["ledger", "book", u, filters], queryFn: () => financeApi.entries(filters), enabled: !!u, placeholderData: keepPreviousData });
}

export function useEntryView(id: string | undefined) {
  return useQuery({ queryKey: ["ledger", "entry-view", id], queryFn: () => financeApi.entry(id!), enabled: !!id, retry: false });
}

export function useLinkable(type: LinkedRecordType, q: string, enabled = true) {
  return useQuery({ queryKey: ["ledger", "linkable", type, q], queryFn: () => financeApi.linkable(type, q || undefined), enabled, placeholderData: keepPreviousData });
}

export function useStatements(type?: FinanceStatementType) {
  const u = useUser();
  return useQuery({ queryKey: ["ledger", "statements", u, type ?? "all"], queryFn: () => financeApi.statements(type), enabled: !!u });
}

export function useStatement(id: string | undefined) {
  return useQuery({ queryKey: ["ledger", "statement", id], queryFn: () => financeApi.statement(id!), enabled: !!id, retry: false });
}

export function useStatementReference(from: string, to: string) {
  return useQuery({ queryKey: ["ledger", "statement-reference", from, to], queryFn: () => financeApi.reference(from, to), enabled: !!from && !!to && to >= from, placeholderData: keepPreviousData });
}

export function useFinanceInsights(view: FinanceInsightsViewKind) {
  const u = useUser();
  return useQuery({ queryKey: ["ledger", "finance-insights", u, view], queryFn: () => financeApi.insights(view), enabled: !!u, placeholderData: keepPreviousData });
}

/** A delete: reload everything except the deleted thing itself, which is still on screen and no longer exists. */
export function useFinanceDelete<R>(fn: (id: string) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (_, id) => {
      for (const key of ["ledger", "statements", "analysis", "approvals"]) qc.invalidateQueries({ queryKey: [key], predicate: (q) => !q.queryKey.includes(id) });
    },
  });
}

/** A change to the books: run it, then reload everything that shows finance figures. */
export function useFinanceAction<A, R>(fn: (a: A) => Promise<R>) {
  const done = useInvalidateFinance();
  return useMutation({ mutationFn: fn, onSuccess: done });
}
