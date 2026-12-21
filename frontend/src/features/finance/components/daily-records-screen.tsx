"use client";
/**
 * Daily Records: everything that happened with money, day by day, typed in by the Finance Manager (docs/FINANCE-MODULE.md).
 * Saving a record never writes a ledger entry; "Make entry" opens one, prefilled and linked to the record.
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { CalendarDays, CalendarRange, Check, Paperclip, Pencil, Plus, Trash2 } from "lucide-react";
import type { DailyExpenseView, DailyPaymentStatus, DailyRecordListQuery, DailyRecordMonthSummary, DailyRecordType } from "@aceva/contracts";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect, SegmentedControl } from "@/components/ui/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input, Textarea } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/misc";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Can } from "@/components/shared/can";
import { StatusBadge } from "@/components/shared/chips";
import { DataTable, type Column } from "@/components/shared/data-table";
import { viewFile } from "@/components/shared/file-viewer";
import { StatCard } from "@/components/shared/metrics";
import { Money, Mono } from "@/components/shared/money";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/shared/states";
import { useUrlState } from "@/hooks/use-url-state";
import { attachmentProblem, RECEIPT_ACCEPT, RECEIPT_EXTENSIONS } from "@/lib/attachments";
import { useCan } from "@/lib/auth/viewer";
import { formatDate, formatMonthKey, monthKey, pkCalendarDay } from "@/lib/dates";
import { toNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import { financeApi } from "../api";
import { useFinanceAction, useRecordMonths, useRecords } from "../hooks";
import { cleanAmount, FinancePage, isAmount, LedgerCell, ledgerStays, messageOf, PAY_METHODS } from "./finance-bits";

type Tab = "records" | "months";
type Period = "month" | "year" | "dates";

const STATUS: Record<DailyPaymentStatus, { label: string; tone: "success" | "warning" | "neutral" }> = {
  paid: { label: "Paid", tone: "success" },
  unpaid: { label: "Unpaid", tone: "warning" },
  pending: { label: "Pending", tone: "neutral" },
};

const lastDay = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
};

export function DailyRecordsScreen() {
  return (
    <FinancePage title="Daily records">
      <DailyRecords />
    </FinancePage>
  );
}

function DailyRecords() {
  const [tab, setTab] = useUrlState<Tab>("tab", "records");
  const [editing, setEditing] = React.useState<DailyExpenseView | "new" | null>(null);
  const [month, setMonth] = useUrlState<string>("month", monthKey());
  const [period, setPeriod] = useUrlState<Period>("period", "month");
  const router = useRouter();

  return (
    <>
      <PageHeader
        title="Daily records"
        description="Money received, money paid and what is still open, written down as it happens. Nothing here goes into the ledger by itself."
        seal="confidential"
        actions={
          <Can permission="finance.entry_create">
            <Button onClick={() => setEditing("new")}>
              <Plus /> Add record
            </Button>
          </Can>
        }
      />
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
        <TabsList>
          <TabsTrigger value="records">
            <CalendarDays /> Records
          </TabsTrigger>
          <TabsTrigger value="months">
            <CalendarRange /> Monthly summaries
          </TabsTrigger>
        </TabsList>
        <TabsContent value="records">
          <Records month={month} setMonth={setMonth} period={period} setPeriod={setPeriod} onEdit={setEditing} />
        </TabsContent>
        <TabsContent value="months">
          {/* One address change: the tab and the period go back to their defaults and the month is set. */}
          <Months onOpen={(m) => router.replace(`/finance/daily-records?month=${m}`, { scroll: false })} />
        </TabsContent>
      </Tabs>
      {editing && <RecordDialog record={editing === "new" ? undefined : editing} onSaved={(date) => period === "month" && setMonth(date.slice(0, 7))} onClose={() => setEditing(null)} />}
    </>
  );
}

