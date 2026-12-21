"use client";
/**
 * Bills: what the company owes and what it has paid (docs/FINANCE-MODULE.md). The finance person types each bill, attaches
 * it and marks it paid. Nothing here writes a journal entry by itself.
 */
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Banknote, CalendarDays, Paperclip, Pencil, Plus, Receipt, Trash2, Undo2, X } from "lucide-react";
import type { BillView } from "@aceva/contracts";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { NativeSelect, SegmentedControl } from "@/components/ui/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input, Textarea } from "@/components/ui/input";
import { SelectWithAdd } from "@/components/ui/select-with-add";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Can } from "@/components/shared/can";
import { DeadlineChip, StatusBadge } from "@/components/shared/chips";
import { DataTable, type Column } from "@/components/shared/data-table";
import { useReason } from "@/components/shared/dialogs";
import { viewFile } from "@/components/shared/file-viewer";
import { StatCard } from "@/components/shared/metrics";
import { Money, Mono } from "@/components/shared/money";
import { NotesCard } from "@/components/shared/notes-card";
import { DetailList } from "@/components/shared/pickers";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { FileCard } from "@/components/shared/timeline";
import { AccountPicker } from "@/features/ledger/components/account-picker";
import { QuickAddPartyDialog } from "@/features/ledger/components/quick-add";
import { useAccounts, useBankAccounts, useParties } from "@/features/ledger/hooks";
import type { Party } from "@/features/ledger/types";
import { attachmentProblem, RECEIPT_ACCEPT, RECEIPT_EXTENSIONS } from "@/lib/attachments";
import { useCan } from "@/lib/auth/viewer";
import { formatDate, pkCalendarDay } from "@/lib/dates";
import { toNumber } from "@/lib/format";
import { financeApi } from "../api";
import { useBillRows, useFinanceAction, usePaymentsMade } from "../hooks";
import { cleanAmount, FinancePage, isAmount, LedgerCell, ledgerStays, messageOf, PAY_METHODS } from "./finance-bits";

type Filter = "payable" | "paid" | "all";

const STATUS: Record<BillView["status"], { label: string; tone: "warning" | "info" | "success" }> = {
  unpaid: { label: "Unpaid", tone: "warning" },
  part_paid: { label: "Part paid", tone: "info" },
  paid: { label: "Paid", tone: "success" },
};

/** An amount of a bill in PKR (a USD bill at its own rate). */
const pkr = (b: BillView, amount: string) => toNumber(amount) * (b.currency === "PKR" ? 1 : toNumber(b.exchangeRate));
const overdueOn = (b: BillView, today: string) => b.status !== "paid" && b.dueDate < today;
/** A bill can change while no money and no ledger entry of its own depend on it. */
const canChange = (b: BillView) => toNumber(b.paid) === 0 && !b.entryId;

function addDays(day: string, days: number) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const openFile = (r: BillView["receipts"][number]) => viewFile({ fileName: r.fileName, mimeType: r.mimeType, sizeBytes: r.sizeBytes, load: () => financeApi.receiptFile(r.id) });

export function BillsScreen() {
  return (
    <FinancePage title="Bills">
      <Bills />
    </FinancePage>
  );
}

