"use client";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isLive } from "@/lib/api/http";
import { useSession } from "@/lib/auth/session";
import { statementsApi } from "./api";
import type { FinancialStatementType } from "@aceva/contracts";
import type { NewStatementCopy, StatementCopyChange, StatementParams } from "./types";

/** `enabled: false` holds the request back (the general ledger waits until an account is chosen). */
export function useStatement(p: StatementParams, enabled = true) {
  const u = useSession((s) => s.empId);
  return useQuery({ queryKey: ["statements", "get", u, p], queryFn: () => statementsApi.get(p), enabled: !!u && enabled, placeholderData: keepPreviousData });
}

export function useStatementAccounts() {
  return useQuery({ queryKey: ["statements", "accounts"], queryFn: statementsApi.accounts, staleTime: 60_000 });
}

export function useMarkFinal() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (p: StatementParams) => statementsApi.markFinal(p), onSuccess: () => qc.invalidateQueries({ queryKey: ["statements"] }) });
}

/**
 * The first month of the finance year (the date presets depend on it). The demo keeps July and needs no request, so the screen opens at
 * once; live mode reads `GET /settings/finance`. A failed read leaves `undefined` and the screen falls back to July.
 */
export function useFinanceYearStart() {
  const u = useSession((s) => s.empId);
  return useQuery({
    queryKey: ["statements", "finance-year-start", u],
    queryFn: statementsApi.financeYearStartMonth,
    enabled: !!u,
    staleTime: 5 * 60_000,
    retry: false,
    initialData: isLive("m10") ? undefined : 7,
  });
}

/** The edited copies of one statement (`type` null while the screen shows a report). */
export function useStatementCopies(type: FinancialStatementType | null) {
  const u = useSession((s) => s.empId);
  return useQuery({ queryKey: ["statements", "copies", u, type], queryFn: () => statementsApi.copies(type!), enabled: !!u && !!type });
}

export function useStatementCopy(id: string | null) {
  const u = useSession((s) => s.empId);
  return useQuery({ queryKey: ["statements", "copy", u, id], queryFn: () => statementsApi.copy(id!), enabled: !!u && !!id });
}

/** Creates a new copy, or saves changes to an existing one. */
export function useSaveStatementCopy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { create: NewStatementCopy } | { id: string; change: StatementCopyChange }) => ("create" in v ? statementsApi.createCopy(v.create) : statementsApi.updateCopy(v.id, v.change)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["statements", "copies"] });
      qc.invalidateQueries({ queryKey: ["statements", "copy"] });
    },
  });
}

export function useDeleteStatementCopy() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (id: string) => statementsApi.deleteCopy(id), onSuccess: () => qc.invalidateQueries({ queryKey: ["statements", "copies"] }) });
}

/** The saved versions of a closed month (`enabled` only while the popover is open). */
export function useSnapshotVersions(month: string | null, enabled: boolean) {
  return useQuery({ queryKey: ["statements", "snapshots", month], queryFn: () => statementsApi.snapshots(month!), enabled: !!month && enabled });
}
