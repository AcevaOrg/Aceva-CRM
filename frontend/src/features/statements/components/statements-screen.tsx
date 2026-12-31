"use client";
import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { BadgeCheck, CircleAlert, FileDown, FileText, History, Lock, Pencil, Printer, Table2, TriangleAlert } from "lucide-react";
import type { FinancialStatementType } from "@aceva/contracts";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { NativeSelect, SegmentedControl, Switch } from "@/components/ui/controls";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger, Tip } from "@/components/ui/overlays";
import { RequireAccess } from "@/components/shared/can";
import { useExport } from "@/components/shared/dialogs";
import { ErrorState, ListSkeleton } from "@/components/shared/states";
import { AccountPicker } from "@/features/ledger/components/account-picker";
import { ViewOnlyNote } from "@/features/ledger/components/ledger-bits";
import { useLookup } from "@/hooks/use-directory";
import { isLive } from "@/lib/api/http";
import { useViewer } from "@/lib/auth/viewer";
import { formatDate, formatDateTime } from "@/lib/dates";
import { datePresets, lastFinanceYear, todayInPakistan } from "@/lib/finance-year";
import { cn } from "@/lib/utils";
import { statementsApi } from "../api";
import { cleanSections } from "../copy-logic";
import { useDeleteStatementCopy, useFinanceYearStart, useMarkFinal, useSaveStatementCopy, useSnapshotVersions, useStatement, useStatementAccounts, useStatementCopy } from "../hooks";
import { REPORT_ORDER, STATEMENT_META, STATEMENT_ORDER, type Statement, type StatementParams, type StatementType } from "../types";
import { SelfCheck } from "./self-check";
import { CopiesButton, CopyEditor, DeleteCopyButton, type CopyDraft, type CopyValues } from "./statement-copy";
import { StatementPaper } from "./statement-paper";

/** The one-click periods. They follow the finance year (`financeYearStartMonth`; the demo keeps July) and Pakistan's calendar day. */
function presets(today: string, startMonth: number): { key: string; label: string; from: string; to: string }[] {
  const d = datePresets(today, startMonth);
  return [
    { key: "fytd", label: "Finance year to date", ...d.financeYearToDate },
    { key: "month", label: "This month", ...d.thisMonth },
    { key: "last-month", label: "Last month", ...d.lastMonth },
    { key: "quarter", label: "This quarter", ...d.thisQuarter },
    { key: "last-fy", label: "Last finance year", ...lastFinanceYear(today, startMonth) },
  ];
}

/** The number of lines or table rows in the file (not the headers): what the export dialog and the server's row count mean. */
const rowCountOf = (s: Statement) => (s.table ? s.table.rows.length : s.sections.reduce((n, sec) => n + sec.lines.length, 0));

/** 'YYYY-MM' when the range is exactly one whole calendar month (what a month-close snapshot covers), else null. */
function wholeMonthOf(from: string, to: string): string | null {
  if (!/^\d{4}-\d{2}-01$/.test(from) || from.slice(0, 7) !== to.slice(0, 7)) return null;
  const [y, m] = from.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Number(to.slice(8)) === last ? from.slice(0, 7) : null;
}

export function StatementsScreen() {
  return (
    <RequireAccess permission="statements.view" mode="404">
      <StatementsLoader />
    </RequireAccess>
  );
}

/** Waits for the finance year (live mode reads it from the settings) so the first request already uses the right default period. */
function StatementsLoader() {
  const fy = useFinanceYearStart();
  if (fy.isPending) return <ListSkeleton rows={10} />;
  return <Statements startMonth={fy.data ?? 7} />;
}

/** A copy being typed: a new one (no id) or a saved one, with the period and columns it was taken from. */
interface Editing {
  id?: string;
  version?: number;
  from: string;
  to: string;
  compare?: { from: string; to: string };
  initial: CopyDraft;
}

