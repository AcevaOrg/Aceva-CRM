"use client";
/**
 * Financial statements the Finance Manager prepares by hand: cash flow, income, changes in equity and balance sheet
 * (docs/FINANCE-MODULE.md). The ledger is shown beside the statement for reference; only what the person puts in is in the
 * statement, in the section they choose. The system adds up, and says when the balance sheet does not balance. It never
 * changes a figure.
 */
import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { ArrowLeft, BadgeCheck, BookOpen, CircleAlert, FilePlus2, History, Lock, Plus, Printer, Save, Trash2, Undo2, X } from "lucide-react";
import {
  computeFinanceStatement, FINANCE_STATEMENT_SECTIONS, FINANCE_STATEMENT_TITLES, FINANCE_STATEMENT_TYPES, type FinanceStatementLineInput,
  type FinanceStatementReferenceView, type FinanceStatementSummaryView, type FinanceStatementType, type FinanceStatementView,
} from "@aceva/contracts";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect, SegmentedControl } from "@/components/ui/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input, Textarea } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { StatusBadge } from "@/components/shared/chips";
import { DataTable, type Column } from "@/components/shared/data-table";
import { useReason } from "@/components/shared/dialogs";
import { Money, Mono } from "@/components/shared/money";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/shared/states";
import { useLookup } from "@/hooks/use-directory";
import { useUrlState } from "@/hooks/use-url-state";
import { useCan } from "@/lib/auth/viewer";
import { formatDate, formatDateTime, monthKey, pkCalendarDay } from "@/lib/dates";
import { toNumber } from "@/lib/format";
import { uid } from "@/lib/utils";
import { financeApi } from "../api";
import { useFinanceAction, useFinanceDelete, useStatement, useStatementReference, useStatements } from "../hooks";
import { cleanAmount, FinancePage, messageOf } from "./finance-bits";
import { FinanceStatementPaper, periodText, statementGroups, statementResults } from "./statement-paper";

const SHORT: Record<FinanceStatementType, string> = { "cash-flow": "Cash flow", income: "Income statement", equity: "Changes in equity", "balance-sheet": "Balance sheet" };
type Tab = FinanceStatementType | "books";

export function FinanceStatementsScreen({ books }: { books?: React.ReactNode }) {
  return (
    <FinancePage title="Financial statements" permission="statements.view">
      <Statements books={books} />
    </FinancePage>
  );
}

function Statements({ books }: { books?: React.ReactNode }) {
  const router = useRouter();
  const params = useSearchParams();
  const [tab] = useUrlState<Tab>("tab", "cash-flow");
  const openId = params.get("s") ?? undefined;
  // The tab and the open statement change together, in one address.
  const go = (next: Tab, id?: string) => {
    const p = new URLSearchParams();
    if (next !== "cash-flow") p.set("tab", next);
    if (id) p.set("s", id);
    router.replace(`/finance/statements${p.size ? `?${p}` : ""}`, { scroll: false });
  };
  const type = FINANCE_STATEMENT_TYPES.find((t) => t === tab);

  return (
    <>
      <div className="print:hidden">
        <PageHeader
          title="Financial statements"
          description="Prepared by the Finance Manager. The general ledger is shown for reference; you choose what goes into each statement, and the totals are worked out for you."
          seal="highly"
        />
      </div>
      <Tabs value={tab} onValueChange={(v) => go(v as Tab)}>
        <TabsList className="print:hidden">
          {FINANCE_STATEMENT_TYPES.map((t) => (
            <TabsTrigger key={t} value={t}>
              {SHORT[t]}
            </TabsTrigger>
          ))}
          {books && <TabsTrigger value="books">From the books</TabsTrigger>}
        </TabsList>
        {FINANCE_STATEMENT_TYPES.map((t) => (
          <TabsContent key={t} value={t}>
            {type === t && (openId ? <OpenStatement id={openId} onBack={() => go(t)} /> : <StatementList type={t} onOpen={(id) => go(t, id)} />)}
          </TabsContent>
        ))}
        {books && <TabsContent value="books">{books}</TabsContent>}
      </Tabs>
    </>
  );
}

// ------------------------------------------------------------------------------------------------------------- the list

