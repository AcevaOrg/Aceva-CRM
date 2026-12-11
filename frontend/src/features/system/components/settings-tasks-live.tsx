"use client";
/**
 * Task sizes and deadlines in LIVE mode (m5): the table the server uses for new tasks. Only the Director changes it
 * (settings.manage); the server asks for a reason, keeps the history and leaves existing tasks as they are.
 */
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { RotateCcw, Save } from "lucide-react";
import type { SizeRuleChangeView, SizeRuleView } from "@aceva/contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/misc";
import { useReason } from "@/components/shared/dialogs";
import { EmpChip } from "@/components/shared/emp-chip";
import { ErrorState } from "@/components/shared/states";
import { http } from "@/lib/api/http";
import { useCan } from "@/lib/auth/viewer";
import { formatRelative } from "@/lib/dates";
import { planSizeUpdates, sizeTableProblem } from "../settings-forms";
import { NumberInput } from "./settings-kit";

// Under "tasks", so saving also refreshes the size table the task screens use.
const KEY = ["tasks", "size-table"] as const;

export function LiveTaskSizesSection() {
  const rules = useQuery({ queryKey: KEY, queryFn: () => http.get<SizeRuleView[]>("/settings/task-sizes") });
  const changes = useQuery({ queryKey: [...KEY, "changes"], queryFn: () => http.get<SizeRuleChangeView[]>("/settings/task-sizes/changes") });
  if (rules.isError) return <ErrorState error={rules.error} onRetry={() => rules.refetch()} />;
  if (!rules.data) return <Skeleton className="h-96 rounded-xl" />;
  // A new saved table starts a new draft.
  return <SizeForm key={JSON.stringify(rules.data)} saved={rules.data} last={changes.data?.[0]} />;
}

function SizeForm({ saved, last }: { saved: SizeRuleView[]; last?: SizeRuleChangeView }) {
  const can = useCan("settings.manage");
  const qc = useQueryClient();
  const askReason = useReason();
  const [draft, setDraft] = React.useState(saved);
  const [saving, setSaving] = React.useState(false);
  const problem = sizeTableProblem(draft);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const update = (size: SizeRuleView["size"], patch: Partial<SizeRuleView>) => setDraft((d) => d.map((r) => (r.size === size ? { ...r, ...patch } : r)));

  const save = async () => {
    const reason = await askReason({ title: "Change task sizes", description: "Existing tasks keep their size, points and deadline. Your reason is kept in the audit log.", confirmLabel: "Save change", minLength: 5 });
    if (!reason) return;
    setSaving(true);
    try {
      for (const step of planSizeUpdates(saved, draft)) await http.patch(`/settings/task-sizes/${step.size}`, { ...step.patch, reason });
      toast.success("Task sizes saved", { description: "Used for new tasks. Logged in the audit trail." });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
      await qc.invalidateQueries({ queryKey: ["tasks"] });
    }
  };

  return (
    <Card>
      <CardContent className="grid gap-4 pt-5">
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full min-w-[600px] text-[13px]">
            <thead>
              <tr className="border-b border-border bg-muted/50 text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                <th className="px-2.5 py-2">Size</th>
                <th className="px-2.5 py-2">Meaning, and time shown on tasks</th>
                <th className="px-2.5 py-2">Hours</th>
                <th className="px-2.5 py-2">Points</th>
                <th className="px-2.5 py-2">Deadline (working days)</th>
              </tr>
            </thead>
            <tbody>
              {draft.map((s) => (
                <tr key={s.size} className="border-b border-border last:border-0">
                  <td className="px-2.5 py-2">
                    <span className="grid size-8 place-content-center rounded-lg bg-zone-work/12 font-mono text-[12px] font-bold">{s.size}</span>
                  </td>
                  <td className="px-2.5 py-2">
                    <div className="grid min-w-44 gap-1.5">
                      <Input value={s.meaning} disabled={!can} onChange={(e) => update(s.size, { meaning: e.target.value })} placeholder="For example: Small" aria-label={`${s.size} meaning`} />
                      <Input value={s.hoursLabel} disabled={!can} onChange={(e) => update(s.size, { hoursLabel: e.target.value })} placeholder="For example: 2 to 4 h" aria-label={`${s.size} time shown`} />
                    </div>
                  </td>
                  <td className="px-2.5 py-2">
                    <NumberInput id={`size-${s.size}-hours`} value={s.hours} onChange={(n) => update(s.size, { hours: n })} suffix="h" step={0.5} disabled={!can} className="w-24" />
                  </td>
                  <td className="px-2.5 py-2">
                    {s.days === null ? <span className="text-muted-foreground">—</span> : <NumberInput id={`size-${s.size}-points`} value={s.points} onChange={(n) => update(s.size, { points: n })} disabled={!can} className="w-20" />}
                  </td>
                  <td className="px-2.5 py-2">
                    {s.days === null ? (
                      <Badge tone="warning">Must be split first</Badge>
                    ) : (
                      <NumberInput id={`size-${s.size}-days`} value={s.days} onChange={(n) => update(s.size, { days: n })} suffix={s.days === 0 ? "same day" : "days"} disabled={!can} className="w-36" />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-[12px] text-muted-foreground">Changes apply to new tasks. Existing tasks keep their size, points and deadline.</p>
        {dirty && problem && <p className="text-[12.5px] text-danger">{problem}</p>}
      </CardContent>
      <CardFooter className="flex-wrap justify-between gap-3">
        <span className="text-[12px] text-muted-foreground">
          {last ? (
            <>
              Last changed {formatRelative(last.changedAt)} by <EmpChip empId={last.changedBy} size="sm" showId={false} className="align-middle" />
            </>
          ) : (
            "Not changed yet."
          )}
        </span>
        {can && (
          <span className="flex gap-2">
            <Button variant="ghost" disabled={!dirty || saving} onClick={() => setDraft(saved)}>
              <RotateCcw /> Reset
            </Button>
            <Button disabled={!dirty || !!problem} loading={saving} onClick={save}>
              <Save /> Save changes
            </Button>
          </span>
        )}
      </CardFooter>
    </Card>
  );
}
