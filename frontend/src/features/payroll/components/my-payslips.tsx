"use client";
/** /payroll/payslips: the signed-in person's own payslips of locked months, each as a PDF. Nobody else's payslip is on this page. */
import { Download, Receipt } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { RequireAccess } from "@/components/shared/can";
import { StatusBadge } from "@/components/shared/chips";
import { DataTable, type Column } from "@/components/shared/data-table";
import { Money } from "@/components/shared/money";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { useViewer } from "@/lib/auth/viewer";
import { formatDate, formatMonthKey } from "@/lib/dates";
import { payrollApi } from "../api";
import { useMyPayslips } from "../hooks";
import type { MyPayslipView } from "../types";
import { PayrollGate, useDownload } from "./payroll-bits";

export function MyPayslipsScreen() {
  return (
    <PayrollGate title="My payslips">
      <RequireAccess permission="payroll.view_own" mode="404">
        <MyPayslips />
      </RequireAccess>
    </PayrollGate>
  );
}

function MyPayslips() {
  const q = useMyPayslips();
  const viewer = useViewer();
  const empId = viewer?.employee.empId ?? "";
  const download = useDownload();

  const columns: Column<MyPayslipView>[] = [
    { key: "month", header: "Month", sortValue: (p) => p.month, cell: (p) => <span className="font-medium">{formatMonthKey(p.month)}</span> },
    { key: "net", header: "Net salary", align: "right", sortValue: (p) => Number(p.net), cell: (p) => <Money value={Number(p.net)} exact className="font-semibold text-primary" /> },
    {
      key: "status",
      header: "Payment",
      sortValue: (p) => p.status,
      cell: (p) => (p.status === "paid" ? <StatusBadge label={p.paidOn ? `Paid on ${formatDate(p.paidOn)}` : "Paid"} tone="success" /> : <StatusBadge label="Not paid yet" tone="warning" />),
    },
    {
      key: "download",
      header: <span className="sr-only">Payslip</span>,
      align: "right",
      cell: (p) => (
        <Button
          size="sm"
          variant="outline"
          loading={download.busy === p.month}
          aria-label={`Download the payslip for ${formatMonthKey(p.month)} as a PDF`}
          onClick={() => download.run(p.month, () => payrollApi.downloadMyPayslip(p.month, empId), "Couldn't download the payslip.")}
        >
          <Download /> Download PDF
        </Button>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="My payslips"
        description="Your fixed monthly salary and what was deducted from it, month by month. A payslip appears here once the month is locked. Only you, Finance, the Director and the CEO / Founder / Owner can see it."
        zone="work"
        seal="own"
      />
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <DataTable
          rows={q.data}
          loading={q.isPending}
          columns={columns}
          rowKey={(p) => p.lineId}
          initialSort={{ key: "month", dir: "desc" }}
          pageSize={24}
          empty={<EmptyState compact icon={<Receipt />} title="No payslips yet" description="Your first payslip appears here after Finance locks the month." />}
        />
      )}
    </>
  );
}
