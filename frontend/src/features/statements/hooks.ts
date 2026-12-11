"use client";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isLive } from "@/lib/api/http";
import { useSession } from "@/lib/auth/session";
import { statementsApi } from "./api";
import type { StatementParams } from "./types";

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

/** The saved versions of a closed month (`enabled` only while the popover is open). */
export function useSnapshotVersions(month: string | null, enabled: boolean) {
  return useQuery({ queryKey: ["statements", "snapshots", month], queryFn: () => statementsApi.snapshots(month!), enabled: !!month && enabled });
}