function Records({
  month,
  setMonth,
  period,
  setPeriod,
  onEdit,
}: {
  month: string;
  setMonth: (m: string) => void;
  period: Period;
  setPeriod: (p: Period) => void;
  onEdit: (r: DailyExpenseView) => void;
}) {
  const today = pkCalendarDay();
  const [year, setYear] = React.useState(month.slice(0, 4));
  const [from, setFrom] = React.useState(`${month}-01`);
  const [to, setTo] = React.useState(today);
  const [type, setType] = useUrlState<"all" | DailyRecordType>("type", "all");
  const [status, setStatus] = useUrlState<"all" | DailyPaymentStatus>("status", "all");
  const [category, setCategory] = useUrlState<string>("category", "");

  const range = period === "month" ? { from: `${month}-01`, to: lastDay(month) } : period === "year" ? { from: `${year}-01-01`, to: `${year}-12-31` } : { from, to };
  const query: DailyRecordListQuery = { ...range, ...(type !== "all" ? { type } : {}), ...(status !== "all" ? { status } : {}), ...(category ? { category } : {}) };
  const q = useRecords(query);
  const months = useRecordMonths();
  const categories = React.useMemo(() => [...new Set((months.data ?? []).flatMap((m) => m.byCategory.map((c) => c.category)).filter((c) => c !== "No category"))].sort(), [months.data]);
  const years = React.useMemo(() => [...new Set([today.slice(0, 4), ...(months.data ?? []).map((m) => m.month.slice(0, 4))])].sort().reverse(), [months.data, today]);
  const canEdit = useCan("finance.entry_create");
  const save = useFinanceAction(financeApi.saveRecord);
  const remove = useFinanceAction(financeApi.removeRecord);
  const [removing, setRemoving] = React.useState<DailyExpenseView | null>(null);
  const totals = q.data?.totals;

  const markPaid = async (r: DailyExpenseView) => {
    try {
      await save.mutateAsync({ id: r.id, input: { date: r.date, title: r.title, amount: r.amount, type: r.type, paymentStatus: "paid", paidOn: today >= r.date ? today : r.date } });
      toast.success(r.type === "income" ? "Marked as received" : "Marked as paid", { description: `${r.number} · ${r.title}` });
    } catch (e) {
      toast.error(messageOf(e, "Couldn't update the record."));
    }
  };

  const columns: Column<DailyExpenseView>[] = [
    { key: "date", header: "Date", sortValue: (r) => r.date, cell: (r) => <span className="whitespace-nowrap tabular">{formatDate(r.date)}</span> },
    {
      key: "title",
      header: "Title",
      sortValue: (r) => r.title,
      cell: (r) => (
        <div className="grid min-w-0 gap-0.5">
          <span className="font-medium">{r.title}</span>
          {r.description && <span className="max-w-[28rem] truncate text-[12px] text-muted-foreground">{r.description}</span>}
          <Mono className="text-[11.5px] text-muted-foreground">{r.number}</Mono>
        </div>
      ),
    },
    { key: "category", header: "Category", sortValue: (r) => r.category ?? "", hideOnMobile: true, cell: (r) => r.category ?? <span className="text-muted-foreground">—</span> },
    {
      key: "amount",
      header: "Amount",
      align: "right",
      sortValue: (r) => toNumber(r.amount) * (r.type === "income" ? 1 : -1),
      cell: (r) => (
        <div className="grid justify-items-end">
          <Money value={toNumber(r.amount)} exact />
          <span className={cn("text-[11.5px]", r.type === "income" ? "text-success" : "text-muted-foreground")}>{r.type === "income" ? "Income" : "Expense"}</span>
        </div>
      ),
    },
    {
      key: "status",
      header: "Payment",
      sortValue: (r) => r.paymentStatus,
      cell: (r) => (
        <div className="grid justify-items-start gap-0.5">
          <StatusBadge label={r.paymentStatus === "paid" && r.type === "income" ? "Received" : STATUS[r.paymentStatus].label} tone={STATUS[r.paymentStatus].tone} />
          {r.paidOn && (
            <span className="text-[11.5px] text-muted-foreground">
              {formatDate(r.paidOn)}
              {r.paymentMethod ? ` · ${r.paymentMethod}` : ""}
            </span>
          )}
        </div>
      ),
    },
    { key: "ledger", header: "Ledger", cell: (r) => <LedgerCell type="daily_record" id={r.id} reference={r.number} entries={r.ledgerEntries} /> },
    {
      key: "actions",
      header: <span className="sr-only">Actions</span>,
      align: "right",
      cell: (r) => (
        <span className="inline-flex items-center gap-1">
          {r.invoice && (
            <Button size="icon-sm" variant="ghost" aria-label={`View the file of ${r.title}`} onClick={() => viewFile({ ...r.invoice!, load: () => financeApi.recordFile(r.id) })}>
              <Paperclip />
            </Button>
          )}
          {canEdit && r.paymentStatus !== "paid" && (
            <Button size="icon-sm" variant="ghost" aria-label={`Mark ${r.title} as ${r.type === "income" ? "received" : "paid"}`} onClick={() => markPaid(r)}>
              <Check />
            </Button>
          )}
          {canEdit && (
            <>
              <Button size="icon-sm" variant="ghost" aria-label={`Edit ${r.title}`} onClick={() => onEdit(r)}>
                <Pencil />
              </Button>
              <Button size="icon-sm" variant="ghost" aria-label={`Delete ${r.title}`} onClick={() => setRemoving(r)}>
                <Trash2 />
              </Button>
            </>
          )}
        </span>
      ),
    },
  ];

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <SegmentedControl
          value={period}
          onChange={setPeriod}
          ariaLabel="Period"
          options={[
            { value: "month", label: "Month" },
            { value: "year", label: "Year" },
            { value: "dates", label: "Dates" },
          ]}
        />
        {period === "month" && <Input type="month" aria-label="Month" className="w-44" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />}
        {period === "year" && (
          <NativeSelect aria-label="Year" className="w-28" value={year} onChange={(e) => setYear(e.target.value)}>
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </NativeSelect>
        )}
        {period === "dates" && (
          <span className="flex flex-wrap items-center gap-2">
            <Input type="date" aria-label="From date" className="w-40" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} />
            <span className="text-[13px] text-muted-foreground">to</span>
            <Input type="date" aria-label="To date" className="w-40" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} />
          </span>
        )}
        <NativeSelect aria-label="Type" className="w-36" value={type} onChange={(e) => setType(e.target.value as typeof type)}>
          <option value="all">All types</option>
          <option value="income">Income</option>
          <option value="expense">Expense</option>
        </NativeSelect>
        <NativeSelect aria-label="Payment status" className="w-36" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
          <option value="all">All statuses</option>
          <option value="paid">Paid</option>
          <option value="unpaid">Unpaid</option>
          <option value="pending">Pending</option>
        </NativeSelect>
        <NativeSelect aria-label="Category" className="w-44" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">All categories</option>
          {[...new Set([...categories, ...(category ? [category] : [])])].map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </NativeSelect>
      </div>

      {totals && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <StatCard label="Total income" value={<Money value={toNumber(totals.income)} />} accent="var(--success)" hint={<>Still to receive <Money value={toNumber(totals.receivable)} /></>} />
          <StatCard label="Total expenses" value={<Money value={toNumber(totals.expense)} />} accent="var(--zone-finance)" hint={`${totals.count} record${totals.count === 1 ? "" : "s"} in this view`} />
          <StatCard label="Payments made" value={<Money value={toNumber(totals.paymentsMade)} />} accent="var(--info)" hint="Expenses already paid" />
          <StatCard label="Outstanding to pay" value={<Money value={toNumber(totals.payable)} />} accent="var(--warning)" hint="Expenses unpaid or pending" />
          <StatCard label="Income minus expenses" value={<Money value={toNumber(totals.net)} tone="auto" />} hint="For the records in this view" />
        </div>
      )}

      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <DataTable
          rows={q.data?.items}
          loading={q.isPending}
          columns={columns}
          rowKey={(r) => r.id}
          searchable
          searchText={(r) => `${r.title} ${r.description ?? ""} ${r.category ?? ""} ${r.number} ${r.amount}`}
          searchPlaceholder="Search records"
          initialSort={{ key: "date", dir: "desc" }}
          pageSize={25}
          empty={<EmptyState compact icon={<CalendarDays />} title="No records here" description={canEdit ? "Use “Add record” to write one down, or change the filters." : undefined} />}
        />
      )}

      {removing && (
        <Dialog open onOpenChange={(o) => !o && setRemoving(null)}>
          <DialogContent size="sm">
            <DialogHeader>
              <DialogTitle>Delete this record?</DialogTitle>
              <DialogDescription>
                {removing.number} · {removing.title} · <Money value={toNumber(removing.amount)} exact /> · {formatDate(removing.date)}. It leaves the lists and totals; the deletion is in the audit log.{ledgerStays(removing.ledgerEntries)}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setRemoving(null)}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                loading={remove.isPending}
                onClick={async () => {
                  try {
                    await remove.mutateAsync(removing.id);
                    toast.success("Record deleted");
                    setRemoving(null);
                  } catch (e) {
                    toast.error(messageOf(e, "Couldn't delete the record."));
                  }
                }}
              >
                Delete
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

/** One row per month (to compare them), then each month's summary by category. A finished month: its closing summary. */
function Months({ onOpen }: { onOpen: (month: string) => void }) {
  const q = useRecordMonths();
  if (q.isPending) return <ListSkeleton rows={5} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data.length) return <EmptyState icon={<CalendarRange />} title="No months yet" description="A month appears here as soon as it has a record." />;
  const cell = (v: string) => <Money value={toNumber(v)} exact />;
  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Month by month</CardTitle>
            <CardDescription>Newest first. Select a month to see its records.</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <THead>
              <TR>
                <TH>Month</TH>
                <TH className="text-right">Income</TH>
                <TH className="text-right">Expenses</TH>
                <TH className="text-right">Income minus expenses</TH>
                <TH className="text-right">Payments made</TH>
                <TH className="text-right">Still to pay</TH>
                <TH className="text-right">Still to receive</TH>
              </TR>
            </THead>
            <TBody>
              {q.data.map((m) => (
                <TR key={m.month}>
                  <TD>
                    <button type="button" className="font-medium text-primary hover:underline" onClick={() => onOpen(m.month)}>
                      {formatMonthKey(m.month)}
                    </button>
                  </TD>
                  <TD className="text-right">{cell(m.totals.income)}</TD>
                  <TD className="text-right">{cell(m.totals.expense)}</TD>
                  <TD className="text-right">
                    <Money value={toNumber(m.totals.net)} exact tone="auto" />
                  </TD>
                  <TD className="text-right">{cell(m.totals.paymentsMade)}</TD>
                  <TD className="text-right">{cell(m.totals.payable)}</TD>
                  <TD className="text-right">{cell(m.totals.receivable)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </CardContent>
      </Card>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {q.data.map((m) => (
          <MonthCard key={m.month} summary={m} />
        ))}
      </div>
    </div>
  );
}

function MonthCard({ summary: m }: { summary: DailyRecordMonthSummary }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <div>
          <CardTitle>{formatMonthKey(m.month)}</CardTitle>
          <CardDescription>
            {m.totals.count} record{m.totals.count === 1 ? "" : "s"} · {m.closed ? "Closed in the ledger" : m.finished ? "Closing summary" : "Month still running"}
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="grid gap-1.5 text-[13px]">
        {m.byCategory.map((c) => (
          <p key={`${c.type}-${c.category}`} className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 truncate">
              {c.category} <span className="text-[11.5px] text-muted-foreground">{c.type}</span>
            </span>
            <Money value={toNumber(c.total)} exact />
          </p>
        ))}
        <p className="mt-1 flex items-baseline justify-between gap-3 border-t border-border pt-2 font-medium">
          <span>Income minus expenses</span>
          <Money value={toNumber(m.totals.net)} exact tone="auto" />
        </p>
      </CardContent>
    </Card>
  );
}

function RecordDialog({ record, onSaved, onClose }: { record?: DailyExpenseView; onSaved: (date: string) => void; onClose: () => void }) {
  const save = useFinanceAction(financeApi.saveRecord);
  const months = useRecordMonths();
  const today = pkCalendarDay();
  const [v, setV] = React.useState({
    date: record?.date ?? today,
    title: record?.title ?? "",
    description: record?.description ?? "",
    category: record?.category ?? "",
    amount: record?.amount ?? "",
    type: (record?.type ?? "expense") as DailyRecordType,
    paymentStatus: (record?.paymentStatus ?? "paid") as DailyPaymentStatus,
    paidOn: record?.paidOn ?? "",
    paymentMethod: record?.paymentMethod ?? "",
  });
  const set = <K extends keyof typeof v>(key: K, value: (typeof v)[K]) => setV((s) => ({ ...s, [key]: value }));
  const [file, setFile] = React.useState<File>();
  const [tried, setTried] = React.useState(false);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const categories = [...new Set((months.data ?? []).flatMap((m) => m.byCategory.map((c) => c.category)).filter((c) => c !== "No category"))].sort();

  const problems = {
    title: v.title.trim() ? undefined : "Say what it was",
    amount: isAmount(v.amount) ? undefined : "Enter an amount above zero, like 850",
    date: v.date && v.date <= today ? undefined : "Choose today or an earlier day",
    paidOn: v.paymentStatus !== "paid" || !v.paidOn || v.paidOn <= today ? undefined : "This day is in the future",
  };
  const paid = v.paymentStatus === "paid";

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setTried(true);
    if (Object.values(problems).some(Boolean)) return;
    try {
      const saved = await save.mutateAsync({
        id: record?.id,
        input: {
          date: v.date,
          title: v.title.trim(),
          amount: cleanAmount(v.amount),
          type: v.type,
          category: v.category.trim(),
          description: v.description,
          paymentStatus: v.paymentStatus,
          paidOn: paid && v.paidOn ? v.paidOn : undefined,
          paymentMethod: v.paymentMethod.trim(),
        },
        file,
      });
      if (saved.fileProblem) toast.warning("The record is saved, but its file was not added", { description: `${saved.fileProblem} Edit the record to add it.` });
      else toast.success(record ? "Record updated" : "Record added", { description: saved.record.number });
      onSaved(v.date);
      onClose();
    } catch (e) {
      toast.error(messageOf(e, "Couldn't save the record."));
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{record ? `Edit ${record.number}` : "Add a record"}</DialogTitle>
          <DialogDescription>In PKR. This writes no ledger entry: make one from the record when you want it in the books.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <SegmentedControl
            value={v.type}
            onChange={(t) => set("type", t)}
            ariaLabel="Type"
            options={[
              { value: "expense", label: "Expense" },
              { value: "income", label: "Income" },
            ]}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Transaction date" htmlFor="dr-date" required error={tried ? problems.date : undefined}>
              <Input id="dr-date" type="date" max={today} value={v.date} onChange={(e) => set("date", e.target.value)} />
            </Field>
            <Field label="Amount (PKR)" htmlFor="dr-amount" required error={tried ? problems.amount : undefined}>
              <Input id="dr-amount" inputMode="decimal" className="text-right font-mono" placeholder="For example: 850" value={v.amount} onChange={(e) => set("amount", e.target.value)} />
            </Field>
          </div>
          <Field label="Title" htmlFor="dr-title" required error={tried ? problems.title : undefined}>
            <Input id="dr-title" autoFocus maxLength={200} placeholder={v.type === "income" ? "For example: Payment from Harbor & Co" : "For example: Internet bill for the office"} value={v.title} onChange={(e) => set("title", e.target.value)} />
          </Field>
          <Field label="Description or purpose" htmlFor="dr-desc">
            <Textarea id="dr-desc" rows={2} maxLength={2000} placeholder="Optional. What it was for." value={v.description} onChange={(e) => set("description", e.target.value)} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Category" htmlFor="dr-cat" hint="Pick one you used before, or type a new one">
              <Input id="dr-cat" list="dr-categories" maxLength={80} placeholder="For example: Utilities" value={v.category} onChange={(e) => set("category", e.target.value)} />
              <datalist id="dr-categories">
                {categories.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </Field>
            <Field label="Payment status" htmlFor="dr-status">
              <NativeSelect id="dr-status" value={v.paymentStatus} onChange={(e) => set("paymentStatus", e.target.value as DailyPaymentStatus)}>
                <option value="paid">{v.type === "income" ? "Received" : "Paid"}</option>
                <option value="unpaid">Unpaid</option>
                <option value="pending">Pending</option>
              </NativeSelect>
            </Field>
          </div>
          {paid && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={v.type === "income" ? "Received on" : "Paid on"} htmlFor="dr-paid-on" hint="Empty = the transaction date" error={problems.paidOn}>
                <Input id="dr-paid-on" type="date" max={today} value={v.paidOn} onChange={(e) => set("paidOn", e.target.value)} />
              </Field>
              <Field label="Payment method" htmlFor="dr-method">
                <Input id="dr-method" list="dr-methods" maxLength={40} placeholder="For example: Cash" value={v.paymentMethod} onChange={(e) => set("paymentMethod", e.target.value)} />
                <datalist id="dr-methods">
                  {PAY_METHODS.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </Field>
            </div>
          )}
          <Field label="Receipt or invoice (optional)" hint="PDF, photo, Excel or ZIP, up to 10 MB">
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" onClick={() => fileRef.current?.click()}>
                <Paperclip /> {file || record?.invoice ? "Change file" : "Add a file"}
              </Button>
              <span className="min-w-0 truncate text-[12.5px] text-muted-foreground">{file?.name ?? record?.invoice?.fileName}</span>
            </div>
            <input
              ref={fileRef}
              type="file"
              accept={RECEIPT_ACCEPT}
              className="hidden"
              aria-label="Record file"
              onChange={(e) => {
                const chosen = e.target.files?.[0];
                const problem = chosen ? attachmentProblem(chosen, RECEIPT_EXTENSIONS) : null;
                if (problem) toast.error(problem);
                else setFile(chosen);
              }}
            />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
