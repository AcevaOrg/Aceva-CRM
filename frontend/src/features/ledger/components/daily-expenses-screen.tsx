"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { BookCheck, CalendarDays, Paperclip, Pencil, Plus, Trash2 } from "lucide-react";
import type { DailyExpenseMonthView, DailyExpenseView } from "@aceva/contracts";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Can, RequireAccess } from "@/components/shared/can";
import { viewFile } from "@/components/shared/file-viewer";
import { StatusBadge } from "@/components/shared/chips";
import { DataTable, type Column } from "@/components/shared/data-table";
import { Money } from "@/components/shared/money";
import { EmptyState } from "@/components/shared/states";
import { useUrlState } from "@/hooks/use-url-state";
import { attachmentProblem, RECEIPT_ACCEPT, RECEIPT_EXTENSIONS } from "@/lib/attachments";
import { useCan } from "@/lib/auth/viewer";
import { formatDate, formatMonthKey, monthKey, pkCalendarDay } from "@/lib/dates";
import { toNumber } from "@/lib/format";
import { dailyApi } from "../daily-api";
import { useAccounts, useDailyExpenses, useRecordDailyExpenses, useRemoveDailyExpense, useSaveDailyExpense } from "../hooks";
import type { Account } from "../types";
import { AccountPicker } from "./account-picker";
import { QuickAddAccountDialog } from "./quick-add";

const messageOf = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

export function DailyExpensesScreen() {
  return (
    <RequireAccess permission="finance.view" mode="404">
      <DailyExpenses />
    </RequireAccess>
  );
}

function DailyExpenses() {
  const thisMonth = monthKey();
  const [month, setMonth] = useUrlState<string>("month", thisMonth);
  const q = useDailyExpenses(month);
  const canEdit = useCan("finance.entry_create");
  const [editing, setEditing] = React.useState<DailyExpenseView | "new" | null>(null);
  const [removing, setRemoving] = React.useState<DailyExpenseView | null>(null);
  const [recording, setRecording] = React.useState(false);
  const view = q.data;
  const locked = view?.state === "waiting" || view?.state === "recorded";
  const waiting = view?.unrecordedMonths.filter((m) => m !== month) ?? [];

  const openInvoice = (e: DailyExpenseView) => {
    if (!e.invoice) return;
    viewFile({ fileName: e.invoice.fileName, mimeType: e.invoice.mimeType, sizeBytes: e.invoice.sizeBytes, load: () => dailyApi.invoice(e.id) });
  };

  const columns: Column<DailyExpenseView>[] = [
    { key: "date", header: "Date", cell: (e) => <span className="whitespace-nowrap">{formatDate(e.date)}</span>, sortValue: (e) => e.date },
    { key: "title", header: "Title", cell: (e) => <span className="font-medium">{e.title}</span>, sortValue: (e) => e.title },
    { key: "amount", header: "Amount", align: "right", cell: (e) => <Money value={toNumber(e.amount)} exact />, sortValue: (e) => toNumber(e.amount) },
    {
      key: "invoice",
      header: "Invoice",
      cell: (e) =>
        e.invoice ? (
          <Button size="sm" variant="ghost" onClick={() => openInvoice(e)} aria-label={`View the invoice of ${e.title}`}>
            <Paperclip /> View
          </Button>
        ) : (
          <span className="text-muted-foreground">—</span>
        ),
    },
    {
      key: "actions",
      header: "",
      align: "right",
      cell: (e) =>
        canEdit && !locked ? (
          <span className="inline-flex items-center gap-1">
            <Button size="icon-sm" variant="ghost" aria-label={`Edit ${e.title}`} onClick={() => setEditing(e)}>
              <Pencil />
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label={`Remove ${e.title}`} onClick={() => setRemoving(e)}>
              <Trash2 />
            </Button>
          </span>
        ) : null,
    },
  ];

  return (
    <>
      <PageHeader
        title="Daily expenses"
        description="Write down everyday costs as they happen. When the month is over, record it once and the total goes into your accounts."
        seal="confidential"
        back={{ href: "/finance/bills", label: "Bills and expenses" }}
        actions={
          <Can permission="finance.entry_create">
            <Button onClick={() => setEditing("new")}>
              <Plus /> Add expense
            </Button>
          </Can>
        }
      />

      {waiting.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-[13px]">
          <span className="font-medium">Not recorded yet:</span>
          {waiting.map((m) => (
            <Button key={m} size="sm" variant="outline" onClick={() => setMonth(m)}>
              {formatMonthKey(m)}
            </Button>
          ))}
        </div>
      )}

      {view && <MonthSummary view={view} canRecord={canEdit} onRecord={() => setRecording(true)} />}

      <DataTable
        rows={view?.items ?? []}
        loading={q.isPending}
        columns={columns}
        rowKey={(e) => e.id}
        searchable
        searchText={(e) => `${e.title} ${e.amount}`}
        searchPlaceholder="Search expenses"
        initialSort={{ key: "date", dir: "desc" }}
        toolbar={<Input type="month" aria-label="Month" className="w-44" value={month} max={thisMonth} onChange={(e) => e.target.value && setMonth(e.target.value)} />}
        empty={<EmptyState icon={<CalendarDays />} title={`No expenses in ${formatMonthKey(month)}`} description={canEdit ? "Use “Add expense” to write one down." : undefined} />}
      />

      {editing && <ExpenseDialog expense={editing === "new" ? undefined : editing} onSaved={(date) => setMonth(date.slice(0, 7))} onClose={() => setEditing(null)} />}
      {removing && <RemoveDialog expense={removing} onClose={() => setRemoving(null)} />}
      {recording && view && <RecordMonthDialog view={view} onClose={() => setRecording(false)} />}
    </>
  );
}

