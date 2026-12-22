"use client";
/** Small pieces the payroll screens share: the live gate, the status badge, the KPI card, the person cell and file downloads. */
import * as React from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout/page-header";
import { Card } from "@/components/ui/card";
import { NotConnectedYet } from "@/components/shared/demo-only-gate";
import { StatusBadge } from "@/components/shared/chips";
import { EmpChip } from "@/components/shared/emp-chip";
import { Mono } from "@/components/shared/money";
import { useLookup } from "@/hooks/use-directory";
import { cn } from "@/lib/utils";
import { PAYROLL_LIVE } from "../api";
import { MONTH_STATUS } from "../logic";
import type { PayrollMonthStatus } from "../types";

/** A payroll page: never filled with sample figures without the server. */
export function PayrollGate({ title, children }: { title: string; children: React.ReactNode }) {
  if (PAYROLL_LIVE) return <>{children}</>;
  return (
    <>
      <PageHeader title={title} />
      <NotConnectedYet title={title} />
    </>
  );
}

export const messageOf = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

export function MonthStatusBadge({ status }: { status: PayrollMonthStatus }) {
  const s = MONTH_STATUS[status];
  return <StatusBadge label={s.label} tone={s.tone} />;
}

/**
 * One KPI of the payroll dashboard: white card with a blue accent. `featured` is the one number the page is about (the net
 * salaries payable): a solid blue card with white text.
 */
export function KpiCard({
  label,
  value,
  hint,
  icon,
  featured,
  className,
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  icon: React.ReactNode;
  featured?: boolean;
  className?: string;
}) {
  return (
    <Card className={cn("relative overflow-hidden", featured ? "border-primary bg-primary text-primary-foreground" : "border-primary/15", className)}>
      {!featured && <span className="absolute inset-x-0 top-0 h-0.5 bg-primary" aria-hidden />}
      <div className="px-5 py-4">
        <div className="flex items-center justify-between gap-2">
          <p className={cn("text-[12.5px] font-medium", featured ? "text-primary-foreground/80" : "text-muted-foreground")}>{label}</p>
          <span className={cn("grid size-8 place-content-center rounded-lg [&_svg]:size-4", featured ? "bg-primary-foreground/15" : "bg-primary/10 text-primary")}>{icon}</span>
        </div>
        <div className="mt-2 text-[24px] font-semibold leading-tight tracking-tight tabular">{value}</div>
        {hint && <div className={cn("mt-1 text-[12px]", featured ? "text-primary-foreground/80" : "text-muted-foreground")}>{hint}</div>}
      </div>
    </Card>
  );
}

/**
 * A person of the payroll: the usual chip (avatar, name, Emp-ID, hover card) when the directory knows them, and just the name
 * and Emp-ID when it does not (somebody who has left is not in it, but their past months still show).
 */
export function PersonCell({ empId, name }: { empId: string; name: string }) {
  const lookup = useLookup();
  if (lookup.employee(empId)) return <EmpChip empId={empId} />;
  return (
    <span className="grid min-w-0 leading-tight">
      <span className="truncate text-[13px] font-medium">{name}</span>
      <Mono className="text-[11.5px] text-muted-foreground">{empId}</Mono>
    </span>
  );
}

/** Runs a file download and says so when it fails. `busy` is the key of the download in progress. */
export function useDownload() {
  const [busy, setBusy] = React.useState<string | null>(null);
  const run = React.useCallback(async (key: string, task: () => Promise<void>, failure: string) => {
    setBusy(key);
    try {
      await task();
    } catch (e) {
      toast.error(messageOf(e, failure));
    } finally {
      setBusy(null);
    }
  }, []);
  return { busy, run };
}