function Bills() {
  const q = useBillRows();
  const canEdit = useCan("finance.entry_create");
  const [filter, setFilter] = React.useState<Filter>("payable");
  const [editing, setEditing] = React.useState<BillView | "new" | null>(null);
  const [paying, setPaying] = React.useState<BillView | null>(null);
  const [viewing, setViewing] = React.useState<string | null>(null);
  const today = pkCalendarDay();

  const all = q.data ?? [];
  const payable = all.filter((b) => b.status !== "paid");
  const overdue = payable.filter((b) => overdueOn(b, today));
  const notDue = payable.filter((b) => !overdueOn(b, today));
  const sum = (list: BillView[], of: (b: BillView) => string) => list.reduce((s, b) => s + pkr(b, of(b)), 0);
  const rows = all.filter((b) => (filter === "all" ? true : filter === "paid" ? b.status === "paid" : b.status !== "paid"));
  const count = (n: number) => `${n} bill${n === 1 ? "" : "s"}`;

  const columns: Column<BillView>[] = [
    {
      key: "number",
      header: "Bill",
      sortValue: (b) => b.number,
      cell: (b) => (
        <span className="grid leading-tight">
          <Mono className="whitespace-nowrap text-[12.5px]">{b.number}</Mono>
          {b.vendorRef && <span className="text-[11.5px] text-muted-foreground">Their no. {b.vendorRef}</span>}
        </span>
      ),
    },
    {
      key: "vendor",
      // The category sits under the vendor: as a column of its own the table did not fit a laptop screen.
      header: "Vendor",
      sortValue: (b) => b.partyName,
      cell: (b) => (
        <span className="grid leading-tight">
          <span className="font-medium">{b.partyName}</span>
          <span className="max-w-[13rem] truncate text-[11.5px] text-muted-foreground">{[b.category, b.description].filter(Boolean).join(" · ")}</span>
        </span>
      ),
    },
    { key: "due", header: "Due", sortValue: (b) => b.dueDate, cell: (b) => <DeadlineChip deadline={b.dueDate} done={b.status === "paid"} /> },
    { key: "total", header: "Amount", align: "right", sortValue: (b) => toNumber(b.total), cell: (b) => <Money value={{ amount: b.total, currency: b.currency }} exact /> },
    { key: "open", header: "Outstanding", align: "right", sortValue: (b) => toNumber(b.open), cell: (b) => (toNumber(b.open) > 0 ? <Money value={{ amount: b.open, currency: b.currency }} exact className="font-semibold" /> : <span className="text-muted-foreground">—</span>) },
    {
      key: "status",
      header: "Status",
      sortValue: (b) => b.status,
      cell: (b) => (
        <span className="grid justify-items-start gap-0.5">
          <StatusBadge {...STATUS[b.status]} />
          {b.status === "paid" && b.paidOn && (
            <span className="text-[11.5px] text-muted-foreground">
              {formatDate(b.paidOn)}
              {b.paymentMethod ? ` · ${b.paymentMethod}` : ""}
            </span>
          )}
        </span>
      ),
    },
    { key: "ledger", header: "Ledger", cell: (b) => <LedgerCell type="bill" id={b.id} reference={b.number} entries={b.ledgerEntries} /> },
    {
      key: "actions",
      header: <span className="sr-only">Actions</span>,
      align: "right",
      cell: (b) => (
        <span className="inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
          {b.receipts[0] && (
            <Button size="icon-sm" variant="ghost" aria-label={`View the file of ${b.number}`} onClick={() => openFile(b.receipts[0])}>
              <Paperclip />
            </Button>
          )}
          {canEdit && canChange(b) && (
            <Button size="icon-sm" variant="ghost" aria-label={`Edit ${b.number}`} onClick={() => setEditing(b)}>
              <Pencil />
            </Button>
          )}
          {canEdit && b.status !== "paid" && (
            <Button size="sm" variant="outline" onClick={() => setPaying(b)}>
              Mark paid
            </Button>
          )}
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="Bills"
        description="What the company has to pay and what it has paid. Nothing here goes into the ledger by itself."
        seal="confidential"
        actions={
          <>
            <Button variant="outline" asChild>
              <Link href="/finance/daily-records">
                <CalendarDays /> Daily records
              </Link>
            </Button>
            <Can permission="finance.entry_create">
              <Button onClick={() => setEditing("new")}>
                <Plus /> New bill
              </Button>
            </Can>
          </>
        }
      />
      <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Total billed" value={<Money value={sum(all, (b) => b.total)} />} accent="var(--zone-finance)" hint={count(all.length)} />
        <StatCard label="Total paid" value={<Money value={sum(all, (b) => b.paid)} />} accent="var(--success)" hint={`${count(all.filter((b) => b.status === "paid").length)} paid in full`} />
        <StatCard label="Outstanding payables" value={<Money value={sum(payable, (b) => b.open)} />} accent="var(--warning)" hint={<>Of which overdue <Money value={sum(overdue, (b) => b.open)} /></>} />
        <StatCard label="Pending, not yet due" value={<Money value={sum(notDue, (b) => b.open)} />} accent="var(--info)" hint={count(notDue.length)} />
      </div>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <DataTable
          rows={rows}
          loading={q.isPending}
          columns={columns}
          rowKey={(b) => b.id}
          onRowClick={(b) => setViewing(b.id)}
          searchable
          searchText={(b) => `${b.number} ${b.partyName} ${b.description} ${b.category ?? ""} ${b.vendorRef ?? ""}`}
          searchPlaceholder="Search bills"
          initialSort={{ key: "due", dir: "asc" }}
          pageSize={25}
          toolbar={
            <SegmentedControl
              size="sm"
              ariaLabel="Which bills"
              value={filter}
              onChange={setFilter}
              options={[
                { value: "payable", label: "Payable" },
                { value: "paid", label: "Paid" },
                { value: "all", label: "All" },
              ]}
            />
          }
          empty={<EmptyState icon={<Receipt />} title={filter === "payable" ? "No bills to pay" : "No bills"} description={canEdit ? "Use “New bill” to add one." : undefined} />}
        />
      )}
      {editing && <BillDialog bill={editing === "new" ? undefined : editing} categories={[...new Set(all.map((b) => b.category).filter((c): c is string => !!c))].sort()} onClose={() => setEditing(null)} />}
      {paying && <PayDialog bill={paying} onClose={() => setPaying(null)} />}
      {viewing && <BillSheet bill={all.find((b) => b.id === viewing)} onClose={() => setViewing(null)} />}
    </>
  );
}

