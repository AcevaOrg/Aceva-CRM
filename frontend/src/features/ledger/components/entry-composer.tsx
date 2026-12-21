"use client";
import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CornerDownLeft, Lock, Paperclip, Plus, Send, Trash2, X } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { NativeSelect, SegmentedControl } from "@/components/ui/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input, Textarea } from "@/components/ui/input";
import { Tip } from "@/components/ui/overlays";
import { SelectWithAdd } from "@/components/ui/select-with-add";
import { RequireAccess } from "@/components/shared/can";

import { EmployeeSelect } from "@/components/shared/pickers";
import { ListSkeleton } from "@/components/shared/states";
import { FileCard } from "@/components/shared/timeline";
import type { LinkableRecordView, LinkedRecordType } from "@aceva/contracts";
import { ACCOUNT_TYPE_LABEL } from "@/features/finance/components/finance-bits";
import { financeApi } from "@/features/finance/api";
import { useLinkable } from "@/features/finance/hooks";
import { useLookup } from "@/hooks/use-directory";
import { ApiError } from "@/lib/api/mock";
import { useCan, useViewer } from "@/lib/auth/viewer";
import { isLive } from "@/lib/api/http";
import { attachmentProblem, RECEIPT_ACCEPT, RECEIPT_EXTENSIONS } from "@/lib/attachments";
import { formatMonthKey } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { useUi } from "@/lib/ui-store";
import { cn, uid } from "@/lib/utils";
import type { Attachment, Currency } from "@/types";
import { useAccounts, useEntry, useFinanceProjects, useParties, usePeriods, useRates, useSaveEntry } from "../hooks";
import { stashReceiptFile } from "../live-api";
import { openReceipt } from "../open-receipt";
import type { AccountGroup, JournalEntry, Party } from "../types";
import { approverFor, balanceCheck, ceoNotified, CEO_NOTIFY_ABOVE, DIRECTOR_MADE_IT, monthKeyOf, num, round2, touchesCapitalOrLoan } from "../logic";
import { AccountPicker } from "./account-picker";
import { BalanceMeter } from "./balance-meter";
import { ApprovalChip } from "./ledger-bits";
import { QuickAddAccountDialog, QuickAddPartyDialog, QuickAddProjectDialog } from "./quick-add";

interface DraftLine {
  key: string;
  accountId: string;
  description: string;
  debit: string;
  credit: string;
  partyId: string;
  empId: string;
  /** "" = the account's own type. */
  accountType: AccountGroup | "";
}

const blank = (): DraftLine => ({ key: uid("l"), accountId: "", description: "", debit: "", credit: "", partyId: "", empId: "", accountType: "" });

const RECORD_TYPES: LinkedRecordType[] = ["daily_record", "invoice", "bill", "subscription"];

function todayYmd() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function EntryComposerScreen() {
  return (
    <RequireAccess permission="finance.entry_create" mode="404">
      <EntryComposer />
    </RequireAccess>
  );
}

function EntryComposer() {
  const params = useSearchParams();
  const editId = params.get("edit") ?? undefined;
  // "Make entry" on a daily record, invoice, bill or subscription: ?from=type:id:reference
  const [fromType, fromId, fromRef] = (params.get("from") ?? "").split(":");
  const type = isLive("m9") && !editId && RECORD_TYPES.includes(fromType as LinkedRecordType) ? (fromType as LinkedRecordType) : undefined;
  const existing = useEntry(editId);
  const records = useLinkable(type ?? "daily_record", fromRef ?? "", !!type);
  if (editId && existing.isPending) return <ListSkeleton rows={8} />;
  if (type && records.isPending) return <ListSkeleton rows={8} />;
  const draft = existing.data?.status === "draft" ? existing.data : undefined;
  const source = type ? records.data?.find((r) => r.type === type && r.id === fromId) : undefined;
  return <ComposerForm key={draft?.id ?? source?.id ?? "new"} draft={draft} source={source} notEditable={existing.data && !draft ? existing.data : undefined} />;
}

