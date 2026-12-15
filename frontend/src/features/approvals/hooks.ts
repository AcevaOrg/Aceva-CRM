"use client";
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "@/lib/auth/session";
import { approvalsApi } from "./api";
import type { ApprovalItem, DecideOptions } from "./types";

export const approvalKeys = { all: ["approvals"] as const, list: (empId: string | null) => ["approvals", "list", empId] as const };

export function useApprovals() {
  const empId = useSession((s) => s.empId);
  return useQuery({ queryKey: approvalKeys.list(empId), queryFn: approvalsApi.list, enabled: !!empId });
}

/** Read-only: items waiting for approvers below the viewer (the CEO / Founder / Owner sees the whole company). */
export function useOversight() {
  const empId = useSession((s) => s.empId);
  return useQuery({ queryKey: ["approvals", "oversight", empId], queryFn: approvalsApi.oversight, enabled: !!empId });
}

/** How long the menu's badge waits after the app opens before it asks for the approvals (see useApprovalsCount). */
export const BADGE_DELAY_MS = 1500;

/**
 * The number on the menu's Approvals item. Counting what is waiting asks the server (and several modules) for the whole
 * inbox, on every page, and the screen's own data is what the person is waiting for, so the badge asks a moment later.
 * Screens that SHOW the inbox (Home, Approvals) use useApprovals and are not delayed: they share the same request.
 */
export function useApprovalsCount() {
  const empId = useSession((s) => s.empId);
  const [ready, setReady] = React.useState(false);
  React.useEffect(() => {
    const timer = setTimeout(() => setReady(true), BADGE_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  // Only the number matters here: a refetch that finds the same list must not draw the whole side bar again.
  const query = useQuery({ queryKey: approvalKeys.list(empId), queryFn: approvalsApi.list, enabled: !!empId && ready, notifyOnChangeProps: ["data"] });
  return query.data?.items.length ?? 0;
}

/**
 * Approve or reject from the inbox. Invalidates everything because an approval
 * changes the source module's data too (leave, tasks, ledger …).
 */
export function useDecide() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ item, decision, opts }: { item: ApprovalItem; decision: "approve" | "reject"; opts?: DecideOptions }) =>
      approvalsApi.decide(item, decision, opts),
    onSuccess: () => qc.invalidateQueries(),
  });
}
