"use client";
import * as React from "react";
import { Download, SearchX, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/controls";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useExport } from "@/components/shared/dialogs";
import { DataTable } from "@/components/shared/data-table";
import { EmpChip } from "@/components/shared/emp-chip";
import { EmployeeSelect } from "@/components/shared/pickers";
import { EmptyState } from "@/components/shared/states";
import { useLookup } from "@/hooks/use-directory";
import { descendantsOf } from "@/lib/auth/scope";
import { useViewer } from "@/lib/auth/viewer";
import { companyToday, companyTodayDate, formatDateTime, isoDay } from "@/lib/dates";
import { groupEvents, type EventGroup } from "../group";
import { useActivityEvents, useLogExport } from "../hooks";
import { ACTIVITY_MODULES } from "../logic";
import type { ActivityAction, ActivityQuery, ActivitySource } from "../types";
import { ACTION_META, ActionBadge, CountBadge, SOURCES, SourceChip, TimesList } from "./activity-bits";

/** Activity search with export (plan §8). The export itself is logged. */
export function SearchPanel() {
  const lookup = useLookup();
  const viewer = useViewer();
  // Only people the viewer may see: themselves and everyone below them in their reporting line.
  const inScope = new Set(viewer ? [viewer.employee.empId, ...descendantsOf(viewer.employee.empId, lookup.employees)] : []);
  const weekAgo = companyTodayDate(); // a week before today's company day
  weekAgo.setDate(weekAgo.getDate() - 7);
  const [q, setQ] = React.useState<ActivityQuery>({ from: isoDay(weekAgo), to: companyToday() });
  const query = useActivityEvents(q);
  const exportData = useExport();
  const logExport = useLogExport();
  const set = (patch: Partial<ActivityQuery>) => setQ((x) => ({ ...x, ...patch }));
  // Every record found (the export covers all of them) and the rows shown: the same thing done again on a day is ONE row.
  const records = React.useMemo(() => query.data ?? [], [query.data]);
  const rows = React.useMemo(() => groupEvents(records, "desc"), [records]);

  return (
    <div className="grid gap-4">
      <div className="grid gap-3 rounded-xl border border-border bg-card p-4 shadow-strata sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Person" htmlFor="s-emp">
          <EmployeeSelect id="s-emp" value={q.empId ?? ""} onChange={(v) => set({ empId: v || undefined })} filter={(e) => inScope.has(e.empId)} placeholder="Anyone in your reporting line" />
        </Field>
        <Field label="Department" htmlFor="s-dep">
          <NativeSelect id="s-dep" value={q.departmentId ?? ""} onChange={(e) => set({ departmentId: e.target.value || undefined })}>
            <option value="">Any department</option>
            {lookup.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </NativeSelect>
        </Field>
        <Field label="Module" htmlFor="s-mod">
          <NativeSelect id="s-mod" value={q.module ?? ""} onChange={(e) => set({ module: e.target.value || undefined })}>
            <option value="">Any module</option>
            {ACTIVITY_MODULES.map((m) => <option key={m}>{m}</option>)}
          </NativeSelect>
        </Field>
        <Field label="Action" htmlFor="s-act">
          <NativeSelect id="s-act" value={q.action ?? ""} onChange={(e) => set({ action: e.target.value as ActivityAction | "" })}>
            <option value="">Any action</option>
            {(Object.keys(ACTION_META) as ActivityAction[]).map((a) => <option key={a} value={a}>{ACTION_META[a].label}</option>)}
          </NativeSelect>
        </Field>
        <Field label="Source" htmlFor="s-src">
          <NativeSelect id="s-src" value={q.source ?? ""} onChange={(e) => set({ source: e.target.value as ActivitySource | "" })}>
            <option value="">Any source</option>
            {(Object.keys(SOURCES) as ActivitySource[]).map((s) => <option key={s} value={s}>{SOURCES[s]}</option>)}
          </NativeSelect>
        </Field>
        <Field label="From" htmlFor="s-from">
          <Input id="s-from" type="date" value={q.from ?? ""} onChange={(e) => set({ from: e.target.value || undefined })} />
        </Field>
        <Field label="To" htmlFor="s-to">
          <Input id="s-to" type="date" value={q.to ?? ""} onChange={(e) => set({ to: e.target.value || undefined })} />
        </Field>
        <div className="flex items-end gap-2">
          <Button variant="ghost" onClick={() => setQ({ from: isoDay(weekAgo), to: companyToday() })}>
            <X /> Reset
          </Button>
          <Button
            variant="outline"
            disabled={!records.length}
            onClick={async () => {
              const format = await exportData({ title: "Activity search results", seal: "confidential", formats: ["xlsx", "pdf"], rows: records.length });
              if (format) logExport.mutate({ rows: records.length, format });
            }}
          >
            <Download /> Export
          </Button>
        </div>
      </div>

      {records.length > rows.length && (
        <p className="text-[12.5px] text-muted-foreground">
          {records.length} records, shown as {rows.length} rows: the same thing done again on a day is one row with how many times and every time. The export has every record.
        </p>
      )}
      <DataTable<EventGroup>
        rows={rows}
        loading={query.isPending}
        rowKey={(g) => g.id}
        pageSize={20}
        initialSort={{ key: "at", dir: "desc" }}
        searchable
        searchText={(g) => `${g.event.description} ${g.event.target ?? ""} ${lookup.employee(g.event.empId)?.name ?? ""}`}
        searchPlaceholder="Search in the results"
        empty={<EmptyState icon={<SearchX />} title="No activity matches" description="Widen the dates or clear a filter." />}
        columns={[
          {
            key: "at",
            header: "When",
            cell: (g) => (
              <span className="grid gap-0.5">
                <span className="whitespace-nowrap tabular">{formatDateTime(g.event.at)}</span>
                {g.count > 1 && (
                  <span className="max-w-64 text-[11.5px] text-muted-foreground">
                    {g.count} times at <TimesList times={g.times} max={6} />
                  </span>
                )}
              </span>
            ),
            sortValue: (g) => g.event.at,
          },
          { key: "who", header: "Who", cell: (g) => <EmpChip empId={g.event.empId} size="sm" />, sortValue: (g) => g.event.empId },
          { key: "action", header: "Action", cell: (g) => <ActionBadge action={g.event.action} />, sortValue: (g) => g.event.action },
          { key: "module", header: "Module", cell: (g) => g.event.module, sortValue: (g) => g.event.module, hideOnMobile: true },
          {
            key: "what",
            header: "What",
            cell: (g) => (
              <span className="grid gap-1">
                <span>
                  {g.event.description}
                  <CountBadge count={g.count} />
                </span>
                {g.event.changes?.map((c) => (
                  <span key={c.field} className="w-fit rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
                    {c.field}: <span className="text-muted-foreground line-through">{c.from}</span> → {c.to}
                  </span>
                ))}
              </span>
            ),
          },
          { key: "source", header: "Source", cell: (g) => <SourceChip source={g.event.source} />, hideOnMobile: true },
          { key: "where", header: "Where", cell: (g) => <span className="text-[12px] text-muted-foreground">{[g.event.city, g.event.device].filter(Boolean).join(" · ") || "—"}</span>, hideOnMobile: true },
        ]}
      />
    </div>
  );
}
