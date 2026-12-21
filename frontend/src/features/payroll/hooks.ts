"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "@/lib/auth/session";
import { useCan } from "@/lib/auth/viewer";
import { payrollApi } from "./api";
import type { PayPayrollRequest, UpdatePayrollLineRequest } from "./types";

// Every key starts with "payroll", so one invalidation after any change refreshes every list and every month on screen.
export const payrollKeys = {
  all: ["payroll"] as const,
  months: (empId: string | null) => ["payroll", "months", empId] as const,
  month: (empId: string | null, month: string) => ["payroll", "month", empId, month] as const,
  salaries: (empId: string | null) => ["payroll", "salaries", empId] as const,
  mine: (empId: string | null) => ["payroll", "mine", empId] as const,
};

/** Every month that has a payroll, newest first (people with payroll.view). */
export function usePayrollMonths() {
  const empId = useSession((s) => s.empId);
  const allowed = useCan("payroll.view");
  return useQuery({ queryKey: payrollKeys.months(empId), queryFn: payrollApi.months, enabled: !!empId && allowed });
}

/** One month with its lines (people with payroll.view). A month without a payroll answers status "none". */
export function usePayrollMonth(month: string) {
  const empId = useSession((s) => s.empId);
  const allowed = useCan("payroll.view");
  return useQuery({ queryKey: payrollKeys.month(empId, month), queryFn: () => payrollApi.month(month), enabled: !!empId && allowed });
}

/** Every employee with the fixed salary, or none yet. */
export function usePayrollSalaries() {
  const empId = useSession((s) => s.empId);
  const allowed = useCan("payroll.view");
  return useQuery({ queryKey: payrollKeys.salaries(empId), queryFn: payrollApi.salaries, enabled: !!empId && allowed });
}

/** The signed-in person's own payslips (locked months only). */
export function useMyPayslips() {
  const empId = useSession((s) => s.empId);
  const allowed = useCan("payroll.view_own");
  return useQuery({ queryKey: payrollKeys.mine(empId), queryFn: payrollApi.mine, enabled: !!empId && allowed });
}

/** Reloads every payroll list and month. Used after a change, including a change of a fixed salary made through People. */
export function useInvalidatePayroll() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: payrollKeys.all });
}

export function useOpenMonth() {
  const done = useInvalidatePayroll();
  return useMutation({ mutationFn: (month: string) => payrollApi.openMonth(month), onSuccess: done });
}

export function useRefreshMonth() {
  const done = useInvalidatePayroll();
  return useMutation({ mutationFn: (month: string) => payrollApi.refresh(month), onSuccess: done });
}

export function useUpdateLine() {
  const done = useInvalidatePayroll();
  return useMutation({
    mutationFn: ({ month, lineId, input }: { month: string; lineId: string; input: UpdatePayrollLineRequest }) => payrollApi.updateLine(month, lineId, input),
    onSuccess: done,
  });
}

export function useRemoveLine() {
  const done = useInvalidatePayroll();
  return useMutation({ mutationFn: ({ month, lineId }: { month: string; lineId: string }) => payrollApi.removeLine(month, lineId), onSuccess: done });
}

export function useLockMonth() {
  const done = useInvalidatePayroll();
  return useMutation({ mutationFn: (month: string) => payrollApi.lock(month), onSuccess: done });
}

export function useReopenMonth() {
  const done = useInvalidatePayroll();
  return useMutation({ mutationFn: ({ month, reason }: { month: string; reason: string }) => payrollApi.reopen(month, reason), onSuccess: done });
}

export function usePayLine() {
  const done = useInvalidatePayroll();
  return useMutation({
    mutationFn: ({ month, lineId, input }: { month: string; lineId: string; input: PayPayrollRequest }) => payrollApi.pay(month, lineId, input),
    onSuccess: done,
  });
}

export function useUnpayLine() {
  const done = useInvalidatePayroll();
  return useMutation({ mutationFn: ({ month, lineId, reason }: { month: string; lineId: string; reason: string }) => payrollApi.unpay(month, lineId, reason), onSuccess: done });
}

export function usePayAll() {
  const done = useInvalidatePayroll();
  return useMutation({ mutationFn: ({ month, input }: { month: string; input: PayPayrollRequest }) => payrollApi.payAll(month, input), onSuccess: done });
}