const mainFigure = (s: FinanceStatementSummaryView) => statementResults(s.type, s.totals).at(s.type === "balance-sheet" ? 0 : -1)!;

function StatementList({ type, onOpen }: { type: FinanceStatementType; onOpen: (id: string) => void }) {
  const q = useStatements(type);
  const canPrepare = useCan("finance.entry_create");
  const [creating, setCreating] = React.useState(false);
  const lookup = useLookup();

  const columns: Column<FinanceStatementSummaryView>[] = [
    { key: "title", header: "Statement", sortValue: (s) => s.title, cell: (s) => <span className="font-medium">{s.title}</span> },
    { key: "period", header: "Period", sortValue: (s) => s.to, cell: (s) => <span className="whitespace-nowrap">{periodText(s.type, s.from, s.to)}</span> },
    { key: "status", header: "Status", sortValue: (s) => s.status, cell: (s) => <StatusBadge label={s.status === "final" ? "Final" : "Draft"} tone={s.status === "final" ? "success" : "neutral"} /> },
    {
      key: "figure",
      header: type === "cash-flow" ? "Net cash flow" : type === "income" ? "Net profit or loss" : type === "equity" ? "Closing equity" : "Total assets",
      align: "right",
      cell: (s) => (
        <div className="grid justify-items-end">
          <Money value={toNumber(mainFigure(s).value)} exact />
          {s.totals.balanced === false && <span className="text-[11.5px] font-medium text-danger">Does not balance</span>}
        </div>
      ),
    },
    {
      key: "updated",
      header: "Last change",
      hideOnMobile: true,
      sortValue: (s) => s.updatedAt,
      cell: (s) => (
        <span className="text-[12.5px] text-muted-foreground">
          {s.updatedByEmpId ? `${lookup.employee(s.updatedByEmpId)?.name ?? s.updatedByEmpId} · ` : ""}
          {formatDateTime(s.updatedAt)}
        </span>
      ),
    },
  ];

  return (
    <div className="grid gap-4">
      {canPrepare && (
        <div className="flex justify-end">
          <Button onClick={() => setCreating(true)}>
            <FilePlus2 /> New {SHORT[type].toLowerCase()}
          </Button>
        </div>
      )}
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <DataTable
          rows={q.data}
          loading={q.isPending}
          columns={columns}
          rowKey={(s) => s.id}
          onRowClick={(s) => onOpen(s.id)}
          initialSort={{ key: "period", dir: "desc" }}
          pageSize={12}
          empty={<EmptyState compact icon={<BookOpen />} title={`No ${SHORT[type].toLowerCase()} yet`} description={canPrepare ? "Start one for a month, a quarter or a year." : "The finance person has not prepared one yet."} />}
        />
      )}
      {creating && <NewStatementDialog type={type} onClose={() => setCreating(false)} onCreated={onOpen} />}
    </div>
  );
}

function NewStatementDialog({ type, onClose, onCreated }: { type: FinanceStatementType; onClose: () => void; onCreated: (id: string) => void }) {
  const today = pkCalendarDay();
  const [from, setFrom] = React.useState(`${monthKey()}-01`);
  const [to, setTo] = React.useState(today);
  const [title, setTitle] = React.useState(FINANCE_STATEMENT_TITLES[type]);
  const create = useFinanceAction(financeApi.createStatement);
  const valid = title.trim() && from && to && to >= from;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>New {SHORT[type].toLowerCase()}</DialogTitle>
          <DialogDescription>It starts empty, as a draft. You add the lines.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!valid) return;
            try {
              const made = await create.mutateAsync({ type, title: title.trim(), from, to, lines: [] });
              onCreated(made.id);
              onClose();
            } catch (err) {
              toast.error(messageOf(err, "Couldn't create the statement."));
            }
          }}
        >
          <Field label="Title" htmlFor="st-title" required>
            <Input id="st-title" placeholder="For example: Income statement, July 2026" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="From" htmlFor="st-from" required>
              <Input id="st-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </Field>
            <Field label={type === "balance-sheet" ? "As at" : "To"} htmlFor="st-to" required error={to && from && to < from ? "Before the start" : undefined}>
              <Input id="st-to" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
            </Field>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid} loading={create.isPending}>
              Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------------------------------------------- one statement