function toYmd(iso: string) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function ComposerForm({ draft, notEditable, source }: { draft?: JournalEntry; notEditable?: JournalEntry; source?: LinkableRecordView }) {
  const router = useRouter();
  const viewer = useViewer();
  const lookup = useLookup();
  const accountsQ = useAccounts();
  const parties = useParties();
  const projects = useFinanceProjects();
  const periods = usePeriods();
  const rates = useRates();
  const save = useSaveEntry();
  const qc = useQueryClient();
  // Set when the server says the record is already in another entry: the person decides whether to link it twice.
  const [duplicate, setDuplicate] = React.useState<{ message: string; send: boolean } | null>(null);
  const sidebarCollapsed = useUi((s) => s.sidebarCollapsed);
  const canAdd = useCan("finance.entry_create");
  // "+ Add new…" in the project list, and in a line's client or vendor list (the kind is asked first: kind null = not chosen yet).
  const [addingProject, setAddingProject] = React.useState(false);
  const [addingParty, setAddingParty] = React.useState<{ lineKey: string; kind: Party["kind"] | null } | null>(null);
  // "+ Add new account…" in a line's account list: which line, and what was typed in the search box.
  const [addingAccount, setAddingAccount] = React.useState<{ lineKey: string; typed: string } | null>(null);

  // A loaded draft initialises the form once (the component is keyed by the draft id).
  const [date, setDate] = React.useState(() => (draft ? toYmd(draft.date) : source && source.date <= todayYmd() ? source.date : todayYmd()));
  const [description, setDescription] = React.useState(draft?.description ?? (source ? `${source.title} (${source.reference})` : ""));
  const [notes, setNotes] = React.useState(draft?.notes ?? "");
  const [projectId, setProjectId] = React.useState(draft?.projectId ?? "");
  const [currency, setCurrency] = React.useState<Currency>(draft?.currency ?? "PKR");
  const [rateInput, setRate] = React.useState<string | null>(draft && draft.currency === "USD" ? draft.exchangeRate : null);
  const [lines, setLines] = React.useState<DraftLine[]>(() =>
    draft
      ? draft.lines.map((l) => ({
          key: uid("l"),
          accountId: l.accountId,
          description: l.description ?? "",
          debit: num(l.debit) ? String(num(l.debit)) : "",
          credit: num(l.credit) ? String(num(l.credit)) : "",
          partyId: l.partyId ?? "",
          empId: l.empId ?? "",
          accountType: l.accountType ?? "",
        }))
      : source
        ? // The amounts are filled in; the person chooses the accounts.
          [
            { ...blank(), debit: String(num(source.amount)) },
            { ...blank(), credit: String(num(source.amount)) },
          ]
        : [blank(), blank()],
  );
  const [attachments, setAttachments] = React.useState<Attachment[]>(draft?.attachments ?? []);
  const [tried, setTried] = React.useState(false);
  const fileRef = React.useRef<HTMLInputElement>(null);

  const latestRate = rates.data?.[rates.data.length - 1]?.rate;
  const rate = rateInput ?? latestRate ?? "";

  const accounts = accountsQ.data ?? [];
  const me = viewer?.employee.empId ?? "";
  const fxRate = currency === "PKR" ? 1 : num(rate) || 1;
  const check = balanceCheck(lines.map((l) => ({ debit: l.debit || "0", credit: l.credit || "0", accountId: l.accountId })));
  const baseTotal = round2(check.debit * fxRate);
  const capital = touchesCapitalOrLoan(lines.filter((l) => l.accountId), accounts);
  const notifyCeo = ceoNotified(baseTotal, capital);
  // Live (m9): the SERVER decides the approval tier from the amount when the entry is submitted; nothing is routed here.
  const live = isLive("m9");
  const route = live ? { blocked: false, empId: undefined } : approverFor(me, lookup.employees);
  const approver = lookup.employee(route.empId);
  const month = date ? monthKeyOf(new Date(`${date}T12:00:00`)) : "";
  const period = periods.data?.find((p) => p.month === month);
  const locked = period?.status === "closed" || period?.status === "closing";
  const usedLines = lines.filter((l) => l.accountId || num(l.debit) || num(l.credit));

  const update = (key: string, patch: Partial<DraftLine>) =>
    setLines((ls) =>
      ls.map((l) => {
        if (l.key !== key) return l;
        const next = { ...l, ...patch };
        if (patch.debit && num(patch.debit) > 0) next.credit = "";
        if (patch.credit && num(patch.credit) > 0) next.debit = "";
        return next;
      }),
    );

  const addLine = (focus = true) => {
    const l = blank();
    // Pre-fill the amount that balances the entry.
    if (check.debit !== check.credit) {
      const d = round2(check.debit - check.credit);
      if (d > 0) l.credit = String(d);
      else l.debit = String(-d);
    }
    setLines((ls) => [...ls, l]);
    if (focus) setTimeout(() => document.getElementById(`acct-${l.key}`)?.focus(), 30);
  };

  const onEnter = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      addLine();
    }
  };

  // A file picked here but not saved yet is only dropped from the list. A saved one is taken off the draft on the server.
  const removeAttachment = async (id: string, stored: boolean) => {
    if (stored) {
      try {
        await financeApi.removeReceipt(id);
        // Marked old without reloading now, so that what is typed but not saved stays on the form.
        qc.invalidateQueries({ queryKey: ["ledger"], refetchType: "none" });
        toast.success("File removed from the draft");
      } catch (e) {
        return toast.error(e instanceof Error ? e.message : "Couldn't remove the file.");
      }
    }
    setAttachments((x) => x.filter((y) => y.id !== id));
  };

  const submit = async (send: boolean, confirmDuplicate = false): Promise<unknown> => {
    setTried(true);
    if (!description.trim()) return toast.error("Add a description for the entry.");
    if (send && !check.ok) return toast.error(check.problems[0] ?? "The entry isn't balanced yet.");
    try {
      const entry = await save.mutateAsync({
        draftId: draft?.id,
        date: new Date(`${date}T12:00:00`).toISOString(),
        description: description.trim(),
        notes: notes.trim() || undefined,
        projectId: projectId || undefined,
        currency,
        exchangeRate: currency === "PKR" ? "1" : String(fxRate),
        attachments,
        submit: send,
        lines: usedLines.map((l) => ({
          accountId: l.accountId,
          description: l.description || undefined,
          debit: (num(l.debit) || 0).toFixed(2),
          credit: (num(l.credit) || 0).toFixed(2),
          partyId: l.partyId || undefined,
          empId: l.empId || undefined,
          accountType: l.accountType || undefined,
        })),
        links: source ? [{ type: source.type, id: source.id }] : undefined,
        confirmDuplicate,
      });
      const posted = send && entry.status === "posted";
      toast.success(posted ? `${entry.number} finalized` : send ? `${entry.number} sent for approval` : `${entry.number} saved as a draft`, {
        description: posted
          ? "It is in the books. A mistake is corrected with a reversing entry."
          : send
            ? live
              ? `It needs ${entry.requiredApproverLabel ?? "the Director's"} approval before it is in the books.`
              : `It goes to ${lookup.employee(entry.approverEmpId)?.name ?? "the Director"} (Director) for approval.${entry.ceoNotified ? " The CEO / Founder / Owner is notified." : ""}`
            : "You can finish it later from the ledger.",
      });
      if (entry.filesNotSaved) toast.warning("The entry is saved, but a file wasn't attached", { description: entry.filesNotSaved.join(" ") });
      router.push(`/finance/ledger/${entry.id}`);
    } catch (err) {
      // The record is already in another entry: it is linked twice only when the person says so.
      if (err instanceof ApiError && err.code === "already_posted" && !confirmDuplicate) return setDuplicate({ message: err.message, send });
      toast.error(err instanceof Error ? err.message : "Couldn't save the entry.");
    }
  };

  const editing = draft;

  return (
    <>
      <PageHeader
        title={editing ? `Edit draft ${editing.number}` : "New journal entry"}
        description={live ? "Debits must equal credits before the entry can be finalized; a draft may be unbalanced. Press Enter in any line to add another." : "Debits must equal credits before the entry can be submitted. Press Enter in any line to add another."}
        back={{ href: editing ? `/finance/ledger/${editing.id}` : "/finance/ledger", label: editing ? editing.number : "Ledger" }}
        seal="highly"
      />

      {notEditable && (
        <p className="mb-4 rounded-lg border border-warning/40 bg-warning/12 px-3 py-2 text-[13px]">
          {notEditable.number} is {notEditable.status.replace("_", " ")}, so it can&apos;t be edited. This form starts a new entry instead.
        </p>
      )}

      {source && (
        <div className="mb-4 rounded-lg border border-border bg-muted/50 px-3 py-2 text-[13px]">
          Entry for <span className="font-medium">{source.reference}</span> · {source.title} · {formatMoney(Number(source.amount), { exact: true })}. It is linked when you save. Choose the accounts and check
          the amounts.
          {source.postedIn.length > 0 && (
            <span className="block text-warning">Already in {source.postedIn.map((p) => p.number).join(", ")}. Saving again asks you to confirm.</span>
          )}
        </div>
      )}

      <div className="grid gap-5 pb-40">
        <Card className="grid gap-4 p-5 md:grid-cols-2 xl:grid-cols-[160px_minmax(0,1fr)_minmax(0,0.8fr)_auto_140px]">
          <Field label="Date" htmlFor="je-date" required error={locked ? "This month is closed" : undefined}>
            <Input id="je-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-invalid={locked || undefined} />
          </Field>
          <Field label="Description" htmlFor="je-desc" required error={tried && !description.trim() ? "Required" : undefined}>
            <Input id="je-desc" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Annual hosting prepayment" />
          </Field>
          <Field label="Project or client" htmlFor="je-project" hint="Optional: shows profit by project">
            <SelectWithAdd id="je-project" value={projectId} onChange={(e) => setProjectId(e.target.value)} onAdd={() => setAddingProject(true)} canAdd={canAdd}>
              <option value="">No project</option>
              {(projects.data ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </SelectWithAdd>
          </Field>
          <Field label="Currency">
            <SegmentedControl value={currency} onChange={setCurrency} options={[{ value: "PKR", label: "PKR" }, { value: "USD", label: "USD" }]} ariaLabel="Currency" />
          </Field>
          <Field label="Rate (PKR per USD)" htmlFor="je-rate" hint={currency === "USD" ? "Saved on the entry" : "Only for USD"}>
            <Input id="je-rate" inputMode="decimal" value={currency === "PKR" ? "1.00" : rate} disabled={currency === "PKR"} onChange={(e) => setRate(e.target.value)} placeholder="281.50" className="font-mono" />
          </Field>
          <Field label="Notes" htmlFor="je-notes" hint={`Optional. Anything the approver or a later reader should know. ${notes.length} of 2000 characters.`} className="md:col-span-2 xl:col-span-5">
            <Textarea id="je-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} rows={3} placeholder="For example: Hosting is prepaid for 12 months. The invoice is attached and the Director agreed by phone." />
          </Field>
        </Card>

        {locked && (
          <div role="alert" className="flex items-start gap-3 rounded-xl border border-danger/30 bg-danger/8 px-4 py-3 text-[13px]">
            <Lock className="mt-0.5 size-4 shrink-0 text-danger" />
            <p>
              <span className="font-semibold">{formatMonthKey(month)} is closed.</span> Entries can&apos;t be dated in a closed month. Only the Director can reopen it (the reopening is logged and the CEO / Founder / Owner is notified), or date the entry in an open month.
            </p>
          </div>
        )}

        <Card className="overflow-hidden">
          <div className="hidden grid-cols-[minmax(220px,1.5fr)_minmax(140px,1fr)_130px_130px_minmax(150px,1fr)_minmax(150px,1fr)_40px] gap-2 border-b border-border bg-muted/50 px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground xl:grid">
            <span>Account</span>
            <span>Line description</span>
            <span className="text-right">Debit ({currency})</span>
            <span className="text-right">Credit ({currency})</span>
            <span>Client or vendor</span>
            <span>Employee</span>
            <span />
          </div>
          <ul className="divide-y divide-border">
            {lines.map((l, i) => {
              const lineInvalid = tried && (num(l.debit) > 0 || num(l.credit) > 0) && !l.accountId;
              return (
                <li key={l.key} className="grid gap-2 px-4 py-3 sm:grid-cols-2 xl:grid-cols-[minmax(220px,1.5fr)_minmax(140px,1fr)_130px_130px_minmax(150px,1fr)_minmax(150px,1fr)_40px] xl:items-center">
                  <div className="sm:col-span-2 xl:col-span-1">
                    <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground xl:hidden">Line {i + 1}</span>
                    <AccountPicker id={`acct-${l.key}`} accounts={accounts} value={l.accountId} onChange={(id) => update(l.key, { accountId: id, accountType: "" })} invalid={lineInvalid} onAdd={canAdd ? (typed) => setAddingAccount({ lineKey: l.key, typed }) : undefined} />
                    {live && l.accountId && (
                      <label className="mt-1 flex items-center gap-2 text-[11.5px] text-muted-foreground">
                        Type
                        <NativeSelect
                          aria-label={`Line ${i + 1} account type`}
                          className="w-32 [&_select]:h-7 [&_select]:text-[12px]"
                          value={l.accountType || (accounts.find((a) => a.id === l.accountId)?.group ?? "")}
                          onChange={(e) => update(l.key, { accountType: e.target.value as AccountGroup })}
                        >
                          {Object.entries(ACCOUNT_TYPE_LABEL).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </NativeSelect>
                      </label>
                    )}
                  </div>
                  <Input value={l.description} onChange={(e) => update(l.key, { description: e.target.value })} onKeyDown={onEnter} placeholder="Optional" aria-label={`Line ${i + 1} description`} className="sm:col-span-2 xl:col-span-1" />
                  <Input inputMode="decimal" value={l.debit} onChange={(e) => update(l.key, { debit: e.target.value.replace(/[^\d.]/g, "") })} onKeyDown={onEnter} placeholder="Debit" aria-label={`Line ${i + 1} debit`} className="text-right font-mono" />
                  <Input inputMode="decimal" value={l.credit} onChange={(e) => update(l.key, { credit: e.target.value.replace(/[^\d.]/g, "") })} onKeyDown={onEnter} placeholder="Credit" aria-label={`Line ${i + 1} credit`} className="text-right font-mono" />
                  <SelectWithAdd value={l.partyId} onChange={(e) => update(l.key, { partyId: e.target.value })} onAdd={() => setAddingParty({ lineKey: l.key, kind: null })} canAdd={canAdd} aria-label={`Line ${i + 1} client or vendor`}>
                    <option value="">No client or vendor</option>
                    <optgroup label="Clients">
                      {(parties.data ?? []).filter((p) => p.kind === "client").map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Vendors">
                      {(parties.data ?? []).filter((p) => p.kind === "vendor").map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </optgroup>
                  </SelectWithAdd>
                  <EmployeeSelect value={l.empId} onChange={(v) => update(l.key, { empId: v })} placeholder="No employee" />
                  <Tip content="Remove line">
                    <Button size="icon-sm" variant="ghost" onClick={() => setLines((ls) => (ls.length > 2 ? ls.filter((x) => x.key !== l.key) : ls.map((x) => (x.key === l.key ? blank() : x))))} aria-label={`Remove line ${i + 1}`} className="justify-self-end">
                      <Trash2 />
                    </Button>
                  </Tip>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3">
            <Button variant="outline" size="sm" onClick={() => addLine()}>
              <Plus /> Add line
            </Button>
            <p className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
              <CornerDownLeft className="size-3.5" /> Enter adds a line pre-filled with the amount that balances the entry
            </p>
          </div>
        </Card>

        <Card className="grid gap-3 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-[14px] font-semibold">Receipt or supporting file</p>
              <p className="text-[12.5px] text-muted-foreground">PDF, photo, Excel or ZIP, up to 10 MB. Stored privately.</p>
            </div>
            <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
              <Paperclip /> Attach file
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept={RECEIPT_ACCEPT}
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (!f) return;
                const problem = attachmentProblem(f, RECEIPT_EXTENSIONS);
                if (problem) return toast.error(problem);
                const added = { id: uid("att"), fileName: f.name, sizeBytes: f.size, mimeType: f.type, uploadedAt: new Date().toISOString(), uploadedBy: me };
                stashReceiptFile(added.id, f); // live mode uploads the real file after the entry is saved
                setAttachments((a) => [...a, added]);
              }}
            />
          </div>
          {attachments.length > 0 && (
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {attachments.map((a) => {
                // A file already on the server can be opened, and taken off while the entry is still a draft (the server keeps it).
                const stored = live && !!draft?.attachments.some((x) => x.id === a.id);
                return (
                  <div key={a.id} className="relative">
                    <FileCard file={a} onOpen={stored ? () => openReceipt(a) : undefined} />
                    <button type="button" className="absolute right-2 top-2 rounded p-1 text-muted-foreground hover:bg-muted" onClick={() => removeAttachment(a.id, stored)} aria-label={`Remove ${a.fileName}`}>
                      <X className="size-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </div>

      {/* Sticky footer: balance meter, approval routing, actions */}
      <div className={cn("fixed inset-x-0 bottom-0 z-20 border-t border-border bg-background/92 backdrop-blur-md lg:left-[72px]", !sidebarCollapsed && "xl:left-[264px]")}>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3 sm:px-6 lg:px-8">
          <BalanceMeter debit={check.debit} credit={check.credit} currency={currency} />
          <div className="grid min-w-0 flex-1 gap-1 text-[12.5px]">
            {live ? (
              <span className="text-muted-foreground">
                {check.debit > 0 ? `${formatMoney(baseTotal, { exact: true })}${capital ? " · share capital or loan" : ""} · ` : ""}
                Finalizing puts an ordinary entry in the books at once. A large one (limit in Settings), share capital or a loan goes to the Director first.
              </span>
            ) : route.blocked ? (
              <span className="text-danger">{DIRECTOR_MADE_IT}</span>
            ) : check.debit > 0 ? (
              <>
                <span className="flex flex-wrap items-center gap-2">
                  <ApprovalChip ceoNotified={notifyCeo} />
                  <span className="text-muted-foreground">
                    {formatMoney(baseTotal, { exact: true })}
                    {capital ? " · share capital or loan" : ""}
                  </span>
                </span>
                <span className="text-muted-foreground">
                  Goes to <span className="font-medium text-foreground">{approver?.name ?? "the Director"}</span> (Director) for approval
                  {notifyCeo ? `. Above PKR ${CEO_NOTIFY_ABOVE.toLocaleString("en-PK")}, or capital or loans, the CEO / Founder / Owner is notified (view only)` : ""}.
                </span>
              </>
            ) : (
              <span className="text-muted-foreground">Every entry → Director, any amount · above PKR 500,000, and capital or loans, the CEO / Founder / Owner is notified</span>
            )}
          </div>
          <div className="ml-auto flex gap-2">
            <Button variant="outline" onClick={() => submit(false)} loading={save.isPending && !save.variables?.submit} disabled={locked || save.isPending}>
              Save draft
            </Button>
            <Tip content={!check.ok ? (check.problems[0] ?? "Balance the entry first") : undefined}>
              <span>
                <Button onClick={() => submit(true)} disabled={!check.ok || locked || route.blocked || save.isPending} loading={save.isPending && !!save.variables?.submit}>
                  <Send /> {live ? "Finalize" : "Submit for approval"}
                </Button>
              </span>
            </Tip>
          </div>
        </div>
      </div>

      {duplicate && (
        <Dialog open onOpenChange={(o) => !o && setDuplicate(null)}>
          <DialogContent size="sm">
            <DialogHeader>
              <DialogTitle>This record is already in the ledger</DialogTitle>
              <DialogDescription>{duplicate.message}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDuplicate(null)}>
                Cancel
              </Button>
              <Button
                type="button"
                onClick={() => {
                  setDuplicate(null);
                  void submit(duplicate.send, true);
                }}
              >
                Make a second entry
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {addingProject && <QuickAddProjectDialog onCreated={(project) => setProjectId(project.id)} onClose={() => setAddingProject(false)} />}
      {addingParty && addingParty.kind === null && <PartyKindDialog onChoose={(kind) => setAddingParty({ lineKey: addingParty.lineKey, kind })} onClose={() => setAddingParty(null)} />}
      {addingAccount && (
        <QuickAddAccountDialog accounts={accounts} defaultGroup="expense" initialName={addingAccount.typed} onCreated={(a) => update(addingAccount.lineKey, { accountId: a.id })} onClose={() => setAddingAccount(null)} />
      )}
      {addingParty && addingParty.kind !== null && (
        <QuickAddPartyDialog kind={addingParty.kind} onCreated={(party) => update(addingParty.lineKey, { partyId: party.id })} onClose={() => setAddingParty(null)} />
      )}
    </>
  );
}

/** The small first step of "+ Add new…" on a line: a line can take a client or a vendor, so ask which one to add. */
function PartyKindDialog({ onChoose, onClose }: { onChoose: (kind: Party["kind"]) => void; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Add a client or a vendor</DialogTitle>
          <DialogDescription>Which one do you want to add to this line?</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <Button type="button" variant="outline" onClick={() => onChoose("client")}>
            Client
          </Button>
          <Button type="button" variant="outline" onClick={() => onChoose("vendor")}>
            Vendor
          </Button>
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