/** The month's total, and where it stands: still running, ready to record, waiting for approval or in the accounts. */
function MonthSummary({ view, canRecord, onRecord }: { view: DailyExpenseMonthView; canRecord: boolean; onRecord: () => void }) {
  const name = formatMonthKey(view.month);
  const over = view.month < monthKey();
  const entry = view.entryId && (
    <Link href={`/finance/ledger/${view.entryId}`} className="font-medium text-primary hover:underline">
      {view.entryNumber}
    </Link>
  );
  return (
    <Card className="mb-4 flex flex-wrap items-center justify-between gap-4 p-5">
      <div>
        <p className="text-[12.5px] text-muted-foreground">
          Total for {name} · {view.items.length} expense{view.items.length === 1 ? "" : "s"}
        </p>
        <p className="mt-1 text-2xl font-semibold tracking-tight">
          <Money value={toNumber(view.total)} exact />
        </p>
      </div>
      <div className="grid justify-items-start gap-2 text-[13px] sm:justify-items-end">
        {view.state === "recorded" && (
          <>
            <StatusBadge label="Recorded" tone="success" />
            <p className="text-muted-foreground">In your accounts as {entry}. This month is locked.</p>
          </>
        )}
        {view.state === "waiting" && (
          <>
            <StatusBadge label="Waiting for approval" tone="warning" />
            <p className="text-muted-foreground">Recorded as {entry}. This month is locked.</p>
          </>
        )}
        {view.state === "ready" && (
          <>
            {view.rejectedReason ? <p className="text-danger">Rejected: {view.rejectedReason}. Fix it and record again.</p> : <p className="text-muted-foreground">{name} is over. Record it to add the total to your accounts.</p>}
            {canRecord && (
              <Button onClick={onRecord}>
                <BookCheck /> Record month
              </Button>
            )}
          </>
        )}
        {view.state === "open" && !over && <p className="text-muted-foreground">You can record this month after it ends.</p>}
      </div>
    </Card>
  );
}