function Statements({ startMonth }: { startMonth: number }) {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const viewer = useViewer();
  const lookup = useLookup();
  const exportData = useExport();
  const markFinal = useMarkFinal();
  const accounts = useStatementAccounts();
  const live = isLive("m10");
  const P = React.useMemo(() => presets(todayInPakistan(), startMonth), [startMonth]);
  const [finalError, setFinalError] = React.useState<string | null>(null);
  const [editing, setEditing] = React.useState<Editing | null>(null);
  const [copyError, setCopyError] = React.useState<string | null>(null);
  const saveCopy = useSaveStatementCopy();
  const deleteCopy = useDeleteStatementCopy();

  // The general ledger opens on the first cash account of the picker (the demo chart's bank account, a real UUID in live mode).
  const defaultAccountId = React.useMemo(() => {
    const usable = (accounts.data ?? []).filter((a) => !a.isHeader && a.active);
    return (usable.find((a) => a.statementRole === "cash" || a.kind === "cash") ?? usable[0])?.id;
  }, [accounts.data]);

  const type = (params.get("type") as StatementType) || "balance-sheet";
  const isGL = type === "general-ledger";
  const p: StatementParams = {
    type,
    from: params.get("from") || P[0].from,
    to: params.get("to") || P[0].to,
    // PKR is the default; USD is only a display conversion the person switches on.
    currency: params.get("currency") === "USD" ? "USD" : "PKR",
    compare: params.get("compare") === "1",
    accountId: params.get("account") || (isGL ? defaultAccountId : undefined),
    version: Number(params.get("version")) || undefined,
    by: params.get("by") === "client" ? "client" : undefined,
  };
  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString());
    // A saved version belongs to one statement and one month: any other choice goes back to the current figures.
    if ("type" in patch || "from" in patch || "to" in patch) {
      next.delete("version");
      next.delete("copy");
    }
    setEditing(null);
    setCopyError(null);
    Object.entries(patch).forEach(([k, v]) => (v === null ? next.delete(k) : next.set(k, v)));
    setFinalError(null);
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  };
  const q = useStatement(p, !isGL || !!p.accountId);
  const meta = STATEMENT_META[p.type];
  const preset = P.find((x) => x.from === p.from && x.to === p.to)?.key ?? "custom";
  const asAt = p.type === "balance-sheet" || p.type === "trial-balance" || p.type === "ar-aging" || p.type === "ap-due";
  const s = q.data;
  const checksOk = !!s && s.checks.every((c) => c.pass);
  // Marking a statement final is a sign-off: the Director only (`finance.close_approve`); the Owner and Finance view.
  const canFinal = !!viewer?.can("finance.close_approve");
  // Print and Export belong to the Owner and the Director (`statements.export`); Finance can look but not print or export.
  const canExport = !!viewer?.can("statements.export");
  const month = meta.isStatement && live ? wholeMonthOf(p.from, p.to) : null;

  // An edited copy (`?copy=<id>`): the same paper, showing what a person typed instead of the books.
  const copyId = meta.isStatement ? params.get("copy") : null;
  const copyQ = useStatementCopy(copyId);
  const copy = copyId && copyQ.data?.type === p.type ? copyQ.data : undefined;
  const copyStatement: Statement | undefined = copy && {
    type: copy.type,
    title: meta.title,
    description: meta.description,
    from: copy.from,
    to: copy.to,
    currency: "PKR",
    rate: "1.000000",
    rateDate: null,
    compare: copy.compare,
    sections: copy.content.sections,
    checks: [],
    warnings: [],
    status: "draft",
    generatedAt: copy.updatedAt,
    edited: { title: copy.title, byEmpId: copy.updatedByEmpId, at: copy.updatedAt },
  };
  // The same people as on the server: the finance person and the Director change copies; others read them.
  const canEditCopies = !!viewer && (viewer.can("finance.entry_create") || viewer.can("finance.close_approve"));
  const periodText = (from: string, to: string) => (asAt ? `As at ${formatDate(`${to}T12:00:00`)}` : `${formatDate(`${from}T12:00:00`)} to ${formatDate(`${to}T12:00:00`)}`);

  const startCopy = () => {
    if (!s) return;
    setCopyError(null);
    setEditing({
      from: s.from,
      to: s.to,
      compare: s.compare,
      initial: { title: `${meta.title}, ${periodText(s.from, s.to)}`.slice(0, 160), sections: cleanSections(s.sections), autoTotals: true },
    });
  };
  const editCopy = () => {
    if (!copy) return;
    setCopyError(null);
    setEditing({ id: copy.id, version: copy.version, from: copy.from, to: copy.to, compare: copy.compare, initial: { title: copy.title, sections: copy.content.sections, autoTotals: copy.autoTotals } });
  };
  const storeCopy = async (values: CopyValues) => {
    if (!editing) return;
    setCopyError(null);
    try {
      const saved = await saveCopy.mutateAsync(
        editing.id
          ? { id: editing.id, change: { ...values, version: editing.version! } }
          : { create: { type: p.type as FinancialStatementType, from: editing.from, to: editing.to, ...(editing.compare ? { compare: editing.compare } : {}), ...values } },
      );
      set({ copy: saved.id });
      toast.success("Copy saved", { description: "Your books are unchanged." });
    } catch (err) {
      setCopyError(err instanceof Error ? err.message : "Couldn't save the copy.");
    }
  };
  const removeCopy = async () => {
    if (!copy) return;
    try {
      await deleteCopy.mutateAsync(copy.id);
      set({ copy: null });
      toast.success("Copy deleted");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't delete the copy.");
    }
  };

  // What is on the paper: the edited copy when one is open, otherwise the statement built from the books.
  const onPaper = copyId ? copyStatement : s;
  const serverFile = (format: string) => {
    const kind = format === "pdf" ? "pdf" : "csv";
    return copy ? statementsApi.exportCopy(copy, kind) : statementsApi.exportFile(p, kind);
  };

  const exportNow = () => {
    if (!onPaper) return;
    exportData({
      title: copy ? copy.title : onPaper.title,
      seal: "highly",
      formats: ["csv", "pdf"],
      stepUp: true,
      rowCount: rowCountOf(onPaper),
      note: live ? "PDF opens a printable page to save from Print. In PKR unless USD is on." : undefined,
      // Live: the server builds the file (confirm again, level check, watermark, audit). The demo only pretends, as before.
      fetchFile: live ? serverFile : undefined,
    });
  };

  // Print never prints what is on the screen: it takes the same server route as Export (confirm again, level check, watermark,
  // audit row, row count) and offers only the printable page. The browser's own Ctrl+P is hidden by the print:hidden styles.
  const printNow = () => {
    if (!onPaper) return;
    exportData({
      title: copy ? copy.title : onPaper.title,
      seal: "highly",
      formats: ["pdf"],
      stepUp: true,
      rowCount: rowCountOf(onPaper),
      note: live ? "Opens a printable page to save from Print. In PKR unless USD is on." : undefined,
      fetchFile: live ? serverFile : undefined,
    });
  };

  const navItem = (t: StatementType) => (
    <li key={t}>
      <button
        type="button"
        onClick={() => set({ type: t, account: t === "general-ledger" ? (p.accountId ?? defaultAccountId ?? null) : null, by: null })}
        disabled={!!editing}
        title={editing ? "Save or cancel your copy first" : undefined}
        aria-current={p.type === t ? "page" : undefined}
        className={cn(
          "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] transition hover:bg-muted",
          p.type === t && "bg-zone-finance/10 font-semibold text-foreground",
        )}
      >
        {STATEMENT_META[t].isStatement ? <FileText className="size-4 shrink-0 text-zone-finance" /> : <Table2 className="size-4 shrink-0 text-muted-foreground" />}
        <span className="truncate">{STATEMENT_META[t].short}</span>
      </button>
    </li>
  );

  return (
    <>
      <PageHeader
        title="Financial statements"
        seal="highly"
        actions={
          editing ? null : (
          <>
            {canExport && (
              <>
                <Button variant="outline" disabled={!onPaper} onClick={printNow}>
                  <Printer /> Print
                </Button>
                <Button variant="outline" disabled={!onPaper} onClick={exportNow}>
                  <FileDown /> Export
                </Button>
              </>
            )}
            {meta.isStatement && canEditCopies && !copyId && (
              <Tip content={p.currency === "USD" ? "Switch off USD first: copies are in PKR" : undefined}>
                <span>
                  <Button variant="outline" disabled={!s || q.isFetching || s.currency !== "PKR"} onClick={startCopy}>
                    <Pencil /> Edit a copy
                  </Button>
                </span>
              </Tip>
            )}
            {meta.isStatement && canFinal && !copyId && (
              <Tip content={!checksOk ? "A built-in check failed" : s?.status !== "draft" ? "Already final or saved as a closed-month snapshot" : undefined}>
                <span>
                  <Button
                    disabled={!s || !checksOk || s.status !== "draft"}
                    loading={markFinal.isPending}
                    onClick={async () => {
                      setFinalError(null);
                      try {
                        await markFinal.mutateAsync(p);
                        toast.success(`${meta.title} marked final`);
                      } catch (err) {
                        // The server's own words: months not closed, a failing check, already a snapshot, already final.
                        const message = err instanceof Error ? err.message : "Couldn't mark final.";
                        setFinalError(message);
                        toast.error(message);
                      }
                    }}
                  >
                    <BadgeCheck /> Mark final
                  </Button>
                </span>
              </Tip>
            )}
          </>
          )
        }
      />

      {meta.isStatement && !canFinal && (
        <ViewOnlyNote className="mb-4 print:hidden">
          {canExport ? "View and export only." : "View only."} The Director marks statements final.
        </ViewOnlyNote>
      )}
      {finalError && (
        <p role="alert" className="mb-4 flex items-start gap-2 rounded-lg border border-danger/35 bg-danger/8 px-3 py-2 text-[12.5px] print:hidden">
          <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" /> {finalError}
        </p>
      )}
      <div className="grid gap-6 lg:grid-cols-[220px_minmax(0,1fr)]">
        <nav aria-label="Statements and reports" className="print:hidden">
          <Card className="p-2 lg:sticky lg:top-20">
            <p className="px-2.5 pb-1 pt-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Statements</p>
            <ul className="grid gap-0.5">{STATEMENT_ORDER.map(navItem)}</ul>
            <p className="px-2.5 pb-1 pt-4 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Reports</p>
            <ul className="grid gap-0.5">{REPORT_ORDER.map(navItem)}</ul>
          </Card>
        </nav>

        <div className="grid min-w-0 content-start gap-4">
          <Card className={cn("flex flex-wrap items-end gap-3 p-4 print:hidden", (editing || copyId) && "hidden")}>
            <Field label="Period" className="w-52">
              <NativeSelect
                value={preset}
                onChange={(e) => {
                  const x = P.find((y) => y.key === e.target.value);
                  if (x) set({ from: x.from, to: x.to });
                }}
              >
                {P.map((x) => (
                  <option key={x.key} value={x.key}>
                    {x.label}
                  </option>
                ))}
                <option value="custom" disabled>
                  Custom range
                </option>
              </NativeSelect>
            </Field>
            {!asAt && (
              <Field label="From" htmlFor="st-from" className="w-40">
                <Input id="st-from" type="date" value={p.from} max={p.to} onChange={(e) => e.target.value && set({ from: e.target.value })} />
              </Field>
            )}
            <Field label={asAt ? "As at" : "To"} htmlFor="st-to" className="w-40">
              <Input id="st-to" type="date" value={p.to} min={asAt ? undefined : p.from} onChange={(e) => e.target.value && set({ to: e.target.value })} />
            </Field>
            {isGL && (
              <Field label="Account" className="w-72">
                <AccountPicker accounts={accounts.data ?? []} value={p.accountId ?? ""} onChange={(id) => set({ account: id })} />
              </Field>
            )}
            {live && p.type === "profit-by-project" && (
              <Field label="Group by">
                <SegmentedControl
                  value={p.by ?? "project"}
                  onChange={(v) => set({ by: v === "client" ? "client" : null })}
                  options={[{ value: "project", label: "Project" }, { value: "client", label: "Client" }]}
                  ariaLabel="Group profit by"
                />
              </Field>
            )}
            {/* Amounts are PKR. USD is only a display conversion at one saved rate: off by default, never stored. */}
            <div className="flex h-9 items-center gap-2">
              <Switch id="st-usd" checked={p.currency === "USD"} onCheckedChange={(v) => set({ currency: v ? "USD" : null })} />
              <Label htmlFor="st-usd">Also show in USD</Label>
            </div>
            {meta.isStatement && (
              <div className="flex h-9 items-center gap-2">
                <Switch id="st-compare" checked={p.compare} onCheckedChange={(v) => set({ compare: v ? "1" : null })} />
                <Label htmlFor="st-compare">Compare with previous period</Label>
              </div>
            )}
          </Card>

          {editing ? (
            <CopyEditor
              key={editing.id ?? "new"}
              type={p.type}
              heading={meta.title}
              period={periodText(editing.from, editing.to)}
              compare={!!editing.compare}
              initial={editing.initial}
              saving={saveCopy.isPending}
              error={copyError}
              onSave={storeCopy}
              onCancel={() => setEditing(null)}
            />
          ) : copyId ? (
            copyQ.isPending ? (
              <ListSkeleton rows={10} />
            ) : copyQ.isError ? (
              <div className="grid justify-items-start gap-3">
                <ErrorState error={copyQ.error} onRetry={() => copyQ.refetch()} />
                <Button variant="outline" onClick={() => set({ copy: null })}>
                  Back to the statement
                </Button>
              </div>
            ) : (
              copyStatement && (
                <>
                  <div className="grid gap-2 rounded-xl border border-info/30 bg-info/12 px-4 py-3 text-[12.5px] print:hidden">
                    <p className="flex flex-wrap items-center gap-2">
                      <Badge tone="info">
                        <Pencil /> Edited copy
                      </Badge>
                      Changed by hand. It is not your books, and they are unchanged.
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button variant="ghost" size="sm" onClick={() => set({ copy: null })}>
                        Back to the statement
                      </Button>
                      <CopiesButton type={p.type as FinancialStatementType} currentId={copyId} onOpen={(id) => set({ copy: id })} />
                      {canEditCopies && (
                        <>
                          <Button variant="outline" size="sm" disabled={copyQ.isFetching} onClick={editCopy}>
                            <Pencil /> Edit
                          </Button>
                          <DeleteCopyButton title={copy!.title} deleting={deleteCopy.isPending} onDelete={removeCopy} />
                        </>
                      )}
                    </div>
                  </div>
                  <StatementPaper statement={copyStatement} onAccount={(id) => set({ type: "general-ledger", account: id, by: null })} />
                </>
              )
            )
          ) : isGL && !p.accountId && !accounts.isPending ? (
            <Card className="p-6 text-center text-[13px] text-muted-foreground">Choose an account to see its ledger.</Card>
          ) : q.isPending ? (
            <ListSkeleton rows={10} />
          ) : q.isError ? (
            <ErrorState error={q.error} onRetry={() => q.refetch()} />
          ) : (
            s && (
              <>
                <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-muted-foreground print:hidden">
                  {meta.isStatement &&
                    (s.status === "snapshot" ? (
                      <Badge tone={s.superseded ? "warning" : "info"}>
                        <Lock /> Closed-month snapshot{s.snapshotVersion ? ` v${s.snapshotVersion}` : ""}
                        {s.snapshotAt ? ` · ${formatDate(s.snapshotAt)}` : ""}
                        {s.superseded ? " · superseded" : ""}
                      </Badge>
                    ) : s.status === "final" ? (
                      <Badge tone="success">
                        <BadgeCheck /> Final{s.finalBy ? ` · ${lookup.employee(s.finalBy)?.name ?? s.finalBy}` : ""}
                        {s.finalAt ? ` · ${formatDate(s.finalAt)}` : ""}
                      </Badge>
                    ) : (
                      <Badge tone="neutral" dot>
                        Draft
                      </Badge>
                    ))}
                  {s.integrity &&
                    (!s.integrity.verified ? (
                      <Badge tone="danger">The saved copy does not match its fingerprint</Badge>
                    ) : s.integrity.liveMatches === false ? (
                      <Badge tone="warning">The books changed after this was saved</Badge>
                    ) : (
                      <Badge tone="outline">Verified</Badge>
                    ))}
                  <span className={cn(q.isFetching && "animate-pulse")}>Generated {formatDateTime(s.generatedAt)}</span>
                  {s.compare && <span>· Compared with {formatDate(`${s.compare.from}T12:00:00`)} – {formatDate(`${s.compare.to}T12:00:00`)}</span>}
                  {s.currency === "USD" && (
                    <span>
                      · Converted at {s.rate} PKR per USD{s.rateDate ? ` (rate of ${formatDate(`${s.rateDate}T12:00:00`)})` : ""}
                    </span>
                  )}
                  {month && <SnapshotHistory month={month} current={s.snapshotVersion} onOpen={(version) => set({ version: version === null ? null : String(version) })} />}
                  {meta.isStatement && <CopiesButton type={p.type as FinancialStatementType} currentId={null} onOpen={(id) => set({ copy: id })} />}
                </div>
                {s.notice && (
                  <p role="status" className="rounded-lg border border-info/30 bg-info/12 px-3 py-2 text-[12.5px] print:hidden">
                    {s.notice}
                  </p>
                )}
                {s.warnings.length > 0 && (
                  <section aria-label="Warnings" className="grid gap-1.5 rounded-xl border border-warning/40 bg-warning/12 px-4 py-3 print:hidden">
                    <p className="flex items-center gap-2 text-[13px] font-semibold">
                      <TriangleAlert className="size-4 text-warning" /> Check this before you rely on these figures
                    </p>
                    <ul className="grid gap-1 text-[12.5px]">
                      {s.warnings.map((w, i) => (
                        <li key={`${w.code}-${w.accountId ?? i}`}>
                          {w.message}{" "}
                          {w.code === "usd_not_revalued" && (
                            <Link href="/finance/close" className="font-medium text-primary hover:underline">
                              Open the month close
                            </Link>
                          )}
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                <SelfCheck checks={s.checks} currency={s.currency} />
                <StatementPaper statement={s} onAccount={(id) => set({ type: "general-ledger", account: id, by: null })} />
              </>
            )
          )}
        </div>
      </div>
    </>
  );
}

/** The saved versions of a closed month (live mode): which one is current, which a reopen replaced, and whether each still verifies. */
function SnapshotHistory({ month, current, onOpen }: { month: string; current?: number; onOpen: (version: number | null) => void }) {
  const [open, setOpen] = React.useState(false);
  const versions = useSnapshotVersions(month, open);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="h-7 px-2">
          <History /> Saved versions
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80">
        <p className="mb-2 text-[12.5px] font-semibold">Saved versions of {month}</p>
        {versions.isPending ? (
          <p className="text-[12.5px] text-muted-foreground">Loading…</p>
        ) : versions.isError ? (
          <p role="alert" className="text-[12.5px] text-danger">
            {versions.error instanceof Error ? versions.error.message : "Couldn't load the versions."}
          </p>
        ) : versions.data.versions.length === 0 ? (
          <p className="text-[12.5px] text-muted-foreground">No saved version yet. One is saved when the month is closed.</p>
        ) : (
          <ul className="grid gap-1.5">
            {versions.data.versions.map((v) => (
              <li key={v.version} className="flex items-center justify-between gap-2 text-[12.5px]">
                <span className="grid">
                  <span className="font-medium">
                    Version {v.version}
                    {v.current ? " · current" : v.supersededAt ? " · superseded" : ""}
                  </span>
                  <span className="text-muted-foreground">
                    {formatDate(v.createdAt)}
                    {v.byEmpId ? ` · ${v.byEmpId}` : ""}
                    {v.source === "backfill" ? " · repaired later" : ""}
                    {v.verified ? "" : " · does not verify"}
                  </span>
                </span>
                <Button variant={current === v.version || (v.current && current === undefined) ? "secondary" : "outline"} size="sm" onClick={() => { onOpen(v.current ? null : v.version); setOpen(false); }}>
                  Open
                </Button>
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
