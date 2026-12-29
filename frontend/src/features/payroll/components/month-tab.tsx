"use client";
/**
 * Monthly payroll: pick a month, open it, edit the optional deductions, lock it, then mark each salary paid.
 * Net salary = fixed salary - advance salary - income tax - other deductions (the server calculates; this only shows it).
 */
import * as React from "react";
import { toast } from "sonner";
import { Banknote, CalendarPlus, ChevronLeft, ChevronRight, CircleAlert, Download, FileText, Lock, LockOpen, Pencil, RefreshCw, Scale, Trash2, Undo2, Users, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/controls";
import { StatusBadge } from "@/components/shared/chips";
import { DataTable, type Column } from "@/components/shared/data-table";
import { useReason } from "@/components/shared/dialogs";
import { Money, Mono } from "@/components/shared/money";
import { CardsSkeleton, EmptyState, ErrorState, ListSkeleton } from "@/components/shared/states";
import { useCan } from "@/lib/auth/viewer";
import { companyMonthKey, formatDate, formatMonthKey } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import { payrollApi } from "../api";
import { useLockMonth, useOpenMonth, usePayrollMonth, usePayrollMonths, useRefreshMonth, useReopenMonth, useUnpayLine } from "../hooks";
import { EARLIEST_MONTH, isZero, lineHours, MONTH_STATUS, monthActions, monthChoices, payMethodLabel, peopleLabel, shiftMonth } from "../logic";
import type { PayrollLineView, PayrollMonthDetailView, PayrollMonthStatus } from "../types";
import { EditLineDialog, LockDialog, PayDialog, RemoveLineDialog, type PayTarget } from "./line-dialogs";
import { KpiCard, messageOf, MonthStatusBadge, PersonCell, useDownload } from "./payroll-bits";

/** The figures need the room, so the columns after the name sit closer together (the table fits at 1280 px and wider). */
function snug(columns: Column<PayrollLineView>[]): Column<PayrollLineView>[] {
  return columns.map((c, i) => (i === 0 ? c : { ...c, className: cn("px-2", c.className), headerClassName: cn("px-2", c.headerClassName) }));
}

export function MonthTab({ month, setMonth, onOpenSalaries }: { month: string; setMonth: (month: string) => void; onOpenSalaries: () => void }) {
  const q = usePayrollMonth(month);
  const months = usePayrollMonths();
  const current = companyMonthKey();
  const listed = months.data ?? [];
  const choices = monthChoices(listed.map((m) => m.month), current, month);

  const bar = (
    <MonthBar
      month={month}
      current={current}
      choices={choices}
      statusOf={(m) => listed.find((x) => x.month === m)?.status}
      setMonth={setMonth}
      detail={q.data}
    />
  );

  if (q.isPending) {
    return (
      <div className="grid gap-5">
        {bar}
        <CardsSkeleton count={4} />
        <ListSkeleton rows={6} />
      </div>
    );
  }
  if (q.isError) {
    return (
      <div className="grid gap-5">
        {bar}
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      </div>
    );
  }
  return <MonthBody key={month} detail={q.data} month={month} bar={bar} onOpenSalaries={onOpenSalaries} />;
}

/* --------------------------------------------------------------------------------------------------------------------- bar */

function MonthBar({
  month,
  current,
  choices,
  statusOf,
  setMonth,
  detail,
}: {
  month: string;
  current: string;
  choices: string[];
  statusOf: (month: string) => PayrollMonthStatus | undefined;
  setMonth: (month: string) => void;
  detail?: PayrollMonthDetailView;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="icon" variant="outline" aria-label="Previous month" disabled={month <= EARLIEST_MONTH} onClick={() => setMonth(shiftMonth(month, -1))}>
        <ChevronLeft />
      </Button>
      <NativeSelect aria-label="Payroll month" className="w-56" value={month} onChange={(e) => setMonth(e.target.value)}>
        {choices.map((m) => {
          const status = statusOf(m);
          return (
            <option key={m} value={m}>
              {formatMonthKey(m)}
              {status ? ` · ${MONTH_STATUS[status].label}` : ""}
            </option>
          );
        })}
      </NativeSelect>
      <Button size="icon" variant="outline" aria-label="Next month" disabled={month >= current} onClick={() => setMonth(shiftMonth(month, 1))}>
        <ChevronRight />
      </Button>
      {month !== current && (
        <Button size="sm" variant="ghost" onClick={() => setMonth(current)}>
          This month
        </Button>
      )}
      {detail && (
        <>
          <MonthStatusBadge status={detail.status} />
          {detail.number && <Mono className="text-[12px] text-muted-foreground">{detail.number}</Mono>}
        </>
      )}
    </div>
  );
}

/* --------------------------------------------------------------------------------------------------------------------- body */

function MonthBody({ detail, month, bar, onOpenSalaries }: { detail: PayrollMonthDetailView; month: string; bar: React.ReactNode; onOpenSalaries: () => void }) {
  const canPrepare = useCan("payroll.prepare");
  const canExport = useCan("payroll.view");
  const can = monthActions(detail, { prepare: canPrepare, exportFiles: canExport });
  const askReason = useReason();
  const openMonth = useOpenMonth();
  const refresh = useRefreshMonth();
  const lock = useLockMonth();
  const reopen = useReopenMonth();
  const unpay = useUnpayLine();
  const download = useDownload();
  const [editing, setEditing] = React.useState<PayrollLineView | null>(null);
  const [removing, setRemoving] = React.useState<PayrollLineView | null>(null);
  const [paying, setPaying] = React.useState<PayTarget | null>(null);
  const [locking, setLocking] = React.useState(false);

  const { status, totals, missingEmployees } = detail;
  const label = formatMonthKey(month);
  const frozen = status === "locked" || status === "paid";

  const doOpen = async () => {
    try {
      const res = await openMonth.mutateAsync(month);
      toast.success(`Payroll opened for ${label}`, { description: peopleLabel(res.totals.employees) });
    } catch (e) {
      toast.error(messageOf(e, "Couldn't open this month."));
    }
  };

  const doRefresh = async () => {
    try {
      const res = await refresh.mutateAsync(month);
      const added = res.totals.employees - totals.employees;
      toast.success(added > 0 ? `${peopleLabel(added)} added to ${label}` : "Everybody is already in this month");
    } catch (e) {
      toast.error(messageOf(e, "Couldn't refresh the employees."));
    }
  };

  const doLock = async () => {
    try {
      await lock.mutateAsync(month);
      toast.success(`${label} is locked`, { description: "Salaries can now be marked as paid." });
      setLocking(false);
    } catch (e) {
      toast.error(messageOf(e, "Couldn't lock this month."));
    }
  };

  const doReopen = async () => {
    const reason = await askReason({
      title: `Open ${label} again`,
      description: "The amounts can be changed again until you lock the month. The reason is saved in the audit log.",
      confirmLabel: "Open again",
      minLength: 5,
      placeholder: "For example: Wrong advance entered for one employee",
    });
    if (!reason) return;
    try {
      await reopen.mutateAsync({ month, reason });
      toast.success(`${label} is open again`);
    } catch (e) {
      toast.error(messageOf(e, "Couldn't open this month again."));
    }
  };

  const doUnpay = async (line: PayrollLineView) => {
    const reason = await askReason({
      title: `Mark ${line.name} as unpaid`,
      description: "This takes the payment record back. The reason is saved in the audit log.",
      confirmLabel: "Mark as unpaid",
      minLength: 5,
      placeholder: "For example: Paid by mistake, the transfer failed",
    });
    if (!reason) return;
    try {
      await unpay.mutateAsync({ month, lineId: line.id, reason });
      toast.success(`${line.name} is marked as unpaid`);
    } catch (e) {
      toast.error(messageOf(e, "Couldn't mark the salary as unpaid."));
    }
  };

  const columns: Column<PayrollLineView>[] = [
    {
      key: "name",
      header: "Employee",
      sortValue: (l) => l.name,
      cell: (l) => (
        <div className="grid min-w-0 gap-0.5">
          <PersonCell empId={l.empId} name={l.name} />
          {l.note && <span className="max-w-[16rem] truncate text-[11.5px] italic text-muted-foreground">Note: {l.note}</span>}
        </div>
      ),
    },
    {
      key: "role",
      header: "Designation",
      hideOnMobile: true,
      className: "hidden 2xl:table-cell",
      headerClassName: "hidden 2xl:table-cell",
      sortValue: (l) => `${l.department} ${l.designation}`,
      cell: (l) => (
        <span className="grid min-w-0 leading-tight">
          <span className="truncate text-[13px]">{l.designation}</span>
          <span className="truncate text-[11.5px] text-muted-foreground">{l.department}</span>
        </span>
      ),
    },
    { key: "fixed", header: "Fixed salary", align: "right", sortValue: (l) => Number(l.fixedSalary), cell: (l) => <Money value={Number(l.fixedSalary)} exact /> },
    { key: "advance", header: "Advance", align: "right", sortValue: (l) => Number(l.advance), cell: (l) => <Deduction value={l.advance} /> },
    { key: "tax", header: "Income tax", align: "right", sortValue: (l) => Number(l.tax), cell: (l) => <Deduction value={l.tax} /> },
    { key: "other", header: "Other deductions", align: "right", sortValue: (l) => Number(l.other), cell: (l) => <Deduction value={l.other} /> },
    { key: "net", header: "Net salary", align: "right", sortValue: (l) => Number(l.net), cell: (l) => <Money value={Number(l.net)} exact className="font-semibold text-primary" /> },
    {
      // Attendance hours of the month: information only, nothing is paid or deducted for them.
      key: "hours",
      header: "Hours worked",
      hideOnMobile: true,
      sortValue: (l) => lineHours(l).sortValue,
      cell: (l) => {
        const h = lineHours(l);
        return (
          <span className="grid min-w-0 leading-tight" title="Attendance hours of the month, for information only. Refresh the month to bring them up to date. A locked month keeps the hours as they were when it was locked.">
            <span className={cn("whitespace-nowrap text-[13px]", h.sortValue < 0 && "text-muted-foreground")}>{h.main}</span>
            {h.detail && <span className="whitespace-nowrap text-[11.5px] text-muted-foreground">{h.detail}</span>}
          </span>
        );
      },
    },
    {
      key: "payment",
      header: "Payment",
      sortValue: (l) => (l.payment ? 1 : 0),
      cell: (l) =>
        !frozen ? (
          <span className="text-[12.5px] text-muted-foreground">After lock</span>
        ) : l.payment ? (
          <div className="grid justify-items-start gap-0.5">
            <StatusBadge label="Paid" tone="success" />
            <span className="max-w-[11rem] truncate text-[11.5px] text-muted-foreground" title={`${formatDate(l.payment.paidOn)} · ${payMethodLabel(l.payment.method)}${l.payment.reference ? ` · ${l.payment.reference}` : ""}`}>
              {formatDate(l.payment.paidOn)} · {payMethodLabel(l.payment.method)}
              {l.payment.reference ? ` · ${l.payment.reference}` : ""}
            </span>
          </div>
        ) : (
          <StatusBadge label="Unpaid" tone="warning" />
        ),
    },
    {
      key: "actions",
      header: <span className="sr-only">Actions</span>,
      align: "right",
      cell: (l) => (
        <span className="inline-flex items-center justify-end gap-1">
          {can.editLines && (
            <>
              <Button size="icon-sm" variant="ghost" aria-label={`Edit ${l.name}`} onClick={() => setEditing(l)}>
                <Pencil />
              </Button>
              <Button size="icon-sm" variant="ghost" aria-label={`Remove ${l.name} from ${label}`} onClick={() => setRemoving(l)}>
                <Trash2 />
              </Button>
            </>
          )}
          {can.payLines &&
            (l.payment ? (
              <Button size="icon-sm" variant="ghost" aria-label={`Mark ${l.name} as unpaid`} title="Mark as unpaid" onClick={() => doUnpay(l)}>
                <Undo2 />
              </Button>
            ) : (
              <Button size="sm" variant="outline" onClick={() => setPaying({ kind: "one", line: l })}>
                Pay
              </Button>
            ))}
          {can.payslips && (
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Download the payslip of ${l.name}`}
              title={detail.status === "open" ? "Draft payslip (PDF): the month is not locked yet" : "Payslip (PDF)"}
              loading={download.busy === `slip-${l.id}`}
              onClick={() => download.run(`slip-${l.id}`, () => payrollApi.downloadPayslip(month, l.id, l.empId, detail.status === "open"), "Couldn't download the payslip.")}
            >
              <FileText /> Slip
            </Button>
          )}
        </span>
      ),
    },
  ];

  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        {bar}
        <div className="flex flex-wrap items-center gap-2">
          {can.open && (
            <Button loading={openMonth.isPending} onClick={doOpen} disabled={missingEmployees === 0}>
              <CalendarPlus /> Open payroll for {label}
            </Button>
          )}
          {can.refresh && (
            <Button variant="outline" loading={refresh.isPending} disabled={missingEmployees === 0} onClick={doRefresh}>
              <RefreshCw /> Refresh employees{missingEmployees > 0 ? ` (${missingEmployees} missing)` : ""}
            </Button>
          )}
          {can.lock && (
            <Button onClick={() => setLocking(true)}>
              <Lock /> Lock month
            </Button>
          )}
          {can.payAll && (
            <Button onClick={() => setPaying({ kind: "all", count: totals.unpaidCount, amount: totals.unpaidAmount })}>
              <Banknote /> Mark all as paid
            </Button>
          )}
          {can.reopen && (
            <Button variant="outline" loading={reopen.isPending} disabled={!!can.reopenBlocked} title={can.reopenBlocked ?? undefined} onClick={doReopen}>
              <LockOpen /> Open again
            </Button>
          )}
          {can.report && (
            <>
              <Button variant="outline" loading={download.busy === "pdf"} onClick={() => download.run("pdf", () => payrollApi.downloadReport(month, "pdf"), "Couldn't download the report.")}>
                <FileText /> Report (PDF)
              </Button>
              <Button variant="outline" loading={download.busy === "csv"} onClick={() => download.run("csv", () => payrollApi.downloadReport(month, "csv"), "Couldn't download the report.")}>
                <Download /> CSV
              </Button>
            </>
          )}
        </div>
      </div>

      {status === "none" ? (
        <NotOpened label={label} people={missingEmployees} canOpen={can.open} onOpenSalaries={onOpenSalaries} />
      ) : (
        <>
          <MonthNotes detail={detail} blocked={can.reopenBlocked} />
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <KpiCard label="Total employees" value={totals.employees} icon={<Users />} hint={`In ${label}`} />
            <KpiCard label="Fixed salaries" value={<Money value={Number(totals.fixedSalary)} />} icon={<Wallet />} hint="Before any deduction" />
            <KpiCard
              label="Deductions"
              value={<Money value={Number(totals.deductions)} />}
              icon={<Scale />}
              hint={`Advance ${formatMoney(Number(totals.advance))} · Tax ${formatMoney(Number(totals.tax))} · Other ${formatMoney(Number(totals.other))}`}
            />
            <KpiCard featured label="Net salaries payable" value={<Money value={Number(totals.net)} />} icon={<Banknote />} hint="Fixed salaries minus deductions" />
          </div>
          {frozen && (
            <div className="grid gap-3 sm:grid-cols-2">
              <KpiCard
                label="Paid"
                value={<Money value={Number(totals.paidAmount)} />}
                icon={<Banknote />}
                hint={`${totals.paidCount} of ${totals.employees} salaries paid`}
              />
              <KpiCard
                label="Unpaid"
                value={<Money value={Number(totals.unpaidAmount)} />}
                icon={<Wallet />}
                hint={totals.unpaidCount ? `${totals.unpaidCount} salaries still to pay` : "Everybody is paid"}
              />
            </div>
          )}
          <DataTable
            rows={detail.lines}
            columns={snug(columns)}
            rowKey={(l) => l.id}
            searchable
            searchText={(l) => `${l.name} ${l.empId} ${l.designation} ${l.department}`}
            searchPlaceholder="Search employees"
            initialSort={{ key: "name", dir: "asc" }}
            pageSize={25}
            empty={<EmptyState compact icon={<Users />} title="Nobody is in this month" description={can.refresh ? "Use “Refresh employees” to add the people who have a fixed salary." : undefined} />}
            footer={
              <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-t border-border bg-primary/5 px-4 py-2.5 text-[13px]">
                <span className="font-medium">Total for {peopleLabel(totals.employees)}</span>
                <span className="flex flex-wrap items-center gap-x-5 gap-y-1">
                  <span className="text-muted-foreground">
                    Fixed <Money value={Number(totals.fixedSalary)} exact className="text-foreground" />
                  </span>
                  <span className="text-muted-foreground">
                    Deductions <Money value={Number(totals.deductions)} exact className="text-foreground" />
                  </span>
                  <span className="font-semibold">
                    Net <Money value={Number(totals.net)} exact className="text-primary" />
                  </span>
                </span>
              </div>
            }
          />
        </>
      )}

      {editing && <EditLineDialog month={month} line={editing} onClose={() => setEditing(null)} />}
      {removing && <RemoveLineDialog month={month} line={removing} onClose={() => setRemoving(null)} />}
      {paying && <PayDialog month={month} target={paying} onClose={() => setPaying(null)} />}
      {locking && <LockDialog month={month} people={totals.employees} net={totals.net} pending={lock.isPending} onConfirm={doLock} onClose={() => setLocking(false)} />}
    </div>
  );
}

/** An optional amount: a dash when there is none, so the table shows only what was deducted. */
function Deduction({ value }: { value: string }) {
  return isZero(value) ? <span className="text-muted-foreground">—</span> : <Money value={Number(value)} exact />;
}

/** What the state means, who locked it, why it was opened again, and who is missing from it. */
function MonthNotes({ detail, blocked }: { detail: PayrollMonthDetailView; blocked: string | null }) {
  const { status, missingEmployees } = detail;
  const lines: { key: string; text: React.ReactNode; warn?: boolean }[] = [{ key: "meaning", text: MONTH_STATUS[status].meaning }];
  if ((status === "locked" || status === "paid") && detail.lockedAt) {
    lines.push({ key: "locked", text: `Locked on ${formatDate(detail.lockedAt)}${detail.lockedBy ? ` by ${detail.lockedBy.name}` : ""}.` });
  }
  if (detail.reopenedNote) lines.push({ key: "reopened", text: `Opened again: ${detail.reopenedNote}` });
  if (status === "open" && missingEmployees > 0) {
    lines.push({ key: "missing", warn: true, text: `${peopleLabel(missingEmployees)} with a fixed salary ${missingEmployees === 1 ? "is" : "are"} not in this month yet. Use “Refresh employees” to add them.` });
  }
  if (blocked) lines.push({ key: "blocked", text: blocked });
  return (
    <ul className="grid gap-1 text-[12.5px] text-muted-foreground" aria-label="About this month">
      {lines.map((l) => (
        <li key={l.key} className={cn("flex items-start gap-2", l.warn && "rounded-lg border border-warning/35 bg-warning/10 px-3 py-2 text-foreground")}>
          {l.warn && <CircleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />}
          <span>{l.text}</span>
        </li>
      ))}
    </ul>
  );
}

function NotOpened({ label, people, canOpen, onOpenSalaries }: { label: string; people: number; canOpen: boolean; onOpenSalaries: () => void }) {
  return (
    <EmptyState
      icon={<CalendarPlus />}
      title={`No payroll for ${label} yet`}
      description={
        people > 0
          ? `Opening it adds one line for each employee with a fixed salary: ${peopleLabel(people)} right now.${canOpen ? "" : " Finance opens the month."}`
          : "No employee with a fixed salary can be added yet. Add the salaries first, then open the month."
      }
      action={
        people === 0 ? (
          <Button variant="outline" onClick={onOpenSalaries}>
            <Wallet /> Go to Salary details
          </Button>
        ) : undefined
      }
    />
  );
}