function ExpenseDialog({ expense, onSaved, onClose }: { expense?: DailyExpenseView; onSaved: (date: string) => void; onClose: () => void }) {
  const save = useSaveDailyExpense();
  const today = pkCalendarDay();
  const [title, setTitle] = React.useState(expense?.title ?? "");
  const [amount, setAmount] = React.useState(expense?.amount ?? "");
  const [date, setDate] = React.useState(expense?.date ?? today);
  const [file, setFile] = React.useState<File>();
  const [tried, setTried] = React.useState(false);
  const fileRef = React.useRef<HTMLInputElement>(null);

  const cleanAmount = amount.replace(/,/g, "").trim();
  const problems = {
    title: title.trim() ? undefined : "Say what it was",
    amount: /^\d{1,12}(\.\d{1,2})?$/.test(cleanAmount) && Number(cleanAmount) > 0 ? undefined : "Enter an amount above zero, like 850",
    date: date && date <= today ? undefined : "Choose today or an earlier day",
  };

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setTried(true);
    if (problems.title || problems.amount || problems.date) return;
    try {
      const saved = await save.mutateAsync({ id: expense?.id, input: { title: title.trim(), amount: cleanAmount, date }, file });
      if (saved.invoiceProblem) toast.warning("Expense saved, but not its invoice", { description: `${saved.invoiceProblem} Edit the expense to add it.` });
      else toast.success(expense ? "Expense updated" : "Expense added");
      onSaved(date);
      onClose();
    } catch (error) {
      toast.error(messageOf(error, "Couldn't save the expense."));
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{expense ? "Edit expense" : "Add expense"}</DialogTitle>
          <DialogDescription>An everyday cost, in PKR. The invoice is optional.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <Field label="Title" htmlFor="dx-title" required error={tried ? problems.title : undefined}>
            <Input id="dx-title" autoFocus maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="For example: Tea and biscuits for the office" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Amount (PKR)" htmlFor="dx-amount" required error={tried ? problems.amount : undefined}>
              <Input id="dx-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="For example: 850" className="text-right font-mono" />
            </Field>
            <Field label="Date" htmlFor="dx-date" required error={tried ? problems.date : undefined}>
              <Input id="dx-date" type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
          </div>
          <Field label="Invoice (optional)" hint="PDF, photo, Excel or ZIP, up to 10 MB">
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" onClick={() => fileRef.current?.click()}>
                <Paperclip /> {file || expense?.invoice ? "Change file" : "Upload invoice"}
              </Button>
              <span className="min-w-0 truncate text-[12.5px] text-muted-foreground">{file?.name ?? expense?.invoice?.fileName}</span>
            </div>
            <input
              ref={fileRef}
              type="file"
              accept={RECEIPT_ACCEPT}
              className="hidden"
              aria-label="Invoice file"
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

function RemoveDialog({ expense, onClose }: { expense: DailyExpenseView; onClose: () => void }) {
  const remove = useRemoveDailyExpense();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Remove this expense?</DialogTitle>
          <DialogDescription>
            {expense.title} · <Money value={toNumber(expense.amount)} exact /> · {formatDate(expense.date)}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            loading={remove.isPending}
            onClick={async () => {
              try {
                await remove.mutateAsync(expense.id);
                toast.success("Expense removed");
                onClose();
              } catch (error) {
                toast.error(messageOf(error, "Couldn't remove the expense."));
              }
            }}
          >
            Remove
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const isExpenseAccount = (a: Account) => a.group === "expense";
/** Cash or a bank account in PKR (not money owed to us, advances or equipment). */
const isMoneyAccount = (a: Account) => a.group === "asset" && a.currency === "PKR" && (!a.kind || a.kind === "cash");
const firstNamed = (accounts: Account[], name: RegExp) => accounts.find((a) => !a.isHeader && a.active && name.test(a.name));

function RecordMonthDialog({ view, onClose }: { view: DailyExpenseMonthView; onClose: () => void }) {
  const accounts = useAccounts();
  const record = useRecordDailyExpenses();
  const canAdd = useCan("finance.entry_create");
  const all = accounts.data ?? [];
  const [expensePick, setExpensePick] = React.useState("");
  const [paidPick, setPaidPick] = React.useState("");
  // "+ Add new account…": which of the two lists asked, and what was typed there.
  const [adding, setAdding] = React.useState<{ group: "expense" | "asset"; typed: string } | null>(null);
  // A sensible first choice, until the person picks another.
  const expenseId = expensePick || (firstNamed(all.filter(isExpenseAccount), /daily|office|general|misc/i)?.id ?? "");
  const paidId = paidPick || (firstNamed(all.filter(isMoneyAccount), /cash/i)?.id ?? "");
  const name = formatMonthKey(view.month);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Record {name}</DialogTitle>
          <DialogDescription>
            Adds <Money value={toNumber(view.total)} exact /> ({view.items.length} expense{view.items.length === 1 ? "" : "s"}) to your accounts as one entry, for approval. After this the month is locked.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <Field label="Kind of expense" required>
            <AccountPicker accounts={all} value={expenseId} onChange={setExpensePick} filter={isExpenseAccount} placeholder="Choose an expense account" onAdd={canAdd ? (typed) => setAdding({ group: "expense", typed }) : undefined} />
          </Field>
          <Field label="Paid from" required hint="The cash or bank account the money came out of">
            <AccountPicker accounts={all} value={paidId} onChange={setPaidPick} filter={isMoneyAccount} placeholder="Choose cash or a bank account" onAdd={canAdd ? (typed) => setAdding({ group: "asset", typed }) : undefined} />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!expenseId || !paidId}
            loading={record.isPending}
            onClick={async () => {
              try {
                const done = await record.mutateAsync({ month: view.month, input: { expenseAccountId: expenseId, paidFromAccountId: paidId } });
                toast.success(`${name} recorded`, { description: `${done.entryNumber} is waiting for approval.` });
                onClose();
              } catch (error) {
                toast.error(messageOf(error, "Couldn't record the month."));
              }
            }}
          >
            Record month
          </Button>
        </DialogFooter>
        {adding && (
          <QuickAddAccountDialog accounts={all} defaultGroup={adding.group} initialName={adding.typed} onCreated={(a) => (adding.group === "expense" ? setExpensePick(a.id) : setPaidPick(a.id))} onClose={() => setAdding(null)} />
        )}
      </DialogContent>
    </Dialog>
  );
}
