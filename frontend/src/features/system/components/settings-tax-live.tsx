"use client";
/**
 * Income tax slabs in LIVE mode (m8). Every save is a NEW version with the day it starts to apply; older versions are kept
 * so each payroll run shows the one it used. Payroll cannot be calculated until a version applies. Only the Director saves
 * (settings.manage); the server checks the slabs again. No rates are filled in for you: the accountant provides them.
 */
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Plus, Save, Trash2, TriangleAlert } from "lucide-react";
import type { TaxSlabsResponse } from "@aceva/contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/misc";
import { EmpChip } from "@/components/shared/emp-chip";
import { ErrorState } from "@/components/shared/states";
import { http } from "@/lib/api/http";
import { useCan } from "@/lib/auth/viewer";
import { formatDate, pkCalendarDay } from "@/lib/dates";
import { emptySlabRows, financeYearStartDay, slabFrom, slabProblem, slabRequest, slabRows, type SlabRow } from "../settings-forms";
import { NumberInput } from "./settings-kit";
import { SettingRow } from "./settings-sections-work";

// Under "payroll", so saving also refreshes the slabs the payroll screens use.
const KEY = ["payroll", "tax-slab-versions"] as const;

export function LiveTaxSlabsSection() {
  const q = useQuery({ queryKey: KEY, queryFn: () => http.get<TaxSlabsResponse>("/settings/tax-slabs") });
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-96 rounded-xl" />;
  // The newest version added starts a new draft.
  return <TaxForm key={q.data.versions.map((v) => v.id).join()} data={q.data} />;
}

function TaxForm({ data }: { data: TaxSlabsResponse }) {
  const can = useCan("settings.manage");
  const qc = useQueryClient();
  const shown = data.current ?? data.versions[0];
  const [start] = React.useState<SlabRow[]>(() => (shown ? slabRows(shown.slabs) : emptySlabRows()));
  const [rows, setRows] = React.useState(start);
  const [label, setLabel] = React.useState("");
  const [from, setFrom] = React.useState(() => financeYearStartDay(7, pkCalendarDay()));
  const problem = slabProblem(rows, label, from);
  const touched = label.trim() !== "" || JSON.stringify(rows) !== JSON.stringify(start);

  const update = (i: number, patch: Partial<SlabRow>) => setRows((all) => all.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  // The last slab has no upper limit: a new one goes after it, and the old last one now needs a limit.
  const addSlab = () => setRows((all) => [...all.slice(0, -1), { ...all[all.length - 1], to: slabFrom(all, all.length - 1) }, { ...all[all.length - 1], to: null }]);
  const removeLast = () => setRows((all) => all.slice(0, -1).map((r, j, rest) => (j === rest.length - 1 ? { ...r, to: null } : r)));

  const save = useMutation({
    mutationFn: () => http.post<TaxSlabsResponse>("/settings/tax-slabs", slabRequest(rows, label, from)),
    onSuccess: async () => {
      toast.success("Tax slabs saved", { description: `They apply from ${formatDate(from)}. Logged in the audit trail.` });
      await qc.invalidateQueries({ queryKey: ["payroll"] });
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <div className="grid gap-5">
      {!data.current && (
        <p className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/12 px-3 py-2 text-[12.5px]">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
          {data.versions.length ? "No tax slabs apply yet today, so payroll for this month can't be calculated." : "No tax slabs are saved yet, so payroll can't be calculated. Enter the rates your accountant gives you."}
        </p>
      )}
      <Card>
        <CardContent className="grid gap-5 pt-5">
          {can && (
            <>
              <SettingRow label="Name" htmlFor="tax-name" hint="So you can tell the versions apart.">
                <Input id="tax-name" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="For example: Tax year 2026-27" />
              </SettingRow>
              <SettingRow label="Applies from" htmlFor="tax-from" hint="Pakistan's tax year starts on 1 July.">
                <Input id="tax-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              </SettingRow>
            </>
          )}
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full min-w-[600px] text-[13px]">
              <thead>
                <tr className="border-b border-border bg-muted/50 text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                  <th className="px-2.5 py-2">Yearly income from</th>
                  <th className="px-2.5 py-2">Up to</th>
                  <th className="px-2.5 py-2">Fixed tax</th>
                  <th className="px-2.5 py-2">Rate on amount over “from”</th>
                  <th className="w-10" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className="border-b border-border last:border-0">
                    <td className="whitespace-nowrap px-2.5 py-2 font-mono tabular">PKR {slabFrom(rows, i).toLocaleString("en-US")}</td>
                    <td className="px-2.5 py-2">
                      {r.to === null ? <span className="text-muted-foreground">No limit</span> : <NumberInput id={`tax-${i}-to`} value={r.to} onChange={(n) => update(i, { to: n })} suffix="PKR" step={1000} disabled={!can} className="w-40" />}
                    </td>
                    <td className="px-2.5 py-2">
                      <NumberInput id={`tax-${i}-fixed`} value={r.fixed} onChange={(n) => update(i, { fixed: n })} suffix="PKR" step={1000} disabled={!can} className="w-40" />
                    </td>
                    <td className="px-2.5 py-2">
                      <NumberInput id={`tax-${i}-rate`} value={r.ratePercent} onChange={(n) => update(i, { ratePercent: n })} suffix="%" step={0.5} disabled={!can} className="w-32" />
                    </td>
                    <td className="px-1">
                      {can && i === rows.length - 1 && rows.length > 1 && (
                        <Button size="icon-sm" variant="ghost" aria-label="Remove last slab" onClick={removeLast}>
                          <Trash2 />
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {can && rows.length < 20 && (
            <div>
              <Button variant="outline" size="sm" onClick={addSlab}>
                <Plus /> Add slab
              </Button>
            </div>
          )}
          <p className="text-[12px] text-muted-foreground">Payroll uses the slabs from their start date. Approved runs keep the tax they were approved with.</p>
        </CardContent>
        {can && (
          <CardFooter className="flex-wrap justify-between gap-3">
            <span className={touched && problem ? "text-[12.5px] text-danger" : "text-[12px] text-muted-foreground"}>{touched && problem ? problem : "Saving adds a new version. Older ones are kept."}</span>
            <Button disabled={!!problem} loading={save.isPending} onClick={() => save.mutate()}>
              <Save /> Save tax slabs
            </Button>
          </CardFooter>
        )}
      </Card>
      {data.versions.length > 0 && (
        <section>
          <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Saved versions</h3>
          <ul className="grid gap-2">
            {data.versions.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 text-[12.5px]">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{v.label}</span>
                  {v.id === data.current?.id && <Badge tone="success">In use</Badge>}
                </span>
                <span className="flex items-center gap-3 text-muted-foreground">
                  <span>From {formatDate(v.effectiveFrom)}</span>
                  {v.createdBy ? <EmpChip empId={v.createdBy} size="sm" showId={false} /> : <span>System</span>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
