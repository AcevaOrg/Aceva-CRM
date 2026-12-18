"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { TodayResponse } from "@aceva/contracts";
import { analysisApi } from "@/features/analysis/api";
import { liveAttendanceApi } from "@/features/attendance/live-api";
import { liveTodayKey } from "@/features/attendance/today";
import { useSession } from "@/lib/auth/session";
import { useCan } from "@/lib/auth/viewer";
import { homeApi } from "./api";
import { HOME_FINANCE_LIVE, HOME_LIVE } from "./live";

export const homeKeys = { dashboard: ["home", "dashboard"] as const };

/** The one call behind the live Home page, read again every 60 s. (The query cache is emptied whenever a person is signed out.) */
export function useHomeDashboard() {
  const u = useSession((s) => s.empId);
  return useQuery({ queryKey: homeKeys.dashboard, queryFn: homeApi.dashboard, enabled: HOME_LIVE && !!u, refetchInterval: 60_000 });
}

/** Call after a button on the Home page changed something in a module. In the demo there is nothing to read again. */
export function useRefreshHomeDashboard() {
  const qc = useQueryClient();
  return React.useCallback(() => void qc.invalidateQueries({ queryKey: homeKeys.dashboard }), [qc]);
}

/**
 * Check in and check out call Module 7 (from the Home card, the top bar or the command palette). When today's record changes, the home
 * data is read again. This only listens to the record the top bar already holds (`enabled: false`): it never requests anything itself.
 */
export function useRefreshHomeOnCheckChange() {
  const u = useSession((s) => s.empId);
  const { data } = useQuery<TodayResponse>({ queryKey: liveTodayKey(u), queryFn: liveAttendanceApi.today, enabled: false });
  const refresh = useRefreshHomeDashboard();
  // Every check-in and check-out changes it (many sessions a day): the number of sessions and whether one is open are part of it.
  const stamp = data ? `${data.date}|${data.checkIn ?? ""}|${data.checkOut ?? ""}|${data.sessions?.length ?? 0}|${data.openSession ? 1 : 0}` : null;
  const seen = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (stamp === null) return;
    if (seen.current !== null && seen.current !== stamp) refresh();
    seen.current = stamp;
  }, [stamp, refresh]);
}

/**
 * The finance cards of the live Home. Module 11's routes are finance screens with a 10-minute idle limit, where every request counts as
 * activity: they are read when the card appears and at no other time (no timer, nothing on window focus or reconnect). No automatic
 * retry either, because the server records a refused attempt.
 */
const ON_MOUNT_ONLY = { refetchInterval: false, refetchOnWindowFocus: false, refetchOnReconnect: false, retry: false } as const;

export function useHomeFinanceKpis() {
  const u = useSession((s) => s.empId);
  const allowed = useCan("insights.view");
  return useQuery({ queryKey: ["analysis", "kpis", u], queryFn: () => analysisApi.kpis("PKR"), enabled: HOME_FINANCE_LIVE && !!u && allowed, ...ON_MOUNT_ONLY });
}

export function useHomeRevenueExpense() {
  const u = useSession((s) => s.empId);
  const allowed = useCan("insights.view");
  return useQuery({ queryKey: ["analysis", "revenue-expense", u], queryFn: () => analysisApi.revenueExpense(), enabled: HOME_FINANCE_LIVE && !!u && allowed, ...ON_MOUNT_ONLY });
}
