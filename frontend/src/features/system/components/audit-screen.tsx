"use client";
import * as React from "react";
import { ArrowRight, ChevronDown, Clock, Download, Link2, RotateCcw, ScrollText, Search, ShieldAlert, ShieldCheck } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/controls";
import { Input } from "@/components/ui/input";
import { Tip } from "@/components/ui/overlays";
import { Skeleton } from "@/components/ui/misc";
import { RequireAccess } from "@/components/shared/can";
import { DataTable } from "@/components/shared/data-table";
import { useExport } from "@/components/shared/dialogs";
import { EmpChip } from "@/components/shared/emp-chip";
import { Mono } from "@/components/shared/money";
import { EmployeeSelect } from "@/components/shared/pickers";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { useLookup } from "@/hooks/use-directory";
import { useViewer } from "@/lib/auth/viewer";
import { formatDate, formatDateTime, formatTime } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { AUDIT_EXPORT_MAX_ROWS, auditApi } from "../api";
import { useAuditIntegrity, useAuditLog } from "../hooks";
import { live12 } from "../live";
import { AUDIT_ACTION_LABEL, AUDIT_FAILURE_LABEL, AUDIT_MODULES } from "../logic";
import type { AuditAction, AuditFilters, AuditRecord } from "../types";

const ACTION_TONE: Partial<Record<AuditAction, BadgeTone>> = {
  approve: "success",
  post: "success",
  reject: "danger",
  reverse: "warning",
  export: "info",
  reveal: "warning",
  permission_change: "control",
  lock: "danger",
  unlock: "neutral",
  close: "finance",
  reopen: "danger",
  create: "primary",
  edit: "neutral",
  delete: "warning",
  denied: "danger",
};

const NO_FILTERS: AuditFilters = { empId: "", module: "", action: "", from: "", to: "", q: "" };

/** A record number that is an internal database id is shortened (the full text is in the hover title). */
const DATABASE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const shortRecord = (id: string) => (!id ? "—" : DATABASE_ID.test(id) ? `${id.slice(0, 8)}…` : id);

export function AuditScreen() {
  return (
    <RequireAccess permission="audit.view" mode="404">
      <AuditInner />
    </RequireAccess>
  );
}

const INTEGRITY_STYLE = {
  ok: { box: "border-success/30 bg-success/8", icon: "bg-success/15 text-success", Icon: ShieldCheck },
  broken: { box: "border-danger/40 bg-danger/10", icon: "bg-danger/15 text-danger", Icon: ShieldAlert },
  never_checked: { box: "border-border bg-muted/40", icon: "bg-muted text-muted-foreground", Icon: Clock },
} as const;

/** The check runs every night: one this old means a night was missed. */
const STALE_CHECK_HOURS = 36;

/** "Last check 3 hours ago. 2 new rows are waiting to be linked into the chain." (the parts the server gave) */
function freshnessText(checkAgeHours: number | null | undefined, waitingRows: number | undefined): string {
  const parts: string[] = [];
  if (typeof checkAgeHours === "number") {
    parts.push(`Last check ${checkAgeHours < 1 ? "less than an hour" : checkAgeHours === 1 ? "1 hour" : `${checkAgeHours.toLocaleString("en-GB")} hours`} ago.`);
  }
  if (waitingRows !== undefined) {
    parts.push(
      waitingRows === 0
        ? "No row is waiting to be linked into the chain."
        : `${waitingRows.toLocaleString("en-GB")} ${waitingRows === 1 ? "row is" : "rows are"} waiting to be linked into the chain (new rows are linked within a minute).`,
    );
  }
  return parts.join(" ");
}

