"use client";
/**
 * Salary details: every employee with the fixed monthly salary, or "Not set". The Finance duty sets it here
 * (PUT /payroll/salaries/:empId), the Director through People (PATCH /employees/:empId/pay): never their own, with a reason and
 * the usual "confirm again" step.
 */
import * as React from "react";
import { toast } from "sonner";
import { Info, Pencil, Plus, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { StatusBadge } from "@/components/shared/chips";
import { DataTable, type Column } from "@/components/shared/data-table";
import { useStepUp } from "@/components/shared/dialogs";
import { Money } from "@/components/shared/money";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { useUpdatePay } from "@/features/people/hooks";
import { useCan, useViewer } from "@/lib/auth/viewer";
import { formatMoney } from "@/lib/format";
import { useInvalidatePayroll, usePayrollSalaries } from "../hooks";
import { payrollApi } from "../api";
import { parseSalary, peopleLabel, salaryProblem } from "../logic";
import type { PayrollSalaryRowView } from "../types";
import { messageOf, PersonCell } from "./payroll-bits";

const EMPLOYEE_STATUS: Record<string, { label: string; tone: "success" | "info" | "warning" | "neutral" }> = {
  active: { label: "Active", tone: "success" },
  probation: { label: "Probation", tone: "info" },
  suspended: { label: "Suspended", tone: "warning" },
};
const employeeStatus = (status: string) => EMPLOYEE_STATUS[status] ?? { label: status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, " "), tone: "neutral" as const };

export function SalariesTab() {
  const q = usePayrollSalaries();
  const canPrepare = useCan("payroll.prepare");
  const canManagePay = useCan("people.manage_pay");
  const canEdit = canPrepare || canManagePay;
  const viewer = useViewer();
  const me = viewer?.employee.empId;
  const [editing, setEditing] = React.useState<PayrollSalaryRowView | null>(null);
  const rows = q.data;
  const notSet = rows?.filter((r) => r.fixedSalary === null).length ?? 0;

  const columns: Column<PayrollSalaryRowView>[] = [
    { key: "name", header: "Employee", sortValue: (r) => r.name, cell: (r) => <PersonCell empId={r.empId} name={r.name} /> },
    {
      key: "role",
      header: "Designation",
      hideOnMobile: true,
      sortValue: (r) => `${r.department} ${r.designation}`,
      cell: (r) => (
        <span className="grid min-w-0 leading-tight">
          <span className="truncate text-[13px]">{r.designation}</span>
          <span className="truncate text-[11.5px] text-muted-foreground">{r.department}</span>
        </span>
      ),
    },
    { key: "status", header: "Status", hideOnMobile: true, sortValue: (r) => r.employeeStatus, cell: (r) => <StatusBadge label={employeeStatus(r.employeeStatus).label} tone={employeeStatus(r.employeeStatus).tone} /> },
    {
      key: "salary",
      header: "Fixed monthly salary",
      align: "right",
      sortValue: (r) => (r.fixedSalary === null ? -1 : Number(r.fixedSalary)),
      cell: (r) => (r.fixedSalary === null ? <StatusBadge label="Not set" tone="warning" /> : <Money value={Number(r.fixedSalary)} exact className="font-semibold" />),
    },
    {
      key: "actions",
      header: <span className="sr-only">Actions</span>,
      align: "right",
      cell: (r) =>
        canEdit && r.empId !== me ? (
          <Button size="sm" variant="outline" onClick={() => setEditing(r)}>
            {r.fixedSalary === null ? <Plus /> : <Pencil />} {r.fixedSalary === null ? "Set salary" : "Edit"}
          </Button>
        ) : null,
    },
  ];

  return (
    <div className="grid gap-4">
      <div className="flex items-start gap-3 rounded-xl border border-primary/20 bg-primary/5 px-4 py-3 text-[13px]">
        <Info className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
        <div className="grid gap-0.5">
          <p>
            Payroll pays one <span className="font-medium">fixed monthly salary</span> to each person. People without a salary are left out of payroll until one is set.
          </p>
          {rows && notSet > 0 && <p className="text-muted-foreground">{peopleLabel(notSet)} without a salary right now.</p>}
          {!canEdit && <p className="text-muted-foreground">Finance and the Director change fixed salaries, never their own.</p>}
        </div>
      </div>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <DataTable
          rows={rows}
          loading={q.isPending}
          columns={columns}
          rowKey={(r) => r.empId}
          searchable
          searchText={(r) => `${r.name} ${r.empId} ${r.designation} ${r.department}`}
          searchPlaceholder="Search employees"
          initialSort={{ key: "name", dir: "asc" }}
          pageSize={25}
          empty={<EmptyState compact icon={<Wallet />} title="No employees yet" description="Employees appear here as soon as they are added in People." />}
        />
      )}
      {editing && <SalaryDialog row={editing} asFinance={canPrepare} onClose={() => setEditing(null)} />}
    </div>
  );
}

function SalaryDialog({ row, asFinance, onClose }: { row: PayrollSalaryRowView; asFinance: boolean; onClose: () => void }) {
  const updatePay = useUpdatePay();
  const reload = useInvalidatePayroll();
  const stepUp = useStepUp();
  const [amount, setAmount] = React.useState(row.fixedSalary ?? "");
  const [reason, setReason] = React.useState("");
  const [tried, setTried] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const problems = {
    amount: salaryProblem(amount) ?? undefined,
    reason: reason.trim().length >= 5 ? undefined : "Give a reason of at least 5 characters",
  };

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setTried(true);
    const value = parseSalary(amount);
    if (value === null || problems.amount || problems.reason) return;
    setBusy(true);
    try {
      // A pay change is highly confidential: the Director confirms again first (the server checks it too).
      if (!(await stepUp({ action: `Change the fixed salary of ${row.name}`, detail: "Pay changes are highly confidential and logged." }))) return;
      if (asFinance) await payrollApi.setSalary(row.empId, value.toFixed(2), reason.trim());
      else await updatePay.mutateAsync({ empId: row.empId, patch: { baseSalary: value }, reason: reason.trim() });
      await reload();
      toast.success("Fixed salary saved", { description: `${row.name}: ${formatMoney(value, { exact: true })} a month.` });
      onClose();
    } catch (e) {
      toast.error(messageOf(e, "Couldn't save the salary."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{row.fixedSalary === null ? `Set the salary of ${row.name}` : `Edit the salary of ${row.name}`}</DialogTitle>
          <DialogDescription>
            {row.empId} · {row.designation}. In PKR, per month.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <Field label="Fixed monthly salary (PKR)" htmlFor="sal-amount" required hint="The only required amount. Deductions are added month by month" error={tried ? problems.amount : undefined}>
            <Input
              id="sal-amount"
              autoFocus
              inputMode="decimal"
              className="text-right font-mono"
              placeholder="For example: 85000"
              aria-invalid={tried && !!problems.amount}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </Field>
          <Field label="Reason" htmlFor="sal-reason" required hint="Saved with the change in the audit log" error={tried ? problems.reason : undefined}>
            <Input
              id="sal-reason"
              maxLength={500}
              placeholder="For example: Yearly increment"
              aria-invalid={tried && !!problems.reason}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              Save salary
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