function OpenStatement({ id, onBack }: { id: string; onBack: () => void }) {
  const q = useStatement(id);
  if (q.isPending) return <ListSkeleton rows={8} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  // A new version from the server (saved, finalized, reopened) starts the form again from what is kept.
  return <Statement key={`${q.data.id}:${q.data.version}`} saved={q.data} onBack={onBack} />;
}

interface Line {
  key: string;
  section: string;
  title: string;
  amount: string;
  note: string;
  accountId: string | null;
  journalLineId: string | null;
  accountCode: string | null;
  entryNumber: string | null;
}

const fromView = (s: FinanceStatementView): Line[] => s.lines.map((l) => ({ ...l, key: l.id, note: l.note ?? "" }));
const AMOUNT = /^-?\d{1,11}(\.\d{1,2})?$/;

/** The lines as the server takes them, or why they cannot be saved yet. Empty rows are left out. */
function toInput(lines: Line[]): { lines: FinanceStatementLineInput[] } | { problem: string } {
  const out: FinanceStatementLineInput[] = [];
  for (const l of lines) {
    const title = l.title.trim();
    const amount = cleanAmount(l.amount);
    if (!title && !amount) continue;
    if (!title) return { problem: "Give every line a title." };
    if (!AMOUNT.test(amount)) return { problem: `“${title}” needs an amount, for example 1500, 1500.50 or -200.` };
    out.push({ section: l.section, title, amount, note: l.note.trim() || undefined, accountId: l.accountId, journalLineId: l.journalLineId });
  }
  return { lines: out };
}