function IntegrityCard() {
  const q = useAuditIntegrity();
  if (q.isPending) return <Skeleton className="h-[74px] rounded-xl" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const { ok, checkedAt, rows, brokenAt, reason, newestBrokenAt, brokenRows, checkAgeHours, waitingRows, headSeq, headHash } = q.data;
  const freshness = freshnessText(checkAgeHours, waitingRows);
  const status = q.data.status ?? (ok ? "ok" : "broken");
  const { box, icon, Icon } = INTEGRITY_STYLE[status];
  const when = checkedAt ? `${formatDate(checkedAt)} at ${formatTime(checkedAt)}` : "";
  return (
    <div className={cn("flex items-start gap-3 rounded-xl border p-4", box)} role="status">
      <span className={cn("grid size-10 shrink-0 place-content-center rounded-xl", icon)}>
        <Icon className="size-5" />
      </span>
      <div className="grid gap-0.5 text-[13px]">
        <p className="font-semibold">{status === "ok" ? "Hash chain verified" : status === "broken" ? `Chain broken at row ${brokenAt}` : "Never checked"}</p>
        <p className="text-muted-foreground">
          {status === "ok" && `Every row's fingerprint matched the row before it. Checked ${when} across ${rows.toLocaleString("en-GB")} rows.`}
          {status === "broken" &&
            `${reason ? AUDIT_FAILURE_LABEL[reason] : "A row was changed directly in the database."} Found on ${when}. The CEO / Founder / Owner, the Director and the CTO are alerted.`}
          {status === "never_checked" && "No integrity check has run yet. The server checks the whole chain every night."}
        </p>
        {status === "broken" && brokenRows !== undefined && brokenRows > 1 && (
          <p className="font-medium text-danger">
            In all, {brokenRows.toLocaleString("en-GB")} places in the log do not match; the newest is at row {newestBrokenAt}.
          </p>
        )}
        {typeof checkAgeHours === "number" && checkAgeHours >= STALE_CHECK_HOURS && (
          <p className="font-medium text-danger">The nightly check seems to have stopped. Ask the person who runs the server to look.</p>
        )}
        {freshness && <p className="text-[12px] text-muted-foreground">{freshness}</p>}
        {status === "ok" && headHash && (
          <p className="text-[12px] text-muted-foreground">
            Newest fingerprint checked: <span className="font-mono">{headHash.slice(0, 12)}</span> (row {headSeq}).
          </p>
        )}
        <p className="text-[12px] text-muted-foreground">Nobody can edit or delete this log. The app can only add rows.</p>
      </div>
    </div>
  );
}

function Changes({ r }: { r: AuditRecord }) {
  if (!r.changes?.length) return <span className="text-muted-foreground">—</span>;
  return (
    <ul className="grid gap-1">
      {r.changes.slice(0, 3).map((c, i) => (
        <li key={`${c.field}-${i}`} className="flex flex-wrap items-center gap-1.5 text-[12px]">
          <span className="font-medium">{c.field}</span>
          <span className="rounded bg-danger/10 px-1 font-mono text-[11.5px] line-through decoration-danger/50">{c.from}</span>
          <ArrowRight className="size-3 text-muted-foreground" />
          <span className="rounded bg-success/12 px-1 font-mono text-[11.5px]">{c.to}</span>
        </li>
      ))}
      {r.changes.length > 3 && <li className="text-[11.5px] text-muted-foreground">+{r.changes.length - 3} more</li>}
    </ul>
  );
}

/** The short fingerprint, with the full one, the row number and the previous fingerprint on hover. */
function Fingerprint({ r }: { r: AuditRecord }) {
  if (!r.hash) {
    return (
      <Tip content="A new row is linked into the chain within about a minute.">
        <span tabIndex={0} className="text-[11.5px] text-muted-foreground outline-none">
          Not chained yet
        </span>
      </Tip>
    );
  }
  return (
    <Tip
      content={
        <span className="grid max-w-xs gap-0.5 break-all font-mono text-[11px]">
          <span>Row {r.seq}</span>
          <span>This: {r.hash}</span>
          <span>Previous: {r.prevHash}</span>
          <span className="font-sans">
            Logged {formatDateTime(r.at)}
            {r.ip ? ` from ${r.ip}` : ""}
          </span>
        </span>
      }
    >
      <span tabIndex={0} className="inline-flex items-center gap-1 font-mono text-[11.5px] text-muted-foreground outline-none">
        <Link2 className="size-3" />
        {r.hash.slice(0, 12)}
      </span>
    </Tip>
  );
}