function BillDialog({ bill, categories, onClose }: { bill?: BillView; categories: string[]; onClose: () => void }) {
  const today = pkCalendarDay();
  const vendors = useParties("vendor");
  const accounts = useAccounts();
  const [addedVendor, setAddedVendor] = React.useState<Party | null>(null);
  const [addingVendor, setAddingVendor] = React.useState(false);
  const [partyId, setPartyId] = React.useState(bill?.partyId ?? "");
  const [vendorRef, setVendorRef] = React.useState(bill?.vendorRef ?? "");
  const [billDate, setBillDate] = React.useState(bill?.billDate ?? today);
  const [dueDate, setDueDate] = React.useState(bill?.dueDate ?? addDays(today, 30));
  const [description, setDescription] = React.useState(bill?.description ?? "");
  const [category, setCategory] = React.useState(bill?.category ?? "");
  const [total, setTotal] = React.useState(bill?.total ?? "");
  const [accountId, setAccountId] = React.useState(bill?.accountId ?? "");
  const [notes, setNotes] = React.useState(bill?.notes ?? "");
  const [file, setFile] = React.useState<File | null>(null);
  const [tried, setTried] = React.useState(false);
  const create = useFinanceAction(financeApi.createBill);
  const update = useFinanceAction((v: Parameters<typeof financeApi.updateBill>[1]) => financeApi.updateBill(bill!.id, v));
  const addFile = useFinanceAction((v: { id: string; file: File }) => financeApi.addBillFile(v.id, v.file));
  const busy = create.isPending || update.isPending || addFile.isPending;

  const vendorList = [...(vendors.data ?? [])];
  if (addedVendor && !vendorList.some((v) => v.id === addedVendor.id)) vendorList.push(addedVendor);

  const problems = {
    vendor: !partyId ? "Choose the vendor" : undefined,
    description: !description.trim() ? "Say what the bill is for" : undefined,
    total: !isAmount(total) ? "An amount above zero, for example 15000 or 15000.50" : undefined,
    due: dueDate < billDate ? "Before the bill date" : undefined,
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (Object.values(problems).some(Boolean)) return;
    const content = { partyId, billDate, dueDate, description: description.trim(), category: category.trim() || undefined, total: cleanAmount(total), vendorRef: vendorRef.trim() || undefined };
    try {
      const saved = bill ? await update.mutateAsync({ ...content, notes }) : await create.mutateAsync({ ...content, currency: "PKR", accountId: accountId || undefined, notes: notes.trim() || undefined });
      if (file) {
        try {
          await addFile.mutateAsync({ id: saved.id, file });
        } catch (e) {
          toast.warning("The bill is saved, but its file wasn't attached", { description: messageOf(e, "Try attaching it again from the bill.") });
        }
      }
      toast.success(bill ? `${saved.number} updated` : `${saved.number} saved`);
      onClose();
    } catch (e) {
      toast.error(messageOf(e, "Couldn't save the bill."));
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{bill ? `Edit ${bill.number}` : "New bill"}</DialogTitle>
          <DialogDescription>{bill && bill.currency !== "PKR" ? `This bill is in ${bill.currency}.` : "Amounts are in PKR."}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={save} noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Vendor" htmlFor="bl-vendor" required error={tried ? problems.vendor : undefined}>
              <SelectWithAdd id="bl-vendor" value={partyId} onChange={(e) => setPartyId(e.target.value)} canAdd onAdd={() => setAddingVendor(true)}>
                <option value="">Choose a vendor</option>
                {vendorList.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </SelectWithAdd>
            </Field>
            <Field label="Their bill number" htmlFor="bl-ref" hint="Optional">
              <Input id="bl-ref" value={vendorRef} maxLength={80} placeholder="For example: INV-4821" onChange={(e) => setVendorRef(e.target.value)} />
            </Field>
          </div>
          <Field label="Description" htmlFor="bl-desc" required error={tried ? problems.description : undefined}>
            <Input id="bl-desc" value={description} maxLength={300} placeholder="For example: Internet for January" onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Expense category" htmlFor="bl-cat" hint="Optional. Your own words.">
              <Input id="bl-cat" list="bl-cats" value={category} maxLength={80} placeholder="For example: Utilities" onChange={(e) => setCategory(e.target.value)} />
              <datalist id="bl-cats">
                {categories.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </Field>
            <Field label="Amount" htmlFor="bl-total" required error={tried ? problems.total : undefined}>
              <Input id="bl-total" inputMode="decimal" value={total} placeholder="15000" className="text-right font-mono" onChange={(e) => setTotal(e.target.value.replace(/[^\d.,]/g, ""))} />
            </Field>
            <Field label="Bill date" htmlFor="bl-date" required>
              <Input id="bl-date" type="date" value={billDate} onChange={(e) => e.target.value && setBillDate(e.target.value)} />
            </Field>
            <Field label="Due date" htmlFor="bl-due" required error={tried ? problems.due : undefined}>
              <Input id="bl-due" type="date" value={dueDate} min={billDate} onChange={(e) => e.target.value && setDueDate(e.target.value)} />
            </Field>
          </div>
          {!bill && (
            <Field label="Account" hint="Optional, for your own reference. The books change only by journal entry.">
              <AccountPicker accounts={accounts.data ?? []} value={accountId} onChange={setAccountId} filter={(a) => a.group === "expense" || a.group === "asset"} />
            </Field>
          )}
          <Field label="Notes" htmlFor="bl-notes" hint="Optional">
            <Textarea id="bl-notes" placeholder="For example: agreed to pay in two parts" rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          <Field label="Attachment" htmlFor="bl-file" hint="Optional. PDF, photo, Excel or ZIP, up to 10 MB.">
            <Input
              id="bl-file"
              type="file"
              accept={RECEIPT_ACCEPT}
              onChange={(e) => {
                const picked = e.target.files?.[0] ?? null;
                const problem = picked ? attachmentProblem(picked, RECEIPT_EXTENSIONS) : null;
                if (problem) {
                  toast.error(problem);
                  e.target.value = "";
                }
                setFile(problem ? null : picked);
              }}
            />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              {bill ? "Save changes" : "Save bill"}
            </Button>
          </DialogFooter>
        </form>
        {addingVendor && (
          <QuickAddPartyDialog
            kind="vendor"
            onCreated={(v) => {
              setAddedVendor(v);
              setPartyId(v.id);
            }}
            onClose={() => setAddingVendor(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function PayDialog({ bill, onClose }: { bill: BillView; onClose: () => void }) {
  const today = pkCalendarDay();
  const banks = useBankAccounts();
  const pay = useFinanceAction(financeApi.pay);
  const [date, setDate] = React.useState(today);
  const [amount, setAmount] = React.useState(bill.open);
  const [method, setMethod] = React.useState(PAY_METHODS[1]);
  const [reference, setReference] = React.useState("");
  const [bankAccountId, setBankAccountId] = React.useState("");
  const [notes, setNotes] = React.useState("");
  const invalid = !isAmount(amount) || toNumber(cleanAmount(amount)) > toNumber(bill.open) + 0.005;

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (invalid || !date) return;
    try {
      await pay.mutateAsync({
        direction: "made",
        partyId: bill.partyId,
        paymentDate: date,
        amount: cleanAmount(amount),
        method,
        reference: reference.trim() || undefined,
        notes: notes.trim() || undefined,
        bankAccountId: bankAccountId || undefined,
        allocations: [{ billId: bill.id, amount: cleanAmount(amount) }],
      });
      toast.success("Payment recorded", { description: "Make the journal entry when you book it." });
      onClose();
    } catch (e) {
      toast.error(messageOf(e, "Couldn't record the payment."));
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <span className="mb-1 grid size-10 place-content-center rounded-xl bg-zone-finance/12 text-zone-finance">
            <Banknote className="size-5" />
          </span>
          <DialogTitle>Mark {bill.number} paid</DialogTitle>
          <DialogDescription>
            {bill.partyName} · <Money value={{ amount: bill.open, currency: bill.currency }} exact /> outstanding.
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={save} noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Payment date" htmlFor="bp-date" required>
              <Input id="bp-date" type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <Field label={`Amount (${bill.currency})`} htmlFor="bp-amount" required error={invalid ? `Up to ${bill.open}` : undefined}>
              <Input id="bp-amount" placeholder="For example: 25000" inputMode="decimal" value={amount} className="text-right font-mono" onChange={(e) => setAmount(e.target.value.replace(/[^\d.,]/g, ""))} />
            </Field>
          </div>
          <Field label="Method" htmlFor="bp-method">
            <NativeSelect id="bp-method" value={method} onChange={(e) => setMethod(e.target.value)}>
              {PAY_METHODS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field label="Paid from" htmlFor="bp-bank" hint="Optional: the bank account">
            <NativeSelect id="bp-bank" value={bankAccountId} onChange={(e) => setBankAccountId(e.target.value)}>
              <option value="">Not stated</option>
              {(banks.data ?? [])
                .filter((b) => b.currency === bill.currency)
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} · {b.name}
                  </option>
                ))}
            </NativeSelect>
          </Field>
          <Field label="Reference" htmlFor="bp-ref" hint="Optional. Transfer or cheque number. Never a card number.">
            <Input id="bp-ref" placeholder="For example: TRF-20481" value={reference} maxLength={80} onChange={(e) => setReference(e.target.value)} />
          </Field>
          <Field label="Notes" htmlFor="bp-notes" hint="Optional">
            <Textarea id="bp-notes" placeholder="For example: paid from the office account" rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={invalid} loading={pay.isPending}>
              Record payment
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** One bill: its details, payments (with "mark unpaid"), files, note and delete. Read again from the list after each change. */
function BillSheet({ bill, onClose }: { bill: BillView | undefined; onClose: () => void }) {
  const canEdit = useCan("finance.entry_create");
  const askReason = useReason();
  const payments = usePaymentsMade(bill?.partyId);
  const removePayment = useFinanceAction((v: { id: string; reason: string }) => financeApi.removePayment(v.id, v.reason));
  const cancel = useFinanceAction((v: { id: string; reason: string }) => financeApi.cancelBill(v.id, v.reason));
  const note = useFinanceAction((v: { id: string; notes: string }) => financeApi.billNotes(v.id, v.notes));
  const addFile = useFinanceAction((v: { id: string; file: File }) => financeApi.addBillFile(v.id, v.file));
  const removeFile = useFinanceAction(financeApi.removeReceipt);
  const input = React.useRef<HTMLInputElement>(null);
  const mine = (payments.data ?? []).flatMap((p) => {
    const share = p.allocations.find((a) => a.billId === bill?.id);
    return share ? [{ payment: p, amount: share.amount }] : [];
  });

  const run = async (work: () => Promise<unknown>, done: string, failed: string) => {
    try {
      await work();
      toast.success(done);
      return true;
    } catch (e) {
      toast.error(messageOf(e, failed));
      return false;
    }
  };

  const markUnpaid = async (id: string) => {
    const reason = await askReason({ title: "Mark unpaid", description: "Use this for a payment recorded by mistake. It is taken off the bill and kept in the history.", confirmLabel: "Mark unpaid", destructive: true });
    if (reason) await run(() => removePayment.mutateAsync({ id, reason }), "Payment taken back", "Couldn't take the payment back.");
  };

  const remove = async () => {
    if (!bill) return;
    const reason = await askReason({ title: `Delete ${bill.number}`, description: `It leaves the list and totals. The reason is kept in the audit log.${ledgerStays(bill.ledgerEntries)}`, confirmLabel: "Delete bill", destructive: true });
    if (reason && (await run(() => cancel.mutateAsync({ id: bill.id, reason }), "Bill deleted", "Couldn't delete the bill."))) onClose();
  };

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent size="lg">
        <SheetHeader>
          <SheetTitle>{bill?.number ?? "Bill"}</SheetTitle>
          <SheetDescription>{bill ? `${bill.partyName} · ${bill.description}` : "This bill is no longer in the list."}</SheetDescription>
        </SheetHeader>
        {bill && (
          <SheetBody className="grid content-start gap-6">
            <DetailList
              columns={2}
              items={[
                ["Bill date", formatDate(bill.billDate)],
                ["Due", formatDate(bill.dueDate)],
                ["Amount", <Money key="t" value={{ amount: bill.total, currency: bill.currency }} exact />],
                ["Outstanding", <Money key="o" value={{ amount: bill.open, currency: bill.currency }} exact className="font-semibold" />],
                ["Status", <StatusBadge key="s" {...STATUS[bill.status]} />],
                ["Category", bill.category ?? "—"],
                ["Their bill number", bill.vendorRef ?? "—"],
                ["Ledger", <LedgerCell key="l" type="bill" id={bill.id} reference={bill.number} entries={bill.ledgerEntries} />],
              ]}
            />

            <section className="grid gap-2">
              <h3 className="text-[13px] font-semibold">Payments</h3>
              {!mine.length && <p className="text-[13px] text-muted-foreground">No payments yet.</p>}
              {mine.map(({ payment: p, amount }) => (
                <div key={p.id} className="flex items-start justify-between gap-3 rounded-lg border border-border px-3 py-2 text-[13px]">
                  <div>
                    <p className="font-medium">
                      {formatDate(p.paymentDate)}
                      {p.method ? ` · ${p.method}` : ""}
                    </p>
                    <p className="text-[12px] text-muted-foreground">{[p.bankAccountName, p.reference, p.notes].filter(Boolean).join(" · ")}</p>
                  </div>
                  <div className="grid justify-items-end gap-1">
                    <Money value={{ amount, currency: p.currency }} exact />
                    {canEdit && !p.entryId && (
                      <Button size="sm" variant="ghost" className="h-7 px-2 text-[12px]" onClick={() => markUnpaid(p.id)}>
                        <Undo2 /> Mark unpaid
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </section>

            <section className="grid gap-2">
              <div className="flex items-center justify-between">
                <h3 className="text-[13px] font-semibold">Attachments</h3>
                {canEdit && (
                  <Button size="sm" variant="outline" onClick={() => input.current?.click()} loading={addFile.isPending}>
                    <Paperclip /> Attach
                  </Button>
                )}
              </div>
              <input
                ref={input}
                type="file"
                accept={RECEIPT_ACCEPT}
                className="hidden"
                aria-label="Attach a file to the bill"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  const problem = attachmentProblem(file, RECEIPT_EXTENSIONS);
                  if (problem) return void toast.error(problem);
                  await run(() => addFile.mutateAsync({ id: bill.id, file }), "File attached", "Couldn't attach the file.");
                }}
              />
              {!bill.receipts.length && <p className="text-[13px] text-muted-foreground">No files yet.</p>}
              {bill.receipts.map((r) => (
                <div key={r.id} className="relative">
                  <FileCard file={r} onOpen={() => openFile(r)} />
                  {canEdit && (
                    <button type="button" className="absolute right-2 top-2 rounded p-1 text-muted-foreground hover:bg-muted" aria-label={`Remove ${r.fileName}`} onClick={() => run(() => removeFile.mutateAsync(r.id), "File removed", "Couldn't remove the file.")}>
                      <X className="size-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </section>

            <NotesCard value={bill.notes ?? undefined} canEdit={canEdit} onSave={(notes) => note.mutateAsync({ id: bill.id, notes })} placeholder="For example: Prepaid for 12 months. Ask the vendor for a receipt each quarter." />

            {canEdit && canChange(bill) && (
              <Button variant="ghost" className="w-fit text-danger" onClick={remove}>
                <Trash2 /> Delete bill
              </Button>
            )}
          </SheetBody>
        )}
      </SheetContent>
    </Sheet>
  );
}
