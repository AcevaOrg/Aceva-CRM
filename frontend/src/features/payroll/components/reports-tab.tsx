"use client";
/** Reports: every month that has a payroll, side by side, with the month report as PDF or CSV. A row opens the month. */
import { Download, FileText, FolderOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/shared/data-table";
import { Money, Mono } from "@/components/shared/money";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { useCan } from "@/lib/auth/viewer";
import { formatMonthKey } from "@/lib/dates";
import { payrollApi } from "../api";
import { usePayrollMonths } from "../hooks";
import type { PayrollMonthListItemView, PayrollReportFormat } from "../types";
import { MonthStatusBadge, useDownload } from "./payroll-bits";

export function ReportsTab({ onOpen }: { onOpen: (month: string) => void }) {
  const q = usePayrollMonths();
  const canExport = useCan("payroll.view");
  const download = useDownload();

  const file = (m: PayrollMonthListItemView, format: PayrollReportFormat) => (
    <Button
      size="sm"
      variant="outline"
      loading={download.busy === `${m.month}-${format}`}
      aria-label={`${format === "pdf" ? "PDF report" : "CSV"} for ${formatMonthKey(m.month)}`}
      onClick={(e) => {
        e.stopPropagation(); // the row opens the month; this button only downloads
        void download.run(`${m.month}-${format}`, () => payrollApi.downloadReport(m.month, format), "Couldn't download the report.");
      }}
    >
      {format === "pdf" ? <FileText /> : <Download />} {format === "pdf" ? "PDF" : "CSV"}
    </Button>
  );

  const columns: Column<PayrollMonthListItemView>[] = [
    {
      key: "month",
      header: "Month",
      sortValue: (m) => m.month,
      cell: (m) => (
        <span className="grid leading-tight">
          <span className="font-medium text-primary">{formatMonthKey(m.month)}</span>
          <Mono className="text-[11.5px] text-muted-foreground">{m.number}</Mono>
        </span>
      ),
    },
    { key: "status", header: "Status", sortValue: (m) => m.status, cell: (m) => <MonthStatusBadge status={m.status} /> },
    { key: "employees", header: "Employees", align: "right", sortValue: (m) => m.totals.employees, cell: (m) => <span className="tabular">{m.totals.employees}</span> },
    { key: "fixed", header: "Fixed salaries", align: "right", sortValue: (m) => Number(m.totals.fixedSalary), cell: (m) => <Money value={Number(m.totals.fixedSalary)} exact /> },
    { key: "deductions", header: "Deductions", align: "right", hideOnMobile: true, sortValue: (m) => Number(m.totals.deductions), cell: (m) => <Money value={Number(m.totals.deductions)} exact /> },
    { key: "net", header: "Net salaries", align: "right", sortValue: (m) => Number(m.totals.net), cell: (m) => <Money value={Number(m.totals.net)} exact className="font-semibold text-primary" /> },
    {
      key: "paid",
      header: "Paid",
      align: "right",
      hideOnMobile: true,
      sortValue: (m) => Number(m.totals.paidAmount),
      cell: (m) => (
        <span className="grid justify-items-end leading-tight">
          <Money value={Number(m.totals.paidAmount)} exact />
          <span className="text-[11.5px] text-muted-foreground">
            {m.totals.paidCount} of {m.totals.employees}
          </span>
        </span>
      ),
    },
    ...(canExport
      ? [
          {
            key: "files",
            header: <span className="sr-only">Reports</span>,
            align: "right" as const,
            cell: (m: PayrollMonthListItemView) => (
              <span className="inline-flex items-center justify-end gap-1.5">
                {file(m, "pdf")}
                {file(m, "csv")}
              </span>
            ),
          },
        ]
      : []),
  ];

  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  return (
    <div className="grid gap-3">
      <p className="text-[13px] text-muted-foreground">Every month that has a payroll, newest first. Select a month to open it.</p>
      <DataTable
        rows={q.data}
        loading={q.isPending}
        columns={columns}
        rowKey={(m) => m.month}
        onRowClick={(m) => onOpen(m.month)}
        initialSort={{ key: "month", dir: "desc" }}
        pageSize={24}
        empty={<EmptyState compact icon={<FolderOpen />} title="No payroll months yet" description="Open the first month in Monthly payroll. It appears here with its report." />}
      />
    </div>
  );
}