function Statement({ saved, onBack }: { saved: FinanceStatementView; onBack: () => void }) {
  const type = saved.type;
  const canPrepare = useCan("finance.entry_create");
  const editable = canPrepare && saved.status === "draft";
  const lookup = useLookup();
  const askReason = useReason();

  const [title, setTitle] = React.useState(saved.title);
  const [from, setFrom] = React.useState(saved.from);
  const [to, setTo] = React.useState(saved.to);
  const [notes, setNotes] = React.useState(saved.notes ?? "");
  const [lines, setLines] = React.useState<Line[]>(() => fromView(saved));
  const [dirty, setDirty] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);

  const update = useFinanceAction((v: Parameters<typeof financeApi.updateStatement>[1]) => financeApi.updateStatement(saved.id, v));
  const finalize = useFinanceAction(financeApi.finalizeStatement);
  const reopen = useFinanceAction((reason: string) => financeApi.reopenStatement(saved.id, reason));
  const remove = useFinanceDelete(financeApi.removeStatement);

  const totals = computeFinanceStatement(type, lines.map((l) => ({ section: l.section, amount: cleanAmount(l.amount) })));
  const change = (fn: (ls: Line[]) => Line[]) => {
    setLines(fn);
    setDirty(true);
  };
  const setLine = (key: string, patch: Partial<Line>) => change((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const add = (line: Partial<Line> & { section: string }) =>
    change((ls) => [...ls, { key: uid("line"), title: "", amount: "", note: "", accountId: null, journalLineId: null, accountCode: null, entryNumber: null, ...line }]);

  /** Saves the form. Returns false (and says why) when it cannot be saved. */
  const save = async (quiet = false): Promise<boolean> => {
    const input = toInput(lines);
    if ("problem" in input) return !!toast.error(input.problem) && false;
    if (!title.trim()) return !!toast.error("Give the statement a title.") && false;
    if (!from || !to || to < from) return !!toast.error("The period cannot end before it starts.") && false;
    try {
      await update.mutateAsync({ version: saved.version, title: title.trim(), from, to, notes: notes.trim() || undefined, lines: input.lines });
      if (!quiet) {
        if (totals.balanced === false) toast.warning("Saved as a draft, but it does not balance", { description: `Difference: PKR ${totals.results.difference}. Nothing was adjusted.` });
        else toast.success("Statement saved");
      }
      return true;
    } catch (err) {
      toast.error(messageOf(err, "Couldn't save the statement."));
      return false;
    }
  };

  const doFinalize = async () => {
    if (totals.balanced === false) return void toast.error("It does not balance", { description: `Assets and liabilities plus equity differ by PKR ${totals.results.difference}. Correct the lines first.` });
    // Unsaved changes are saved first. The form then starts again from the saved copy, so finalize is asked for once more.
    if (dirty) {
      if (await save(true)) toast.info("Changes saved. Press Finalize again to make it final.");
      return;
    }
    try {
      await finalize.mutateAsync(saved.id);
      toast.success(`${saved.title} is final`, { description: "It now counts in the Insights dashboard." });
    } catch (err) {
      toast.error(messageOf(err, "Couldn't finalize the statement."));
    }
  };

  const doReopen = async () => {
    const reason = await askReason({ title: `Reopen ${saved.title}`, description: "It goes back to a draft so you can correct it. The reason is kept in its history.", confirmLabel: "Reopen" });
    if (!reason) return;
    try {
      await reopen.mutateAsync(reason);
      toast.success("Reopened as a draft");
    } catch (err) {
      toast.error(messageOf(err, "Couldn't reopen the statement."));
    }
  };

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft /> All {SHORT[type].toLowerCase()}s
        </Button>
        <StatusBadge label={saved.status === "final" ? "Final" : "Draft"} tone={saved.status === "final" ? "success" : "neutral"} />
        {dirty && <span className="text-[12.5px] text-warning">Changes not saved</span>}
        <span className="ml-auto flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => window.print()}>
            <Printer /> Print
          </Button>
          {editable && (
            <>
              <Button variant="ghost" onClick={() => setDeleting(true)}>
                <Trash2 /> Delete
              </Button>
              <Button variant="outline" onClick={() => save()} loading={update.isPending} disabled={!dirty}>
                <Save /> Save draft
              </Button>
              <Button onClick={doFinalize} loading={finalize.isPending}>
                <BadgeCheck /> Finalize
              </Button>
            </>
          )}
          {canPrepare && saved.status === "final" && (
            <Button variant="outline" onClick={doReopen} loading={reopen.isPending}>
              <Undo2 /> Reopen
            </Button>
          )}
        </span>
      </div>

      {saved.status === "final" && (
        <p className="flex items-center gap-2 rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-[13px] print:hidden">
          <Lock className="size-4 text-success" />
          Final{saved.finalizedByEmpId ? `, by ${lookup.employee(saved.finalizedByEmpId)?.name ?? saved.finalizedByEmpId}` : ""}
          {saved.finalizedAt ? ` on ${formatDateTime(saved.finalizedAt)}` : ""}. It cannot change unless it is reopened.
        </p>
      )}

      {!editable ? (
        <FinanceStatementPaper type={type} title={saved.title} from={saved.from} to={saved.to} status={saved.status} notes={saved.notes} lines={saved.lines.map((l) => ({ ...l, key: l.id }))} />
      ) : (
        <>
          {/* The printed page is the statement only, never the form. */}
          <FinanceStatementPaper type={type} title={title} from={from} to={to} status="draft" notes={notes} lines={lines.map((l) => ({ ...l, amount: cleanAmount(l.amount) || "0" }))} className="hidden print:block" />
          <div className="grid gap-4 print:hidden xl:grid-cols-[minmax(0,1fr)_400px]">
            <div className="grid content-start gap-4">
              <Card className="grid gap-3 p-4 sm:grid-cols-[minmax(0,1fr)_160px_160px]">
                <Field label="Title" htmlFor="st-title">
                  <Input id="st-title" placeholder="For example: Income statement, July 2026" value={title} maxLength={200} onChange={(e) => (setTitle(e.target.value), setDirty(true))} />
                </Field>
                <Field label="From" htmlFor="st-from">
                  <Input id="st-from" type="date" value={from} onChange={(e) => (setFrom(e.target.value), setDirty(true))} />
                </Field>
                <Field label={type === "balance-sheet" ? "As at" : "To"} htmlFor="st-to">
                  <Input id="st-to" type="date" value={to} min={from} onChange={(e) => (setTo(e.target.value), setDirty(true))} />
                </Field>
              </Card>

              {statementGroups(type).map((g) => (
                <Card key={g.key}>
                  <CardHeader className="pb-2">
                    <CardTitle>{g.label}</CardTitle>
                    <span className="text-[13px] font-semibold">
                      <Money value={toNumber(totals.groups[g.key])} exact />
                    </span>
                  </CardHeader>
                  <CardContent className="grid gap-4">
                    {g.sections.map((s) => (
                      <div key={s.key} className="grid gap-2">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-[12.5px] font-medium text-muted-foreground">{s.label}</p>
                          <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => add({ section: s.key })}>
                            <Plus /> Add line
                          </Button>
                        </div>
                        {lines
                          .filter((l) => l.section === s.key)
                          .map((l) => (
                            <div key={l.key} className="grid grid-cols-[minmax(0,1fr)_140px_32px] items-start gap-2">
                              <div className="grid gap-1">
                                <Input aria-label={`${s.label}: title`} value={l.title} maxLength={200} placeholder="Description" onChange={(e) => setLine(l.key, { title: e.target.value })} />
                                <Input aria-label={`${l.title || s.label}: note`} value={l.note} maxLength={300} placeholder="Note (optional)" className="h-7 text-[12px]" onChange={(e) => setLine(l.key, { note: e.target.value })} />
                                {(l.accountCode || l.entryNumber) && (
                                  <span className="text-[11.5px] text-muted-foreground">
                                    From {l.entryNumber ? <Mono>{l.entryNumber}</Mono> : null}
                                    {l.entryNumber && l.accountCode ? " · " : ""}
                                    {l.accountCode ? <>account <Mono>{l.accountCode}</Mono></> : null}
                                  </span>
                                )}
                              </div>
                              <Input aria-label={`${l.title || s.label}: amount`} inputMode="decimal" value={l.amount} placeholder="0.00" className="text-right font-mono" onChange={(e) => setLine(l.key, { amount: e.target.value.replace(/[^\d.,-]/g, "") })} />
                              <Button size="icon-sm" variant="ghost" aria-label={`Remove ${l.title || "line"}`} onClick={() => change((ls) => ls.filter((x) => x.key !== l.key))}>
                                <X />
                              </Button>
                            </div>
                          ))}
                      </div>
                    ))}
                  </CardContent>
                </Card>
              ))}

              <Card className="grid gap-2 p-4">
                {statementResults(type, totals).map((r, i, all) => (
                  <p key={r.label} className={i === all.length - 1 ? "flex justify-between border-t border-border pt-2 text-[15px] font-semibold" : "flex justify-between text-[13px]"}>
                    <span>{r.label}</span>
                    <Money value={toNumber(r.value)} exact />
                  </p>
                ))}
                {totals.balanced === false && (
                  <p role="alert" className="flex items-start gap-2 rounded-lg border border-danger/35 bg-danger/8 px-3 py-2 text-[13px]">
                    <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" />
                    <span>
                      <span className="font-semibold">Assets do not equal liabilities plus equity.</span> Difference: <Money value={toNumber(totals.results.difference)} exact />. Nothing is adjusted for you, and it cannot be finalized until it balances.
                    </span>
                  </p>
                )}
                {totals.balanced === true && lines.length > 0 && <p className="text-[13px] font-medium text-success">Assets = Liabilities + Equity</p>}
              </Card>

              <Card className="p-4">
                <Field label="Notes" htmlFor="st-notes" hint="Optional. Printed under the statement.">
                  <Textarea id="st-notes" placeholder="For example: figures checked against the bank statement" value={notes} maxLength={2000} rows={3} onChange={(e) => (setNotes(e.target.value), setDirty(true))} />
                </Field>
              </Card>
            </div>

            <ReferencePanel type={type} from={from} to={to} lines={lines} onAdd={add} />
          </div>
        </>
      )}

      {saved.history.length > 0 && (
        <Card className="print:hidden">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <History className="size-4" /> History
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="grid gap-1 text-[12.5px]">
              {[...saved.history].reverse().map((h, i) => (
                <li key={i} className="flex flex-wrap gap-x-2">
                  <span className="font-medium capitalize">{h.action}</span>
                  <span className="text-muted-foreground">
                    {h.byEmpId ? `${lookup.employee(h.byEmpId)?.name ?? h.byEmpId} · ` : ""}
                    {formatDateTime(h.at)}
                    {h.note ? ` · ${h.note}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {deleting && (
        <Dialog open onOpenChange={(o) => !o && setDeleting(false)}>
          <DialogContent size="sm">
            <DialogHeader>
              <DialogTitle>Delete this draft statement?</DialogTitle>
              <DialogDescription>
                {saved.title} · {periodText(type, saved.from, saved.to)}. The ledger is not affected. The deletion is in the audit log.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setDeleting(false)}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                loading={remove.isPending}
                onClick={async () => {
                  try {
                    await remove.mutateAsync(saved.id);
                    toast.success("Draft deleted");
                    onBack();
                  } catch (err) {
                    toast.error(messageOf(err, "Couldn't delete the statement."));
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

// ------------------------------------------------------------------------------------------- the ledger, for reference

interface Pick {
  title: string;
  accountId: string;
  accountCode: string;
  journalLineId: string | null;
  entryNumber: string | null;
  /** The amounts the person can take; the first is offered. */
  amounts: { label: string; value: string }[];
}

type Account = FinanceStatementReferenceView["accounts"][number];

const accountPick = (type: FinanceStatementType, a: Account): Pick => {
  const change = { label: "Change in the period", value: a.movement };
  const balance = { label: "Balance at the end", value: a.balance };
  return { title: a.name, accountId: a.accountId, accountCode: a.code, journalLineId: null, entryNumber: null, amounts: type === "balance-sheet" ? [balance, change] : [change, balance] };
};

function ReferencePanel({ type, from, to, lines, onAdd }: { type: FinanceStatementType; from: string; to: string; lines: Line[]; onAdd: (l: Partial<Line> & { section: string }) => void }) {
  const q = useStatementReference(from, to);
  const [view, setView] = React.useState<"accounts" | "entries">("accounts");
  const [search, setSearch] = React.useState("");
  const [picked, setPicked] = React.useState<Pick | null>(null);
  const needle = search.trim().toLowerCase();
  const accounts = (q.data?.accounts ?? []).filter((a) => !needle || `${a.code} ${a.name} ${a.group}`.toLowerCase().includes(needle));
  const entries = (q.data?.lines ?? []).filter((l) => !needle || `${l.entryNumber} ${l.description} ${l.accountCode} ${l.accountName}`.toLowerCase().includes(needle));
  const usedAccounts = new Set(lines.filter((l) => !l.journalLineId).map((l) => l.accountId));
  const usedLines = new Set(lines.map((l) => l.journalLineId));

  return (
    <Card className="flex max-h-[80vh] flex-col self-start overflow-hidden xl:sticky xl:top-4">
      <CardHeader className="pb-2">
        <div>
          <CardTitle>General ledger, for reference</CardTitle>
          <CardDescription>Finalized entries of this period. Nothing is added unless you add it.</CardDescription>
        </div>
      </CardHeader>
      <div className="grid gap-2 px-4 pb-3">
        <SegmentedControl
          value={view}
          onChange={setView}
          ariaLabel="Ledger view"
          options={[
            { value: "accounts", label: "Accounts" },
            { value: "entries", label: "Entries" },
          ]}
        />
        <Input type="search" aria-label="Search the ledger" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto border-t border-border">
        {q.isPending ? (
          <ListSkeleton rows={6} />
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : view === "accounts" ? (
          <ul className="divide-y divide-border">
            {accounts.map((a) => (
              <li key={a.accountId} className="flex items-center gap-2 px-4 py-2 text-[12.5px]">
                <div className="min-w-0 flex-1">
                  <p className="truncate">
                    <Mono className="text-muted-foreground">{a.code}</Mono> {a.name}
                  </p>
                  <p className="text-[11.5px] text-muted-foreground">
                    Change <Money value={toNumber(a.movement)} exact /> · Balance <Money value={toNumber(a.balance)} exact />
                    {usedAccounts.has(a.accountId) ? " · already in" : ""}
                  </p>
                </div>
                <Button size="sm" variant="outline" className="h-7 px-2" aria-label={`Add account ${a.name}`} onClick={() => setPicked(accountPick(type, a))}>
                  Add
                </Button>
              </li>
            ))}
            {!accounts.length && <li className="px-4 py-6 text-center text-[12.5px] text-muted-foreground">No accounts with figures in this period.</li>}
          </ul>
        ) : (
          <ul className="divide-y divide-border">
            {entries.map((l) => (
              <li key={l.journalLineId} className="flex items-center gap-2 px-4 py-2 text-[12.5px]">
                <div className="min-w-0 flex-1">
                  <p className="truncate">{l.description}</p>
                  <p className="text-[11.5px] text-muted-foreground">
                    {formatDate(l.date)} · <Mono>{l.entryNumber}</Mono> · {l.accountName}
                  </p>
                  <p className="text-[11.5px]">
                    {toNumber(l.debit) ? "Debit " : "Credit "}
                    <Money value={toNumber(toNumber(l.debit) ? l.debit : l.credit)} exact />
                    {usedLines.has(l.journalLineId) ? " · already in" : ""}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 px-2"
                  aria-label={`Add ${l.entryNumber} ${l.accountName}`}
                  onClick={() =>
                    setPicked({
                      title: l.description,
                      accountId: l.accountId,
                      accountCode: l.accountCode,
                      journalLineId: l.journalLineId,
                      entryNumber: l.entryNumber,
                      amounts: [{ label: "Amount of the line", value: toNumber(l.debit) ? l.debit : l.credit }],
                    })
                  }
                >
                  Add
                </Button>
              </li>
            ))}
            {!entries.length && <li className="px-4 py-6 text-center text-[12.5px] text-muted-foreground">No finalized entries in this period.</li>}
            {q.data.truncated && <li className="px-4 py-3 text-[11.5px] text-muted-foreground">Only the first entries are listed. Shorten the period to see the rest.</li>}
          </ul>
        )}
      </div>
      {picked && <AddPickDialog type={type} pick={picked} onClose={() => setPicked(null)} onAdd={onAdd} />}
    </Card>
  );
}

/** The person chooses the section, and can change the title and the amount. No section is chosen for them. */
function AddPickDialog({ type, pick, onClose, onAdd }: { type: FinanceStatementType; pick: Pick; onClose: () => void; onAdd: (l: Partial<Line> & { section: string }) => void }) {
  const [section, setSection] = React.useState("");
  const [title, setTitle] = React.useState(pick.title);
  const [amount, setAmount] = React.useState(pick.amounts[0].value);
  const valid = section && title.trim() && AMOUNT.test(cleanAmount(amount));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Add to the statement</DialogTitle>
          <DialogDescription>
            <Mono>{pick.accountCode}</Mono> {pick.title}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!valid) return;
            onAdd({ section, title: title.trim().slice(0, 200), amount: cleanAmount(amount), accountId: pick.accountId, accountCode: pick.accountCode, journalLineId: pick.journalLineId, entryNumber: pick.entryNumber });
            onClose();
          }}
        >
          <Field label="Section" htmlFor="pick-section" required>
            <NativeSelect id="pick-section" value={section} onChange={(e) => setSection(e.target.value)}>
              <option value="">Choose where it belongs</option>
              {FINANCE_STATEMENT_SECTIONS[type].map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field label="Description" htmlFor="pick-title" required>
            <Input id="pick-title" placeholder="For example: Client payments received" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          {pick.amounts.length > 1 && (
            <div className="flex flex-wrap gap-2">
              {pick.amounts.map((a) => (
                <Button key={a.label} type="button" size="sm" variant={amount === a.value ? "secondary" : "outline"} onClick={() => setAmount(a.value)}>
                  {a.label}: <Money value={toNumber(a.value)} exact />
                </Button>
              ))}
            </div>
          )}
          <Field label="Amount (PKR)" htmlFor="pick-amount" required>
            <Input id="pick-amount" placeholder="For example: 150000" inputMode="decimal" value={amount} className="text-right font-mono" onChange={(e) => setAmount(e.target.value.replace(/[^\d.,-]/g, ""))} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid}>
              Add line
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