/** What the export dialog says before the server builds the file. */
function exportNote(total: number | undefined) {
  const limit = AUDIT_EXPORT_MAX_ROWS.toLocaleString("en-US");
  if (total !== undefined && total > AUDIT_EXPORT_MAX_ROWS) return `More than ${limit} rows match: narrow the dates first, or the server will refuse.`;
  return `Every filter above applies. CSV only, at most ${limit} rows. The server writes the watermark and logs the export.`;
}

function AuditInner() {
  const viewer = useViewer();
  const lookup = useLookup();
  const exportData = useExport();
  const [filters, setFilters] = React.useState<AuditFilters>(NO_FILTERS);
  const [q, setQ] = React.useState("");
  React.useEffect(() => {
    const t = setTimeout(() => setFilters((f) => (f.q === q ? f : { ...f, q })), 250);
    return () => clearTimeout(t);
  }, [q]);
  const log = useAuditLog(filters);
  // Newest first. A row added while pages are read can shift the pages by one, so a row seen twice is shown once.
  const rows = React.useMemo(() => {
    if (!log.data) return undefined;
    const seen = new Set<string>();
    const out: AuditRecord[] = [];
    for (const r of log.data.pages.flatMap((p) => p.items)) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      out.push(r);
    }
    return out;
  }, [log.data]);
  const total = log.data?.pages[log.data.pages.length - 1]?.total;
  const set = (k: keyof AuditFilters) => (v: string) => setFilters((f) => ({ ...f, [k]: v }));
  const active = Object.entries(filters).some(([, v]) => !!v);
  // Only the CEO / Founder / Owner and the Director hold audit.export; the server asks them to confirm again.
  const canExport = !!viewer?.can("audit.export");

  const runExport = () => {
    const live = live12("a");
    void exportData({
      title: "audit log",
      seal: "highly",
      stepUp: true,
      formats: ["csv"],
      rowCount: total,
      note: live ? exportNote(total) : undefined,
      fetchFile: live ? () => auditApi.exportFile(filters) : undefined,
    });
  };

  return (
    <>
      <PageHeader
        title="Audit log"
        description="The permanent record of every change, approval and export: who, what, old value, new value, when."
        seal="highly"
        actions={
          canExport && (
            <Button variant="outline" onClick={runExport} disabled={!log.data}>
              <Download /> Export
            </Button>
          )
        }
      />
      <div className="grid gap-5">
        <IntegrityCard />

        <div className="grid gap-2 rounded-xl border border-border bg-card p-3 shadow-strata sm:grid-cols-2 lg:grid-cols-[minmax(0,1.4fr)_repeat(3,minmax(0,1fr))_auto_auto_auto]">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} maxLength={100} onChange={(e) => setQ(e.target.value)} placeholder="Search record or description" className="pl-8" aria-label="Search the audit log" />
          </div>
          <EmployeeSelect value={filters.empId ?? ""} onChange={set("empId")} placeholder="Anyone" />
          <NativeSelect value={filters.module} onChange={(e) => set("module")(e.target.value)} aria-label="Module">
            <option value="">All modules</option>
            {AUDIT_MODULES.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </NativeSelect>
          <NativeSelect value={filters.action} onChange={(e) => set("action")(e.target.value)} aria-label="Action">
            <option value="">All actions</option>
            {(Object.keys(AUDIT_ACTION_LABEL) as AuditAction[]).map((a) => (
              <option key={a} value={a}>
                {AUDIT_ACTION_LABEL[a]}
              </option>
            ))}
          </NativeSelect>
          <Input type="date" value={filters.from} max={filters.to || undefined} onChange={(e) => set("from")(e.target.value)} aria-label="From date" className="lg:w-36" />
          <Input type="date" value={filters.to} min={filters.from || undefined} onChange={(e) => set("to")(e.target.value)} aria-label="To date" className="lg:w-36" />
          <Button
            variant="ghost"
            disabled={!active && !q}
            onClick={() => {
              setQ("");
              setFilters(NO_FILTERS);
            }}
          >
            <RotateCcw /> Clear
          </Button>
        </div>

        {log.isError && !log.data ? (
          <ErrorState error={log.error} onRetry={() => log.refetch()} />
        ) : (
          <div className="grid gap-3">
            <DataTable<AuditRecord>
              rows={rows}
              loading={log.isPending}
              rowKey={(r) => r.id}
              // Every loaded row is shown; the server pages ("Load more" below).
              pageSize={Math.max(rows?.length ?? 0, 1)}
              empty={<EmptyState icon={<ScrollText />} title="No matching records" description={active ? "Try fewer filters." : "Changes appear here as people use the system."} />}
              columns={[
                {
                  key: "at",
                  header: "When",
                  cell: (r) => (
                    <span className="grid leading-tight">
                      <span className="whitespace-nowrap">{formatDate(r.at)}</span>
                      <span className="font-mono text-[11.5px] text-muted-foreground">{formatTime(r.at)}</span>
                    </span>
                  ),
                  sortValue: (r) => r.at,
                  width: "112px",
                },
                {
                  key: "who",
                  header: "Who",
                  cell: (r) => (r.empId === "system" ? <Badge tone="outline">System</Badge> : <EmpChip empId={r.empId} size="sm" />),
                  sortValue: (r) => lookup.employee(r.empId)?.name ?? r.empId,
                },
                {
                  key: "what",
                  header: "What",
                  cell: (r) => (
                    <div className="grid max-w-md gap-1">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={ACTION_TONE[r.action] ?? "neutral"}>{AUDIT_ACTION_LABEL[r.action]}</Badge>
                        <span className="text-[11.5px] text-muted-foreground">{r.module}</span>
                        {r.rawAction && <span className="font-mono text-[11px] text-muted-foreground">{r.rawAction}</span>}
                      </span>
                      <span>{r.summary}</span>
                      {r.reason && <span className="text-[12px] text-muted-foreground">Reason: “{r.reason}”</span>}
                    </div>
                  ),
                },
                {
                  key: "record",
                  header: "Record",
                  cell: (r) => (
                    <span className="grid leading-tight" title={r.recordId || undefined}>
                      {r.recordType && <span className="text-[11px] text-muted-foreground">{r.recordType.replace(/_/g, " ")}</span>}
                      <Mono className="text-[12px]">{shortRecord(r.recordId)}</Mono>
                    </span>
                  ),
                  hideOnMobile: true,
                },
                { key: "changes", header: "Old → new", cell: (r) => <Changes r={r} />, hideOnMobile: true },
                { key: "hash", header: "Fingerprint", hideOnMobile: true, cell: (r) => <Fingerprint r={r} /> },
              ]}
            />
            {log.isError && log.data && <ErrorState error={log.error} onRetry={() => (log.hasNextPage ? log.fetchNextPage() : log.refetch())} />}
            {!!rows?.length && (
              <div className="flex flex-wrap items-center justify-between gap-3 text-[12.5px] text-muted-foreground">
                <span className="tabular">
                  Showing {rows.length.toLocaleString("en-GB")} of {(total ?? rows.length).toLocaleString("en-GB")} matching rows
                </span>
                {log.hasNextPage && (
                  <Button variant="outline" size="sm" loading={log.isFetchingNextPage} onClick={() => void log.fetchNextPage()}>
                    <ChevronDown /> Load more
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}
