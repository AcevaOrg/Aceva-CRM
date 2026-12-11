"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AgGridReact } from "ag-grid-react";
import type { CellEditRequestEvent, ColDef, ColumnState, EditableCallbackParams, GridApi, GridReadyEvent, ICellRendererParams } from "ag-grid-community";
import { toast } from "sonner";
import { Bookmark, CalendarRange, FileDown, Lock, Pencil, PencilLine, Save, Search, Settings2, Trash2, Upload } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox, NativeSelect, Switch } from "@/components/ui/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input, Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tip } from "@/components/ui/overlays";
import { Can, RequireAccess } from "@/components/shared/can";
import { useExport } from "@/components/shared/dialogs";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/shared/states";
import { useCorrection } from "@/features/ledger/hooks";
import { GROUP_LABEL, GROUP_ORDER, STATUS_LABEL } from "@/features/ledger/logic";
import type { AccountGroup } from "@/features/ledger/types";
import { isLive } from "@/lib/api/http";
import { ApiError } from "@/lib/api/mock";
import { useCan } from "@/lib/auth/viewer";
import { formatDate } from "@/lib/dates";
import { todayInPakistan } from "@/lib/finance-year";
import { cn } from "@/lib/utils";
import { analysisApi } from "../api";
import { useDeleteView, useFinanceYearStartMonth, useSavedViews, useSaveView, useSheetRows, useUpdateDraftLine, useUpdateView } from "../hooks";
import { DEFAULT_FILTERS, DEFAULT_VIEW_ID, formatMoneyText, groupMoney, normaliseAmountInput, queryOf, RANGE_PRESETS, resolveRange, sumColumn } from "../logic";
import { aggregate, type AggFn } from "../money-math";
import { SHEET_COLUMN_IDS, type EditField, type LedgerRow, type RangePreset, type RowStatus, type SavedView, type SavedViewDefinition, type SheetColumnId, type SheetFilters, type SheetStatusFilter } from "../types";
import { strataGridTheme } from "./grid-theme";
import { ImportDialog } from "./import-dialog";

const STATUS_CLASS: Record<RowStatus, string> = {
  draft: "bg-muted text-foreground",
  pending_approval: "bg-warning/18 text-foreground",
  posted: "bg-success/14 text-foreground",
  reversed: "bg-muted text-muted-foreground line-through",
  rejected: "bg-danger/12 text-danger",
};

const DEFAULT_COL_DEF: ColDef<LedgerRow> = { sortable: true, filter: true, resizable: true, minWidth: 80 };
const getRowId = (p: { data: LedgerRow }) => p.data.id;
const EMPTY_ROWS: LedgerRow[] = [];

const isColumnId = (id: string): id is SheetColumnId => (SHEET_COLUMN_IDS as readonly string[]).includes(id);

/** An amount cell: grouped by thousands from the exact text, empty for the "0.00" other side of a line. */
const cell = (text: string | undefined) => (!text || text === "0.00" ? "" : groupMoney(text));

type AggColumn = "baseDebit" | "baseCredit" | "debit" | "credit" | "lines";
const AGG_OPTIONS: { value: AggColumn; label: string }[] = [
  { value: "baseDebit", label: "Debit (PKR)" },
  { value: "baseCredit", label: "Credit (PKR)" },
  { value: "debit", label: "Debit (entry currency)" },
  { value: "credit", label: "Credit (entry currency)" },
  { value: "lines", label: "Lines" },
];

interface PendingEdit {
  row: LedgerRow;
  field: EditField;
  /** The new text: a description, or an amount with two decimals in the currency of the entry. */
  value: string;
}

export function SheetScreen() {
  return (
    <RequireAccess permission="sheet.view" mode="404">
      <LedgerSheet />
    </RequireAccess>
  );
}

