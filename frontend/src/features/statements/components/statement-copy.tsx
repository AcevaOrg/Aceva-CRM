"use client";
/**
 * Edited copies of a statement: the editor, the list of saved copies and the delete question. A copy is a document: changing or
 * deleting it never changes the books (backend/src/statements/statement-copy.service.ts).
 */
import * as React from "react";
import { Files, Plus, Trash2, TriangleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/overlays";
import { formatStatementAmount } from "@/features/ledger/components/ledger-bits";
import { useLookup } from "@/hooks/use-directory";
import { formatDate } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { addLine, balanceGap, canRemove, cleanSections, copyProblem, isComputed, parseAmount, removeLine, withTotals } from "../copy-logic";
import { useStatementCopies } from "../hooks";
import type { StatementCopyChange, StatementLine, StatementSection, StatementType } from "../types";
import type { FinancialStatementType } from "@aceva/contracts";

export interface CopyDraft {
  title: string;
  sections: StatementSection[];
  autoTotals: boolean;
}
export type CopyValues = Pick<StatementCopyChange, "title" | "content" | "autoTotals">;

export function CopyEditor({
  type,
  heading,
  period,
  compare,
  initial,
  saving,
  error,
  onSave,
  onCancel,
}: {
  type: StatementType;
  heading: string;
  period: string;
  compare: boolean;
  initial: CopyDraft;
  saving: boolean;
  error: string | null;
  onSave: (values: CopyValues) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = React.useState(initial.title);
  const [raw, setRaw] = React.useState(initial.sections);
  const [autoTotals, setAutoTotals] = React.useState(initial.autoTotals);
  const [problem, setProblem] = React.useState<string | null>(null);
  const sections = autoTotals ? withTotals(type, raw) : raw;
  const gap = type === "balance-sheet" ? balanceGap(sections) : null;
  const dirty = title !== initial.title || raw !== initial.sections || autoTotals !== initial.autoTotals;

  // Closing or reloading the tab would lose the typing: let the browser ask first.
  React.useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const change = (section: number, key: string, patch: Partial<StatementLine>) => {
    setProblem(null);
    setRaw((all) => all.map((s, i) => (i === section ? { ...s, lines: s.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) } : s)));
  };

  const save = () => {
    const found = copyProblem(title, sections);
    setProblem(found);
    if (!found) onSave({ title: title.trim(), autoTotals, content: { sections: cleanSections(sections) } });
  };

  const columns = compare ? "grid-cols-[minmax(0,1fr)_130px_130px_32px]" : "grid-cols-[minmax(0,1fr)_160px_32px]";

  return (
    <Card className="mx-auto grid w-full max-w-4xl gap-5 px-4 py-6 sm:px-8">
      <div className="grid gap-1">
        <h2 className="text-lg font-semibold tracking-tight">Edit a copy: {heading}</h2>
        <p className="text-[12.5px] text-muted-foreground">{period}. You are changing a copy only. Your books stay as they are.</p>
        <p className="text-[12.5px] text-muted-foreground">A minus sign marks a cost or money going out: type -500 and it shows as (500.00).</p>
      </div>
      <Field label="Name of this copy" htmlFor="copy-title" required>
        <Input id="copy-title" value={title} maxLength={160} onChange={(e) => (setTitle(e.target.value), setProblem(null))} placeholder="For example: September for the bank" />
      </Field>
      <div className="flex items-center gap-2">
        <Switch
          id="copy-auto"
          checked={autoTotals}
          onCheckedChange={(on) => {
            // Turning it off keeps the figures as they stand, ready to be typed over.
            if (!on) setRaw(withTotals(type, raw));
            setAutoTotals(on);
          }}
        />
        <Label htmlFor="copy-auto">Add up totals automatically</Label>
      </div>

      {sections.map((section, s) => (
        <section key={s} className="grid gap-1.5">
          <Input
            aria-label={`Name of section ${s + 1}`}
            value={section.title}
            placeholder="For example: Revenue"
            maxLength={120}
            onChange={(e) => setRaw((all) => all.map((x, i) => (i === s ? { ...x, title: e.target.value } : x)))}
            className="h-8 text-[12px] font-semibold uppercase tracking-[0.08em]"
          />
          {compare && (
            <div className={cn("grid gap-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground", columns)}>
              <span />
              <span className="text-right">This period</span>
              <span className="text-right">Earlier</span>
              <span />
            </div>
          )}
          {section.lines.map((line) => {
            const computed = autoTotals && isComputed(type, section.lines, line);
            const amountBox = (column: "amount" | "compareAmount", name: string) =>
              line.amount === "" ? (
                <span />
              ) : computed ? (
                <span className="self-center pr-3 text-right font-mono text-[13px] font-semibold tabular">{formatStatementAmount(line[column] ?? "0.00")}</span>
              ) : (
                <Input
                  aria-label={`${name}: ${line.label}`}
                  inputMode="decimal"
                  value={line[column] ?? ""}
                  placeholder="0.00"
                  onChange={(e) => change(s, line.key, { [column]: e.target.value })}
                  onBlur={(e) => {
                    const tidy = parseAmount(e.target.value);
                    if (tidy !== null && tidy !== e.target.value) change(s, line.key, { [column]: tidy });
                  }}
                  className="h-8 text-right font-mono text-[13px]"
                />
              );
            return (
              <div key={line.key} className={cn("grid items-center gap-2", columns)}>
                <span style={{ paddingLeft: line.depth * 14 }}>
                  <Input
                    aria-label="Line name"
                    value={line.label}
                    placeholder="For example: Office rent"
                    maxLength={200}
                    onChange={(e) => change(s, line.key, { label: e.target.value })}
                    className={cn("h-8 text-[13px]", (line.isTotal || line.isSubtotal || line.amount === "") && "font-semibold")}
                  />
                </span>
                {amountBox("amount", "Amount")}
                {compare && amountBox("compareAmount", "Earlier amount")}
                {canRemove(type, line) ? (
                  <Button type="button" variant="ghost" size="sm" className="size-8 p-0 text-muted-foreground hover:text-danger" aria-label={`Remove ${line.label}`} onClick={() => setRaw((all) => removeLine(all, s, line.key))}>
                    <X className="size-4" />
                  </Button>
                ) : (
                  <span />
                )}
              </div>
            );
          })}
          <Button type="button" variant="ghost" size="sm" className="h-8 justify-self-start" onClick={() => setRaw((all) => addLine(type, all, s, `new:${Date.now().toString(36)}-${all[s].lines.length}`, compare))}>
            <Plus /> Add line
          </Button>
        </section>
      ))}

      {gap !== null && (
        <p role="status" className="flex items-center gap-2 rounded-lg border border-warning/40 bg-warning/12 px-3 py-2 text-[12.5px]">
          <TriangleAlert className="size-4 shrink-0 text-warning" /> This copy does not balance: assets differ from liabilities plus equity by {formatStatementAmount(gap)}. You can still save it.
        </p>
      )}
      {(problem ?? error) && (
        <p role="alert" className="rounded-lg border border-danger/35 bg-danger/8 px-3 py-2 text-[12.5px]">
          {problem ?? error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="button" onClick={save} loading={saving}>
          Save copy
        </Button>
      </div>
    </Card>
  );
}

/** The saved copies of one statement, any period. */
export function CopiesButton({ type, currentId, onOpen }: { type: FinancialStatementType; currentId: string | null; onOpen: (id: string) => void }) {
  const [open, setOpen] = React.useState(false);
  const lookup = useLookup();
  const copies = useStatementCopies(type);
  const count = copies.data?.length ?? 0;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="h-7 px-2">
          <Files /> Edited copies{count ? ` (${count})` : ""}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-96">
        <p className="mb-2 text-[12.5px] font-semibold">Edited copies</p>
        {copies.isPending ? (
          <p className="text-[12.5px] text-muted-foreground">Loading…</p>
        ) : copies.isError ? (
          <p role="alert" className="text-[12.5px] text-danger">
            {copies.error instanceof Error ? copies.error.message : "Couldn't load the copies."}
          </p>
        ) : count === 0 ? (
          <p className="text-[12.5px] text-muted-foreground">No edited copy of this statement yet.</p>
        ) : (
          <ul className="grid max-h-72 gap-1.5 overflow-y-auto scrollbar-thin">
            {copies.data.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-2 text-[12.5px]">
                <span className="grid min-w-0">
                  <span className="truncate font-medium">{c.title}</span>
                  <span className="text-muted-foreground">
                    {formatDate(`${c.from}T12:00:00`)} – {formatDate(`${c.to}T12:00:00`)} · {c.updatedByEmpId ? (lookup.employee(c.updatedByEmpId)?.name ?? c.updatedByEmpId) : "Someone"}, {formatDate(c.updatedAt)}
                  </span>
                </span>
                <Button
                  variant={c.id === currentId ? "secondary" : "outline"}
                  size="sm"
                  onClick={() => {
                    onOpen(c.id);
                    setOpen(false);
                  }}
                >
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

export function DeleteCopyButton({ title, deleting, onDelete }: { title: string; deleting: boolean; onDelete: () => void }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button variant="outline" size="sm" className="text-danger" onClick={() => setOpen(true)}>
        <Trash2 /> Delete
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>Delete this copy?</DialogTitle>
            <DialogDescription>&quot;{title}&quot; will be removed. Your books and the statements built from them stay as they are.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Keep it
            </Button>
            <Button variant="destructive" loading={deleting} onClick={onDelete}>
              Delete copy
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
