"use client";
/**
 * Two pieces the Settings screen shares: the tax slab table, and a note for the sales rules while Module 15 is not switched
 * on. The live settings panels themselves are in the settings-*-live.tsx files.
 */
import { Hourglass, Plus, Trash2 } from "lucide-react";
import type { TaxSlab } from "@/features/payroll/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { NumberInput } from "./settings-kit";

/* ---------------- Tax slabs ---------------- */

/** The slab table. `linked` (live) keeps each slab starting where the one before ends, which is what the server requires. */
export function TaxSlabTable({ slabs, onChange, disabled, linked }: { slabs: TaxSlab[]; onChange: (slabs: TaxSlab[]) => void; disabled: boolean; linked?: boolean }) {
  const update = (i: number, patch: Partial<TaxSlab>) => {
    let next = slabs.map((s, j) => (j === i ? { ...s, ...patch } : s));
    if (linked && typeof patch.to === "number" && next[i + 1]) {
      const from = patch.to;
      next = next.map((s, j) => (j === i + 1 ? { ...s, from } : s));
    }
    onChange(next);
  };
  const addSlab = () => {
    const last = slabs[slabs.length - 1];
    const bound = last.from + 100_000;
    onChange([...slabs.slice(0, -1), { ...last, to: bound }, { from: bound, to: null, fixed: last.fixed, rate: last.rate }]);
  };
  return (
    <div className="grid gap-2">
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full min-w-[620px] text-[13px]">
          <thead>
            <tr className="border-b border-border bg-muted/50 text-left text-[11px] uppercase tracking-wider text-muted-foreground">
              <th className="px-3 py-2">Yearly income from</th>
              <th className="px-3 py-2">Up to</th>
              <th className="px-3 py-2">Fixed tax</th>
              <th className="px-3 py-2">Rate on amount over “from”</th>
              <th className="w-10" />
            </tr>
          </thead>
          <tbody>
            {slabs.map((s, i) => (
              <tr key={i} className="border-b border-border last:border-0">
                <td className="px-3 py-2">
                  <NumberInput label={`Slab ${i + 1} from`} value={s.from} onChange={(n) => update(i, { from: n })} suffix="PKR" step={1000} disabled={disabled || !!linked} />
                </td>
                <td className="px-3 py-2">
                  {s.to === null ? <span className="text-muted-foreground">No limit</span> : <NumberInput label={`Slab ${i + 1} up to`} value={s.to} onChange={(n) => update(i, { to: n })} suffix="PKR" step={1000} disabled={disabled} />}
                </td>
                <td className="px-3 py-2">
                  <NumberInput label={`Slab ${i + 1} fixed tax`} value={s.fixed} onChange={(n) => update(i, { fixed: n })} suffix="PKR" step={1000} disabled={disabled} />
                </td>
                <td className="w-36 px-3 py-2">
                  <NumberInput label={`Slab ${i + 1} rate`} value={Math.round(s.rate * 10_000) / 100} onChange={(n) => update(i, { rate: n / 100 })} suffix="%" step={0.5} max={100} disabled={disabled} />
                </td>
                <td className="px-2">
                  {!disabled && i === slabs.length - 1 && slabs.length > 1 && (
                    <Button size="icon-sm" variant="ghost" aria-label="Remove last slab" onClick={() => onChange(slabs.slice(0, -1).map((x, j, arr) => (j === arr.length - 1 ? { ...x, to: null } : x)))}>
                      <Trash2 />
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {linked && !disabled && (
        <Button variant="outline" size="sm" className="w-fit" onClick={addSlab} disabled={slabs.length >= 20}>
          <Plus /> Add a slab
        </Button>
      )}
    </div>
  );
}

/* ---------------- Sales rules (live settings without Module 15) ---------------- */

export function DeferredSalesSection() {
  return (
    <Card>
      <CardContent className="flex flex-wrap items-center gap-4 pt-5">
        <span className="grid size-12 place-content-center rounded-2xl bg-muted text-muted-foreground">
          <Hourglass className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold">Available with the Sales module</p>
          <p className="text-[13px] text-muted-foreground">Available when Module 15 is switched on. Targets, deal stages, lost reasons and commission are set up there. Nothing is saved here.</p>
        </div>
      </CardContent>
    </Card>
  );
}