function LedgerSheet() {
  const router = useRouter();
  const live = isLive("m11");
  const exportData = useExport();
  const fy = useFinanceYearStartMonth();
  const startMonth = fy.data ?? 7;
  const today = React.useMemo(() => todayInPakistan(), []);
  const [filters, setFilters] = React.useState<SheetFilters>(DEFAULT_FILTERS);
  // Live mode holds the request back until the finance year is known (the period presets depend on it).
  const query = React.useMemo(() => (fy.data === undefined && live && !fy.isError ? null : queryOf(filters, today, startMonth)), [filters, today, startMonth, fy.data, fy.isError, live]);
  const rowsQ = useSheetRows(query);
  const viewsQ = useSavedViews();
  const saveView = useSaveView();
  const updateView = useUpdateView();
  const deleteView = useDeleteView();
  const updateDraft = useUpdateDraftLine();
  const correction = useCorrection();
  // Only the finance person edits (drafts, or correcting drafts for posted rows). The Owner and the Director view.
  const canEdit = useCan("finance.entry_create");
  const apiRef = React.useRef<GridApi<LedgerRow> | null>(null);
  const [quick, setQuick] = React.useState("");
  const [viewId, setViewId] = React.useState(DEFAULT_VIEW_ID);
  const [shown, setShown] = React.useState<LedgerRow[]>([]);
  const [gridFiltered, setGridFiltered] = React.useState(false);
  const [aggCol, setAggCol] = React.useState<AggColumn>("baseDebit");
  const [aggFn, setAggFn] = React.useState<AggFn>("sum");
  const [edit, setEdit] = React.useState<PendingEdit | null>(null);
  const [importing, setImporting] = React.useState(false);
  const [naming, setNaming] = React.useState(false);
  const [changing, setChanging] = React.useState(false);

  const data = rowsQ.data;
  const rows = data?.rows ?? EMPTY_ROWS;
  const period = resolveRange(filters.range, today, startMonth);
  const customRange = !("preset" in filters.range);

  const columns = React.useMemo<ColDef<LedgerRow>[]>(() => {
    const editableCell = (p: EditableCallbackParams<LedgerRow>) => canEdit && !!p.data && p.data.editMode !== "locked";
    const editableAmount = (side: "debit" | "credit") => (p: EditableCallbackParams<LedgerRow>) => editableCell(p) && p.data!.amounts[side] !== "0.00";
    return [
      {
        colId: "lock",
        headerName: "",
        width: 46,
        pinned: "left",
        sortable: false,
        filter: false,
        resizable: false,
        suppressMovable: true,
        cellRenderer: (p: ICellRendererParams<LedgerRow>) =>
          p.data?.editMode === "locked" ? (
            <span title={p.data.lockedReason ?? "Read-only"} className="grid h-full place-content-center text-muted-foreground">
              <Lock className="size-3.5" />
            </span>
          ) : p.data?.editMode === "correction" ? (
            <span title="Posted: editing creates a correcting draft" className="grid h-full place-content-center text-[oklch(0.6_0.14_70)]">
              <PencilLine className="size-3.5" />
            </span>
          ) : p.data?.editMode === "draft" ? (
            <span title="Draft: can be edited" className="grid h-full place-content-center text-primary">
              <Pencil className="size-3.5" />
            </span>
          ) : null,
      },
      { colId: "date", field: "date", headerName: "Date", width: 118, pinned: "left", valueFormatter: (p) => (p.value ? formatDate(p.value) : ""), filterValueGetter: (p) => (p.data ? formatDate(p.data.date) : "") },
      {
        colId: "entryNumber",
        field: "entryNumber",
        headerName: "Entry",
        width: 132,
        pinned: "left",
        cellClass: "font-mono text-[12.5px] text-primary cursor-pointer",
        onCellClicked: (p) => {
          if (p.data) router.push(`/finance/ledger/${p.data.entryId}`);
        },
      },
      { colId: "account", field: "account", headerName: "Account", width: 250 },
      { colId: "description", field: "description", headerName: "Description", width: 260, editable: editableCell },
      { colId: "client", field: "client", headerName: "Client or vendor", width: 170 },
      { colId: "project", field: "project", headerName: "Project", width: 190 },
      { colId: "employee", field: "employee", headerName: "Employee", width: 140 },
      {
        colId: "debit",
        field: "debit",
        headerName: "Debit",
        headerTooltip: "In the currency of the entry (see the Currency column)",
        width: 130,
        type: "rightAligned",
        filter: "agNumberColumnFilter",
        valueFormatter: (p) => cell(p.data?.amounts.debit),
        cellClass: "font-mono",
        editable: editableAmount("debit"),
      },
      {
        colId: "credit",
        field: "credit",
        headerName: "Credit",
        headerTooltip: "In the currency of the entry (see the Currency column)",
        width: 130,
        type: "rightAligned",
        filter: "agNumberColumnFilter",
        valueFormatter: (p) => cell(p.data?.amounts.credit),
        cellClass: "font-mono",
        editable: editableAmount("credit"),
      },
      { colId: "baseDebit", field: "baseDebit", headerName: "Debit (PKR)", width: 150, type: "rightAligned", filter: "agNumberColumnFilter", valueFormatter: (p) => cell(p.data?.amounts.baseDebit), cellClass: "font-mono" },
      { colId: "baseCredit", field: "baseCredit", headerName: "Credit (PKR)", width: 150, type: "rightAligned", filter: "agNumberColumnFilter", valueFormatter: (p) => cell(p.data?.amounts.baseCredit), cellClass: "font-mono" },
      { colId: "currency", field: "currency", headerName: "Currency", width: 104 },
      {
        colId: "status",
        field: "status",
        headerName: "Status",
        width: 150,
        filterValueGetter: (p) => (p.data ? (STATUS_LABEL[p.data.status] ?? p.data.status) : ""),
        cellRenderer: (p: ICellRendererParams<LedgerRow>) =>
          p.data ? (
            <span
              title={p.data.reversedByNumber ? `Reversed by ${p.data.reversedByNumber}` : p.data.correctsNumber ? `Corrects ${p.data.correctsNumber}` : undefined}
              className={cn("rounded-full px-2 py-0.5 text-[11.5px] font-medium", STATUS_CLASS[p.data.status])}
            >
              {STATUS_LABEL[p.data.status] ?? p.data.status}
            </span>
          ) : null,
      },
    ];
  }, [router, canEdit]);

  const recompute = React.useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    const out: LedgerRow[] = [];
    api.forEachNodeAfterFilterAndSort((n) => {
      if (n.data) out.push(n.data);
    });
    // Only update when the visible rows actually changed (avoids a render loop with the grid).
    setShown((prev) => (prev.length === out.length && prev.every((r, i) => r === out[i]) ? prev : out));
    setGridFiltered(api.isAnyFilterPresent());
  }, []);

  /** What a view stores: the toolbar, the grid's own filters, sort, column widths, pinning and order, and the totals formula. */
  const definitionNow = (): SavedViewDefinition => {
    const api = apiRef.current;
    const state = api?.getColumnState() ?? [];
    const columnsState: SavedViewDefinition["columns"] = {};
    const order: SheetColumnId[] = [];
    for (const c of state) {
      if (!isColumnId(c.colId)) continue;
      order.push(c.colId);
      columnsState[c.colId] = { width: c.width ?? undefined, pinned: c.pinned === "left" || c.pinned === "right" ? c.pinned : undefined, hidden: c.hide ? true : undefined };
    }
    const model = api?.getFilterModel() ?? {};
    return {
      filters,
      filterModel: Object.keys(model).length ? (model as Record<string, unknown>) : null,
      sort: state
        .filter((c) => c.sort && isColumnId(c.colId))
        .sort((a, b) => (a.sortIndex ?? 0) - (b.sortIndex ?? 0))
        .slice(0, 3)
        .map((c) => ({ colId: c.colId, sort: c.sort as "asc" | "desc" })),
      columns: columnsState,
      columnOrder: order,
      totals: aggCol === "lines" ? {} : { [aggCol]: aggFn },
    };
  };

  const applyView = (v: SavedView) => {
    setViewId(v.id);
    setFilters(v.filters);
    const [col, fn] = Object.entries(v.totals ?? {}).find(([id]) => isColumnId(id) && id !== "lock") ?? [];
    setAggCol(col === "baseDebit" || col === "baseCredit" || col === "debit" || col === "credit" ? col : "baseDebit");
    setAggFn(fn ?? "sum");
    const api = apiRef.current;
    if (!api) return;
    api.setFilterModel((v.filterModel as Parameters<GridApi["setFilterModel"]>[0]) ?? null);
    api.resetColumnState();
    const byId = new Map<string, ColumnState>();
    (v.sort ?? []).forEach((s, i) => byId.set(s.colId, { colId: s.colId, sort: s.sort, sortIndex: i }));
    // A view that stores column settings states every column (width, pinning, hidden): what it leaves out is unpinned and shown.
    for (const [id, c] of Object.entries(v.columns ?? {})) {
      byId.set(id, { ...(byId.get(id) ?? { colId: id }), width: c.width, pinned: c.pinned ?? null, hide: c.hidden ?? false });
    }
    api.applyColumnState({ state: [...byId.values()], applyOrder: false, defaultState: { sort: null } });
    if (v.columnOrder?.length) api.applyColumnState({ state: v.columnOrder.map((colId) => ({ colId })), applyOrder: true });
  };

  const onEdit = (e: CellEditRequestEvent<LedgerRow>) => {
    const row = e.data;
    const field = e.colDef.field as EditField | undefined;
    if (!row || !field || row.editMode === "locked") return;
    let value: string;
    if (field === "description") {
      value = String(e.newValue ?? "").trim();
      if (value === row.description) return;
      if (value.length > 300) {
        toast.error("Keep the description under 300 characters.");
        return;
      }
    } else {
      const amount = normaliseAmountInput(e.newValue);
      if (!amount) {
        toast.error("Enter an amount such as 1,250.00: more than zero, with at most two decimals.");
        return;
      }
      if (amount === row.amounts[field]) return;
      value = amount;
    }
    if (row.editMode === "correction") {
      setEdit({ row, field, value });
      return;
    }
    // A draft changes in place. The server re-creates its lines on every edit, so one edit must finish before the next one starts.
    if (updateDraft.isPending) {
      toast("Wait for the last edit to finish.");
      return;
    }
    updateDraft.mutate(
      { entryId: row.entryId, lineId: row.lineId, field, value },
      {
        onSuccess: () => toast.success(`${row.entryNumber} updated`, { description: field === "description" ? undefined : "The draft must balance again before it can be submitted." }),
        onError: (err) => toast.error(err instanceof Error ? err.message : "Couldn't save the change."),
      },
    );
  };

  const setFilter = (patch: Partial<SheetFilters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setViewId("custom");
  };

  const exportNow = async () => {
    const f = await exportData({
      title: "Ledger spreadsheet",
      seal: "confidential",
      // CSV only: the server builds it. There is no Excel file (no library); a CSV opens in Excel.
      formats: ["csv"],
      stepUp: true,
      rowCount: data?.total ?? shown.length,
      note: live
        ? "Exports the toolbar filters; filters typed inside the grid are not applied. Amounts are in PKR."
        : "Demo: saves the rows you see now. The real export is built by the server from the toolbar filters.",
      // Live: the server builds the file (confirm again, level check, watermark, audit, row count). The demo only pretends, as before.
      fetchFile: live && query ? () => analysisApi.exportFile(query) : undefined,
    });
    if (f === "csv" && !live) apiRef.current?.exportDataAsCsv({ fileName: `aceva-ledger-${today}.csv`, columnKeys: columns.filter((c) => c.field).map((c) => c.field as string) });
  };

  const views = viewsQ.data ?? [];
  const current = views.find((v) => v.id === viewId);

  // The footer. The server's totals of the whole window while the grid has no filter of its own; the browser's exact sums otherwise.
  const totalDebit = gridFiltered || !data ? sumColumn(shown, "baseDebit") : data.totals.debit;
  const totalCredit = gridFiltered || !data ? sumColumn(shown, "baseCredit") : data.totals.credit;
  const shownCurrencies = [...new Set(shown.map((r) => r.currency))];
  const aggUnit = aggCol === "debit" || aggCol === "credit" ? (shownCurrencies.length === 1 ? shownCurrencies[0] : null) : "PKR";
  const aggResult = aggCol === "lines" ? String(shown.length) : aggregate(shown.map((r) => r.amounts[aggCol]), aggFn);
  const aggText =
    aggResult === null ? "—" : aggCol === "lines" || aggFn === "count" ? Number(aggResult).toLocaleString("en-PK") : aggUnit ? formatMoneyText(aggResult, aggUnit) : "PKR and USD lines are mixed: use the PKR columns";

  const tooMany = rowsQ.error instanceof ApiError && rowsQ.error.code === "too_many_rows" ? rowsQ.error : null;
  const tooManyTotal = typeof (tooMany?.body as { total?: unknown } | undefined)?.total === "number" ? (tooMany!.body as { total: number }).total : null;

  return (
    <>
      <PageHeader
        title="Spreadsheet"
        description="The ledger as rows and columns. Amounts are in PKR. Posted rows are read-only; editing one creates a correcting draft that goes through normal approval."
        seal="highly"
        actions={
          <>
            <Can permission="sheet.import">
              <Button variant="outline" onClick={() => setImporting(true)}>
                <Upload /> Import
              </Button>
            </Can>
            <Can permission="finance.export">
              <Button variant="outline" onClick={exportNow} disabled={!rowsQ.data}>
                <FileDown /> Export
              </Button>
            </Can>
          </>
        }
      />

      <Card className="mb-3 flex flex-wrap items-end gap-3 p-3">
        <Field label="Saved view" className="w-64">
          <NativeSelect
            value={viewId}
            onChange={(e) => {
              const v = views.find((x) => x.id === e.target.value);
              if (v) applyView(v);
            }}
          >
            {views.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
                {v.builtIn ? "" : v.mine ? (v.shared ? " (mine, shared)" : " (mine)") : ` (shared by ${v.createdBy})`}
              </option>
            ))}
            {!views.some((v) => v.id === viewId) && <option value={viewId}>Unsaved view</option>}
          </NativeSelect>
        </Field>
        <Field label="Status" className="w-44">
          <NativeSelect value={filters.status} onChange={(e) => setFilter({ status: e.target.value as SheetStatusFilter })}>
            <option value="in_books">In the books</option>
            <option value="all">All statuses</option>
            <option value="posted">Posted</option>
            <option value="pending_approval">Pending approval</option>
            <option value="draft">Draft</option>
            <option value="rejected">Rejected</option>
            <option value="reversed">Reversed</option>
          </NativeSelect>
        </Field>
        <Field label="Period" className="w-48">
          <NativeSelect
            value={"preset" in filters.range ? filters.range.preset : "custom"}
            onChange={(e) => setFilter({ range: e.target.value === "custom" ? { from: period.from, to: period.to } : { preset: e.target.value as RangePreset } })}
          >
            {RANGE_PRESETS.map((r) => (
              <option key={r.key} value={r.key}>
                {r.label}
              </option>
            ))}
            <option value="custom">Custom dates</option>
          </NativeSelect>
        </Field>
        {customRange && (
          <>
            <Field label="From" htmlFor="sheet-from" className="w-40">
              <Input
                id="sheet-from"
                type="date"
                value={period.from}
                max={period.to}
                onChange={(e) => e.target.value && setFilter({ range: { from: e.target.value, to: period.to < e.target.value ? e.target.value : period.to } })}
              />
            </Field>
            <Field label="To" htmlFor="sheet-to" className="w-40">
              <Input
                id="sheet-to"
                type="date"
                value={period.to}
                min={period.from}
                onChange={(e) => e.target.value && setFilter({ range: { from: period.from > e.target.value ? e.target.value : period.from, to: e.target.value } })}
              />
            </Field>
          </>
        )}
        <Field label="Account group" className="w-40">
          <NativeSelect value={filters.group} onChange={(e) => setFilter({ group: e.target.value as AccountGroup | "all" })}>
            <option value="all">All groups</option>
            {GROUP_ORDER.map((g) => (
              <option key={g} value={g}>
                {GROUP_LABEL[g]}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Currency of the entry" className="w-40">
          <NativeSelect value={filters.currency} onChange={(e) => setFilter({ currency: e.target.value as SheetFilters["currency"] })}>
            <option value="all">All</option>
            <option value="PKR">PKR</option>
            <option value="USD">USD</option>
          </NativeSelect>
        </Field>
        <div className="relative min-w-52 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={quick} onChange={(e) => setQuick(e.target.value)} placeholder="Search every column" className="pl-8" aria-label="Search every column" />
        </div>
        <div className="flex gap-1">
          <Tip content="Save the toolbar, column filters, sort and column layout as a view">
            <Button variant="outline" size="icon" onClick={() => setNaming(true)} aria-label="Save view">
              <Save />
            </Button>
          </Tip>
          {current && current.mine && !current.builtIn && (
            <>
              <Tip content="Rename or share this view">
                <Button variant="ghost" size="icon" aria-label="Rename or share view" onClick={() => setChanging(true)}>
                  <Settings2 />
                </Button>
              </Tip>
              <Tip content="Delete this view">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Delete view"
                  onClick={async () => {
                    try {
                      await deleteView.mutateAsync(current.id);
                      const first = views.find((v) => v.id === DEFAULT_VIEW_ID) ?? views[0];
                      if (first) applyView(first);
                      toast("View deleted");
                    } catch (err) {
                      toast.error(err instanceof Error ? err.message : "Couldn't delete the view.");
                    }
                  }}
                >
                  <Trash2 />
                </Button>
              </Tip>
            </>
          )}
        </div>
      </Card>

      {tooMany ? (
        <EmptyState
          icon={<CalendarRange />}
          title="Narrow the dates"
          description={
            tooManyTotal !== null
              ? `${period.from} to ${period.to} has ${tooManyTotal.toLocaleString("en-PK")} lines. The spreadsheet shows at most 20,000: choose a shorter period or filter by status or account group.`
              : tooMany.message
          }
        />
      ) : rowsQ.isPending ? (
        <ListSkeleton rows={12} />
      ) : rowsQ.isError ? (
        <ErrorState error={rowsQ.error} onRetry={() => rowsQ.refetch()} />
      ) : (
        <div className={cn("overflow-hidden rounded-xl border border-border shadow-strata", rowsQ.isPlaceholderData && "opacity-60")}>
          <div style={{ height: "calc(100dvh - 400px)", minHeight: 380 }}>
            <AgGridReact<LedgerRow>
              theme={strataGridTheme}
              rowData={rows}
              columnDefs={columns}
              defaultColDef={DEFAULT_COL_DEF}
              getRowId={getRowId}
              quickFilterText={quick}
              readOnlyEdit
              stopEditingWhenCellsLoseFocus
              onCellEditRequest={onEdit}
              onGridReady={(e: GridReadyEvent<LedgerRow>) => {
                apiRef.current = e.api;
                recompute();
              }}
              onModelUpdated={recompute}
              overlayNoRowsTemplate="No lines match these filters."
            />
          </div>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-border bg-muted/60 px-4 py-2.5 text-[12.5px]">
            <span className="text-muted-foreground">
              <span className="font-semibold text-foreground tabular">{shown.length.toLocaleString("en-PK")}</span> lines
              {gridFiltered && data ? ` of ${data.total.toLocaleString("en-PK")}` : ""}
            </span>
            <span className="text-muted-foreground">
              Debit Σ <span className="font-mono font-semibold text-foreground tabular">{formatMoneyText(totalDebit)}</span>
            </span>
            <span className="text-muted-foreground">
              Credit Σ <span className="font-mono font-semibold text-foreground tabular">{formatMoneyText(totalCredit)}</span>
            </span>
            {data?.includesUnposted && <span className="text-muted-foreground">Includes lines that are not posted yet.</span>}
            <span className="ml-auto flex flex-wrap items-center gap-2">
              <NativeSelect value={aggFn} onChange={(e) => setAggFn(e.target.value as AggFn)} aria-label="Formula" className="w-32" disabled={aggCol === "lines"}>
                <option value="sum">Sum</option>
                <option value="avg">Average</option>
                <option value="count">Count</option>
                <option value="min">Minimum</option>
                <option value="max">Maximum</option>
              </NativeSelect>
              <span className="text-muted-foreground">of</span>
              <NativeSelect value={aggCol} onChange={(e) => setAggCol(e.target.value as AggColumn)} aria-label="Column" className="w-52">
                {AGG_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </NativeSelect>
              <span className="font-mono font-semibold tabular">= {aggText}</span>
            </span>
          </div>
        </div>
      )}
      <p className="mt-2 flex items-center gap-1.5 text-[12px] text-muted-foreground">
        <Bookmark className="size-3.5" />{" "}
        {canEdit
          ? "Double-click a cell to edit. A draft changes in place; a posted row makes correcting drafts. Every edit, import and export is logged."
          : "View only. The finance person edits and imports entries; the Director approves them."}
      </p>

      {edit && (
        <CorrectionDialog
          edit={edit}
          busy={correction.isPending}
          onClose={() => setEdit(null)}
          onConfirm={async (reason, submit) => {
            try {
              const r = await correction.mutateAsync({ entryId: edit.row.entryId, lineId: edit.row.lineId, field: edit.field, value: edit.value, reason, submit });
              toast.success("Correcting drafts created", {
                description: (
                  <span>
                    <Link className="underline" href={`/finance/ledger/${r.reversal.id}`}>
                      {r.reversal.number}
                    </Link>{" "}
                    reverses the original and{" "}
                    <Link className="underline" href={`/finance/ledger/${r.corrected.id}`}>
                      {r.corrected.number}
                    </Link>{" "}
                    holds the corrected line. {submit ? "Both are waiting for the Director." : "Submit both for approval."}
                  </span>
                ),
              });
              setEdit(null);
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Couldn't create the correction.");
            }
          }}
        />
      )}
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
      {naming && (
        <ViewDialog
          mode="new"
          busy={saveView.isPending}
          onClose={() => setNaming(false)}
          onSubmit={async ({ name, shared }) => {
            try {
              const v = await saveView.mutateAsync({ name, shared, ...definitionNow() });
              setViewId(v.id);
              setNaming(false);
              toast.success(`View “${v.name}” saved`);
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Couldn't save the view.");
            }
          }}
        />
      )}
      {changing && current && (
        <ViewDialog
          mode="edit"
          initial={{ name: current.name, shared: current.shared }}
          busy={updateView.isPending}
          onClose={() => setChanging(false)}
          onSubmit={async ({ name, shared, replace }) => {
            try {
              await updateView.mutateAsync({ id: current.id, patch: { name, shared, ...(replace ? { definition: definitionNow() } : {}) } });
              setChanging(false);
              toast.success(`View “${name}” updated`);
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Couldn't update the view.");
            }
          }}
        />
      )}
    </>
  );
}

function CorrectionDialog({ edit, busy, onClose, onConfirm }: { edit: PendingEdit; busy: boolean; onClose: () => void; onConfirm: (reason: string | undefined, submit: boolean) => void }) {
  const [reason, setReason] = React.useState("");
  const [submit, setSubmit] = React.useState(false);
  const { row, field, value } = edit;
  const typed = reason.trim();
  const reasonOk = typed === "" || (typed.length >= 5 && typed.length <= 500);
  const from = field === "description" ? row.description || "(empty)" : formatMoneyText(row.amounts[field], row.currency);
  const to = field === "description" ? value || "(empty)" : formatMoneyText(value, row.currency);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <span className="mb-1 grid size-10 place-content-center rounded-xl bg-warning/15 text-[oklch(0.6_0.14_70)]">
            <Lock className="size-5" />
          </span>
          <DialogTitle>{row.entryNumber} is posted</DialogTitle>
          <DialogDescription>Posted entries are never changed. Create a correcting draft instead? Two drafts are made, and both go through normal approval:</DialogDescription>
        </DialogHeader>
        <ol className="grid gap-2 text-[13px]">
          <li className="rounded-lg border border-border px-3 py-2">
            <span className="font-medium">1. A reversing entry</span> that cancels {row.entryNumber}.
          </li>
          <li className="rounded-lg border border-border px-3 py-2">
            <span className="font-medium">2. A corrected copy</span> with the {field} changed from <span className="font-mono">{from}</span> to <span className="font-mono">{to}</span>
            {field !== "description" ? ". On a two-line entry the other side follows so the copy balances; an amount change on an entry with three or more lines needs the entry page." : "."}
            {field !== "description" && row.currency === "USD" ? ` The amount is in USD, the currency of ${row.entryNumber}.` : ""}
          </li>
        </ol>
        <Field label="Reason (optional)" htmlFor="correction-reason" hint="Saved with both drafts and in the audit log. Left empty, the server writes one from the change." error={reasonOk ? undefined : "A reason is 5 to 500 characters."}>
          <Textarea id="correction-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: the invoice was for 125,000, not 152,000" maxLength={500} />
        </Field>
        <div className="flex items-center gap-2">
          <Checkbox id="correction-submit" checked={submit} onCheckedChange={(v) => setSubmit(v === true)} />
          <Label htmlFor="correction-submit">Submit both for approval now</Label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => onConfirm(typed === "" ? undefined : typed, submit)} loading={busy} disabled={!reasonOk}>
            Create correcting drafts
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Save a new view, or rename and share an existing one. A shared view shows the settings, never any figures. */
function ViewDialog({
  mode,
  initial,
  busy,
  onClose,
  onSubmit,
}: {
  mode: "new" | "edit";
  initial?: { name: string; shared: boolean };
  busy: boolean;
  onClose: () => void;
  onSubmit: (v: { name: string; shared: boolean; replace: boolean }) => void;
}) {
  const [name, setName] = React.useState(initial?.name ?? "");
  const [shared, setShared] = React.useState(initial?.shared ?? false);
  const [replace, setReplace] = React.useState(false);
  const ok = name.trim().length >= 3 && name.trim().length <= 80;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{mode === "new" ? "Save this view" : "Rename or share this view"}</DialogTitle>
          <DialogDescription>
            {mode === "new"
              ? "Keeps the period and filters, the column filters, the sort, the column layout and the totals formula, for example “November expenses by project”."
              : "Change the name, or who can use the view."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (ok) onSubmit({ name: name.trim(), shared, replace });
          }}
        >
          <Field label="Name" htmlFor="view-name" hint="3 to 80 characters.">
            <Input id="view-name" placeholder="For example: November expenses by project" autoFocus value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <div className="flex items-start gap-3">
            <Switch id="view-shared" checked={shared} onCheckedChange={setShared} className="mt-0.5" />
            <div className="grid gap-0.5">
              <Label htmlFor="view-shared">Share with finance and management</Label>
              <p className="text-xs text-muted-foreground">Everyone who can open the spreadsheet can use the view. Only you can change or delete it. It stores settings, not figures.</p>
            </div>
          </div>
          {mode === "edit" && (
            <div className="flex items-center gap-2">
              <Checkbox id="view-replace" checked={replace} onCheckedChange={(v) => setReplace(v === true)} />
              <Label htmlFor="view-replace">Also replace what the view keeps with what is on screen now</Label>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!ok} loading={busy}>
              {mode === "new" ? "Save view" : "Save changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
