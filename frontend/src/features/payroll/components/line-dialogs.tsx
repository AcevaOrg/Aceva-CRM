"use client";
/** The windows of the monthly payroll: edit a line (open month), mark paid (one or all), remove from the month, lock. */
import * as React from "react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/controls";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Money } from "@/components/shared/money";
import { formatMonthKey, pkCalendarDay } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import { checkLineForm, checkPayForm, lineFormFrom, NOTE_MAX, PAY_METHODS, peopleLabel, REFERENCE_MAX, toPaisa } from "../logic";
import { usePayAll, usePayLine, useRemoveLine, useUpdateLine } from "../hooks";
import type { LineForm, PayForm, PayrollLineView, PayrollPayMethod } from "../types";
import { messageOf } from "./payroll-bits";

const OPTIONAL = "Optional. Leave empty if none";

/* ----------------------------------------------------------------------------------------------------------------- edit a line */

/** One employee's month, open month only: the three optional deductions and a note. The fixed salary is shown, not typed here. */
export function EditLineDialog({ month, line, onClose }: { month: string; line: PayrollLineView; onClose: () => void }) {
  const update = useUpdateLine();
  const [form, setForm] = React.useState<LineForm>(() => lineFormFrom(line));
  const [tried, setTried] = React.useState(false);
  const result = checkLineForm(line.fixedSalary, form);
  const set = <K extends keyof LineForm>(key: K, value: LineForm[K]) => setForm((f) => ({ ...f, [key]: value }));
  const negative = toPaisa(result.net) < 0;

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setTried(true);
    if (!result.request) return;
    try {
      await update.mutateAsync({ month, lineId: line.id, input: result.request });
      toast.success("Saved", { description: `${line.name}: net salary ${formatMoney(Number(result.net))}` });
      onClose();
    } catch (e) {
      toast.error(messageOf(e, "Couldn't save the changes."));
    }
  };

  const amount = (key: "advance" | "tax" | "other", label: string, id: string, autoFocus?: boolean) => (
    <Field label={label} htmlFor={id} hint={OPTIONAL} error={tried ? result.errors[key] : undefined}>
      <Input
        id={id}
        autoFocus={autoFocus}
        inputMode="decimal"
        className="text-right font-mono"
        placeholder="0.00"
        aria-invalid={tried && !!result.errors[key]}
        value={form[key]}
        onChange={(e) => set(key, e.target.value)}
      />
    </Field>
  );

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>Edit {line.name}</DialogTitle>
          <DialogDescription>
            {line.empId} · {formatMonthKey(month)}. In PKR. Only the fixed salary is required; leave the others empty if they do not apply.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-4 py-3">
            <div>
              <p className="text-[13px] font-medium">Fixed monthly salary</p>
              <p className="text-[12px] text-muted-foreground">Changed in Salary details, not here.</p>
            </div>
            <Money value={Number(line.fixedSalary)} exact className="text-[15px] font-semibold" />
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            {amount("advance", "Advance salary (PKR)", "pl-advance", true)}
            {amount("tax", "Income tax (PKR)", "pl-tax")}
            {amount("other", "Other deductions (PKR)", "pl-other")}
          </div>
          <Field label="Note" htmlFor="pl-note" hint="Optional. A short reminder for this month" error={tried ? result.errors.note : undefined}>
            <Input id="pl-note" maxLength={NOTE_MAX} placeholder="For example: advance taken on the 5th" value={form.note} onChange={(e) => set("note", e.target.value)} />
          </Field>
          <div className={cn("rounded-xl border px-4 py-3", negative ? "border-danger/40 bg-danger/8" : "border-primary/20 bg-primary/5")} aria-live="polite">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-[12.5px] font-medium text-muted-foreground">Net salary</p>
                <p className="text-[11.5px] text-muted-foreground">Fixed salary − advance − income tax − other deductions</p>
              </div>
              <Money value={Number(result.net)} exact tone="auto" className={cn("text-[20px] font-semibold", !negative && "text-primary")} />
            </div>
            {result.errors.total && (
              <p role="alert" className="mt-2 text-[12.5px] text-danger">
                {result.errors.total}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={update.isPending} disabled={negative}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ----------------------------------------------------------------------------------------------------------------- mark paid */

export type PayTarget = { kind: "one"; line: PayrollLineView } | { kind: "all"; count: number; amount: string };

/** Marks one salary paid, or every unpaid salary of the month (locked month). The day starts as today in Pakistan. */
export function PayDialog({ month, target, onClose }: { month: string; target: PayTarget; onClose: () => void }) {
  const payLine = usePayLine();
  const payAll = usePayAll();
  const today = pkCalendarDay();
  const [form, setForm] = React.useState<PayForm>({ paidOn: today, method: "bank_transfer", reference: "" });
  const [tried, setTried] = React.useState(false);
  const result = checkPayForm(form, today);
  const set = <K extends keyof PayForm>(key: K, value: PayForm[K]) => setForm((f) => ({ ...f, [key]: value }));
  const pending = payLine.isPending || payAll.isPending;
  const one = target.kind === "one";

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setTried(true);
    if (!result.request) return;
    try {
      if (target.kind === "one") {
        await payLine.mutateAsync({ month, lineId: target.line.id, input: result.request });
        toast.success("Marked as paid", { description: `${target.line.name} · ${formatMoney(Number(target.line.net))}` });
      } else {
        await payAll.mutateAsync({ month, input: result.request });
        toast.success(`${peopleLabel(target.count)} marked as paid`, { description: `${formatMonthKey(month)} · ${formatMoney(Number(target.amount))}` });
      }
      onClose();
    } catch (e) {
      toast.error(messageOf(e, "Couldn't mark the salary as paid."));
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{one ? `Mark ${target.line.name} as paid` : "Mark all unpaid salaries as paid"}</DialogTitle>
          <DialogDescription>
            {one ? (
              <>
                {formatMonthKey(month)} · net salary <span className="font-mono">{formatMoney(Number(target.line.net))}</span>.
              </>
            ) : (
              <>
                {peopleLabel(target.count)} · {formatMonthKey(month)} · <span className="font-mono">{formatMoney(Number(target.amount))}</span> in total. Salaries already paid are not changed.
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Paid on" htmlFor="pay-day" required error={tried ? result.errors.paidOn : undefined}>
              <Input id="pay-day" type="date" max={today} value={form.paidOn} onChange={(e) => set("paidOn", e.target.value)} />
            </Field>
            <Field label="Method" htmlFor="pay-method">
              <NativeSelect id="pay-method" value={form.method} onChange={(e) => set("method", e.target.value as PayrollPayMethod)}>
                {PAY_METHODS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          </div>
          <Field label="Reference" htmlFor="pay-ref" hint="Optional. A transfer number or cheque number" error={tried ? result.errors.reference : undefined}>
            <Input id="pay-ref" maxLength={REFERENCE_MAX} placeholder="For example: Transfer 884213" value={form.reference} onChange={(e) => set("reference", e.target.value)} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={pending}>
              {one ? "Mark as paid" : "Mark all as paid"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ---------------------------------------------------------------------------------------------------------- remove from the month */

/** Takes one person out of the open month. */
export function RemoveLineDialog({ month, line, onClose }: { month: string; line: PayrollLineView; onClose: () => void }) {
  const remove = useRemoveLine();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Remove {line.name} from {formatMonthKey(month)}?</DialogTitle>
          <DialogDescription>
            Their salary is left out of this month&apos;s payroll. Their fixed salary in Salary details is not changed, and &ldquo;Refresh employees&rdquo; would add them again.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            loading={remove.isPending}
            onClick={async () => {
              try {
                await remove.mutateAsync({ month, lineId: line.id });
                toast.success(`${line.name} removed from ${formatMonthKey(month)}`);
                onClose();
              } catch (e) {
                toast.error(messageOf(e, "Couldn't remove this person."));
              }
            }}
          >
            Remove
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ---------------------------------------------------------------------------------------------------------------------- lock */

export function LockDialog({ month, people, net, pending, onConfirm, onClose }: { month: string; people: number; net: string; pending: boolean; onConfirm: () => void; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Lock {formatMonthKey(month)}?</DialogTitle>
          <DialogDescription>
            {peopleLabel(people)} · net salaries payable <span className="font-mono">{formatMoney(Number(net))}</span>. Locking makes the amounts final, so salaries can be marked as paid and payslips can be downloaded. You can open the month again until a salary is marked as paid.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={pending} onClick={onConfirm}>
            Lock month
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
