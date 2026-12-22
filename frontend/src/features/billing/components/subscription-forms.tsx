"use client";
import * as React from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox, NativeSelect, SegmentedControl } from "@/components/ui/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input, Textarea } from "@/components/ui/input";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { EmployeeSelect } from "@/components/shared/pickers";
import { isLive } from "@/lib/api/http";
import { ApiError } from "@/lib/api/mock";
import { formatDate, isoDay, pkCalendarDay } from "@/lib/dates";
import { formatMoney, formatNumber } from "@/lib/format";
import { useAddUsageReading, useDecideRenewal, useSaveSubscription, useSetSubscriptionCost } from "../hooks";
import { money, SUB_CATEGORY } from "../logic";
import type { Employee } from "@/types";
import type { RenewalDecision, Subscription } from "../types";

const schema = z.object({
  vendor: z.string().trim().min(2, "Who do we pay?"),
  product: z.string().trim().min(2, "What is it for?"),
  category: z.enum(["sales_tools", "domains_email", "ai", "hosting", "api", "dev_tools", "crm"]),
  ownerEmpId: z.string().min(1, "Choose the responsible person"),
  plan: z.string().trim().min(1, "Plan name"),
  amount: z.string().trim().regex(/^\d+(\.\d{1,2})?$/, "Amount in PKR, e.g. 27720 or 18145.50"),
  period: z.enum(["monthly", "quarterly", "yearly", "usage", "custom"]),
  customMonths: z.string().regex(/^\d{0,3}$/, "Months"),
  startDate: z.string(),
  renewalDate: z.string().min(1, "Choose the renewal date"),
  description: z.string(),
  paymentStatus: z.enum(["", "paid", "unpaid", "pending"]),
  paymentMethod: z.string(),
  associatedAccount: z.string().refine((v) => !/\d(?:[ -]?\d){12,18}/.test(v), "Never enter a card number. Write only its last 4 digits."),
  alertDaysBefore: z.string().regex(/^\d{1,3}$/, "Days"),
  seats: z.string().regex(/^\d*$/, "Whole number"),
  notes: z.string(),
  usageMetric: z.string(),
  usageUnit: z.string(),
  usageLimit: z.string().regex(/^(\d+(\.\d{1,4})?)?$/, "A number, e.g. 1000"),
}).refine((v) => v.period !== "custom" || (Number(v.customMonths) >= 1 && Number(v.customMonths) <= 120), { path: ["customMonths"], message: "1 to 120 months" });

const LIVE = isLive("m13");
type Values = z.infer<typeof schema>;

/** Add or edit an entry in the subscription register. */
/**
 * Responsible person (gets the renewal reminders): the Director, the CTO or the finance person.
 * The CEO / Founder / Owner oversees but does not manage day-to-day work; Sales and Development don't own tools.
 */
const canOwnSubscription = (e: Employee) => e.status !== "left" && (e.role === "director" || e.role === "cto" || e.role === "finance");

export function SubscriptionSheet({ sub, open, onOpenChange }: { sub?: Subscription; open: boolean; onOpenChange: (o: boolean) => void }) {
  const save = useSaveSubscription();
  const { register, handleSubmit, setValue, watch, reset, formState } = useForm<Values>({ resolver: zodResolver(schema) });
  const errors = formState.errors;

  React.useEffect(() => {
    if (!open) return;
    reset({
      vendor: sub?.vendor ?? "",
      product: sub?.product ?? "",
      category: sub?.category ?? "sales_tools",
      ownerEmpId: sub?.ownerEmpId ?? "",
      plan: sub?.plan ?? "",
      amount: sub ? Number(sub.cost.amount).toFixed(2) : "",
      period: sub?.period ?? "monthly",
      customMonths: sub?.customMonths ? String(sub.customMonths) : "",
      startDate: sub?.startDate ? isoDay(sub.startDate) : "",
      description: sub?.description ?? "",
      paymentStatus: sub?.paymentStatus ?? "",
      paymentMethod: sub?.paymentMethod ?? "",
      associatedAccount: sub?.associatedAccount ?? "",
      renewalDate: sub ? isoDay(sub.renewalDate) : isoDay(new Date(Date.now() + 30 * 86400_000)),
      alertDaysBefore: String(sub?.alertDaysBefore ?? 7),
      seats: sub?.seats ? String(sub.seats) : "",
      notes: sub?.notes ?? "",
      usageMetric: sub?.usageSetup?.metric ?? sub?.usage?.metric ?? "",
      usageUnit: sub?.usageSetup?.unit ?? sub?.usage?.unit ?? "",
      usageLimit: sub?.usageSetup?.limit ? String(sub.usageSetup.limit) : sub?.usage?.limit ? String(sub.usage.limit) : "",
    });
  }, [open, sub, reset]);

  const onSubmit = handleSubmit(async (v) => {
    try {
      await save.mutateAsync({
        id: sub?.id ?? "",
        vendor: v.vendor,
        product: v.product,
        category: v.category,
        ownerEmpId: v.ownerEmpId,
        plan: v.plan,
        cost: money(Number(v.amount), "PKR"), // costs are kept in PKR
        period: v.period,
        customMonths: v.period === "custom" ? Number(v.customMonths) : undefined,
        startDate: v.startDate || undefined,
        description: v.description.trim() || undefined,
        paymentStatus: v.paymentStatus || undefined,
        paymentMethod: v.paymentMethod.trim() || undefined,
        associatedAccount: v.associatedAccount.trim() || undefined,
        renewalDate: new Date(`${v.renewalDate}T00:00`).toISOString(),
        alertDaysBefore: Number(v.alertDaysBefore),
        seats: v.seats ? Number(v.seats) : undefined,
        notes: v.notes.trim() || undefined,
        usage: sub?.usage,
        usageSetup: { metric: v.usageMetric.trim() || undefined, unit: v.usageUnit.trim() || undefined, limit: v.usageLimit ? Number(v.usageLimit) : undefined },
        status: sub?.status === "cancelled" ? "cancelled" : undefined,
      });
      toast.success(sub ? `${v.vendor} updated` : `${v.vendor} added to the register`, { description: "The change is saved in the audit log." });
      onOpenChange(false);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't save.");
    }
  });

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent size="md">
        <SheetHeader>
          <SheetTitle>{sub ? `Edit ${sub.vendor}` : "Add a subscription"}</SheetTitle>
          <SheetDescription>Tools, domains, mailboxes and services Aceva pays for.</SheetDescription>
        </SheetHeader>
        <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col" noValidate>
          <SheetBody className="grid content-start gap-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Vendor" htmlFor="s-vendor" error={errors.vendor?.message}>
                <Input id="s-vendor" placeholder="Apollo.io" {...register("vendor")} />
              </Field>
              <Field label="Category" htmlFor="s-cat">
                <NativeSelect id="s-cat" {...register("category")}>
                  {Object.entries(SUB_CATEGORY).map(([k, l]) => (
                    <option key={k} value={k}>
                      {l}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            </div>
            <Field label="What it's for" htmlFor="s-product" error={errors.product?.message}>
              <Input id="s-product" placeholder="Sales prospecting and sequences" {...register("product")} />
            </Field>
            <Field label="Responsible person" htmlFor="s-owner" error={errors.ownerEmpId?.message} hint="Gets the renewal reminders.">
              <EmployeeSelect id="s-owner" value={watch("ownerEmpId") ?? ""} onChange={(id) => setValue("ownerEmpId", id, { shouldValidate: true })} filter={canOwnSubscription} invalid={!!errors.ownerEmpId} />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Plan" htmlFor="s-plan" error={errors.plan?.message}>
                <Input id="s-plan" placeholder="Professional · 3 seats" {...register("plan")} />
              </Field>
              <Field label="Seats (optional)" htmlFor="s-seats" error={errors.seats?.message}>
                <Input id="s-seats" inputMode="numeric" placeholder="5" {...register("seats")} />
              </Field>
            </div>
            <Field label="Cost (PKR)" htmlFor="s-amount" error={errors.amount?.message}>
              <Input id="s-amount" inputMode="decimal" placeholder="27720" className="font-mono" {...register("amount")} />
            </Field>
            {LIVE && sub && <p className="text-[12px] text-muted-foreground">A change of plan, cost or renewal date is kept in the history.</p>}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Billing period" htmlFor="s-period">
                <NativeSelect id="s-period" {...register("period")}>
                  <option value="monthly">Monthly</option>
                  <option value="quarterly">Quarterly</option>
                  <option value="yearly">Annually</option>
                  <option value="custom">Custom</option>
                  <option value="usage">Usage-based</option>
                </NativeSelect>
              </Field>
              {watch("period") === "custom" && (
                <Field label="Every how many months" htmlFor="s-months" error={errors.customMonths?.message}>
                  <Input id="s-months" inputMode="numeric" placeholder="6" {...register("customMonths")} />
                </Field>
              )}
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Start date" htmlFor="s-start" hint="Optional">
                <Input id="s-start" type="date" {...register("startDate")} />
              </Field>
              <Field label="Next renewal" htmlFor="s-renew" error={errors.renewalDate?.message}>
                <Input id="s-renew" type="date" {...register("renewalDate")} />
              </Field>
              <Field label="Payment status" htmlFor="s-pstatus">
                <NativeSelect id="s-pstatus" {...register("paymentStatus")}>
                  <option value="">Not stated</option>
                  <option value="paid">Paid</option>
                  <option value="unpaid">Unpaid</option>
                  <option value="pending">Pending</option>
                </NativeSelect>
              </Field>
              <Field label="Payment method" htmlFor="s-pmethod" hint="Optional">
                <Input id="s-pmethod" list="s-pmethods" maxLength={40} placeholder="Card" {...register("paymentMethod")} />
                <datalist id="s-pmethods">
                  {["Card", "Bank transfer", "Online", "Cash", "Cheque"].map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </Field>
              <Field label="Associated account" htmlFor="s-account" hint="Optional. The login, card (last 4 digits only) or ledger account." error={errors.associatedAccount?.message}>
                <Input id="s-account" maxLength={160} placeholder="billing@aceva.pk · card ending 4821" {...register("associatedAccount")} />
              </Field>
              <Field label="Remind this many days before" htmlFor="s-alert" error={errors.alertDaysBefore?.message}>
                <Input id="s-alert" inputMode="numeric" placeholder="7" {...register("alertDaysBefore")} />
              </Field>
            </div>
            <div className="grid gap-4 rounded-lg border border-dashed border-border p-3 sm:grid-cols-3">
              <Field label="Usage to track (optional)" htmlFor="s-metric" hint="e.g. Export credits">
                <Input id="s-metric" placeholder="Email sends" {...register("usageMetric")} />
              </Field>
              <Field label="Unit" htmlFor="s-unit">
                <Input id="s-unit" placeholder="credits" {...register("usageUnit")} />
              </Field>
              <Field label="Limit" htmlFor="s-limit" error={errors.usageLimit?.message}>
                <Input id="s-limit" inputMode="decimal" placeholder="1000" className="font-mono" {...register("usageLimit")} />
              </Field>
              <p className="text-[12px] text-muted-foreground sm:col-span-3">Readings are typed in (no provider API is connected). The responsible person is told when usage nears the limit.</p>
            </div>
            <Field label="Description (optional)" htmlFor="s-desc">
              <Textarea id="s-desc" rows={2} maxLength={2000} placeholder="For example: The plan includes 5,000 credits a month." {...register("description")} />
            </Field>
            <Field label="Notes (optional)" htmlFor="s-notes">
              <Textarea id="s-notes" placeholder="For example: Shared by the sales team, 3 seats in use." rows={3} {...register("notes")} />
            </Field>
          </SheetBody>
          <SheetFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending}>
              {sub ? "Save changes" : "Add subscription"}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}

/** Record what was decided before a renewal: renewed, changed or cancelled (plan §18). */
export function RenewalDecisionDialog({ sub, onClose }: { sub: Subscription; onClose: () => void }) {
  const decide = useDecideRenewal();
  const [decision, setDecision] = React.useState<RenewalDecision["decision"]>("renewed");
  const [note, setNote] = React.useState("");
  const [newCost, setNewCost] = React.useState(Number(sub.cost.amount).toFixed(2));
  const costOk = decision !== "changed" || /^\d+(\.\d{1,2})?$/.test(newCost);
  const noteOk = decision !== "cancelled" || note.trim().length > 0;
  const run = async () => {
    try {
      await decide.mutateAsync({ id: sub.id, decision, note: note.trim() || undefined, newCost: decision === "changed" ? newCost : undefined });
      toast.success(`${sub.vendor}: ${decision}`, { description: "Saved in the renewal log." });
      onClose();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't save the decision.");
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Renewal decision · {sub.vendor}</DialogTitle>
          <DialogDescription>
            {sub.plan} · {formatMoney(sub.cost)} · renews {formatDate(sub.renewalDate)}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <SegmentedControl
            value={decision}
            onChange={setDecision}
            ariaLabel="Decision"
            options={[
              { value: "renewed", label: "Renew" },
              { value: "changed", label: "Change plan" },
              { value: "cancelled", label: "Cancel" },
            ]}
          />
          {decision === "changed" && (
            <Field label={`New cost (${sub.cost.currency})`} htmlFor="rd-cost" error={costOk ? undefined : "Enter an amount"}>
              <Input id="rd-cost" inputMode="decimal" placeholder="99" className="font-mono" value={newCost} onChange={(e) => setNewCost(e.target.value)} />
            </Field>
          )}
          {decision === "cancelled" && (
            <p className="rounded-lg border border-warning/40 bg-warning/12 px-3 py-2 text-[12.5px]">
              Make sure nothing depends on it first. For example, cancelling an outreach domain stops its mailboxes.
            </p>
          )}
          <Field label={decision === "cancelled" ? "Why it is cancelled" : "Note (optional)"} htmlFor="rd-note" required={decision === "cancelled"}>
            <Textarea id="rd-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why, and anything to remember next time" />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button onClick={run} disabled={!costOk || !noteOk} loading={decide.isPending} variant={decision === "cancelled" ? "destructive" : "default"}>
            Save decision
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Manual usage reading for providers without an API (plan §18: "entered manually when no API is available"). */
export function UsageReadingDialog({ sub, onClose }: { sub: Subscription; onClose: () => void }) {
  const add = useAddUsageReading();
  const [value, setValue] = React.useState(String(sub.usage?.used ?? ""));
  const [cost, setCost] = React.useState("");
  const ok = /^\d+(\.\d{1,4})?$/.test(value) && (!cost || /^\d+(\.\d{1,2})?$/.test(cost));
  const run = async () => {
    try {
      await add.mutateAsync({ id: sub.id, used: Number(value), estimatedCost: cost || undefined });
      toast.success("Reading saved", { description: `${sub.vendor}: ${formatNumber(Number(value))} ${sub.usage?.unit ?? ""}` });
      onClose();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't save the reading.");
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Add a reading · {sub.vendor}</DialogTitle>
          <DialogDescription>This provider has no usage API, so the value is typed in. Your name is saved with it.</DialogDescription>
        </DialogHeader>
        <Field label={`${sub.usage?.metric ?? "Usage"}${sub.usage?.limit ? ` (limit ${formatNumber(sub.usage.limit)})` : ""}`} htmlFor="ur-val" error={ok || !value ? undefined : "Whole number"}>
          <Input id="ur-val" inputMode="numeric" placeholder="1500" className="font-mono" autoFocus value={value} onChange={(e) => setValue(e.target.value.trim())} />
        </Field>
        <Field label={`Estimated cost so far (${sub.cost.currency}, optional)`} htmlFor="ur-cost" hint="Shown as “Estimated”: the provider gives no exact figure.">
          <Input id="ur-cost" inputMode="decimal" placeholder="25" className="font-mono" value={cost} onChange={(e) => setCost(e.target.value.trim())} />
        </Field>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={run} disabled={!ok} loading={add.isPending}>
            Save reading
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** What a service cost in one month, "Estimated" or actual. The provider's invoice reference is optional. */
export function CostRecordDialog({ sub, onClose }: { sub: Subscription; onClose: () => void }) {
  const save = useSetSubscriptionCost();
  const [month, setMonth] = React.useState(pkCalendarDay().slice(0, 7)); // a billing month is a calendar month
  const [amount, setAmount] = React.useState(Number(sub.cost.amount).toFixed(2));
  const [estimated, setEstimated] = React.useState(true);
  const [reference, setReference] = React.useState("");
  const [paymentStatus, setPaymentStatus] = React.useState<"paid" | "unpaid">("unpaid");
  const ok = /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && /^\d+(\.\d{1,2})?$/.test(amount);
  const run = async () => {
    try {
      await save.mutateAsync({ id: sub.id, input: { month, amount, currency: sub.cost.currency, estimated, reference: reference.trim() || undefined, paymentStatus } });
      toast.success("Cost saved", { description: `${sub.vendor} ${month}: ${formatMoney({ amount, currency: sub.cost.currency })}${estimated ? " (estimated)" : ""}` });
      onClose();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't save the cost.");
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Cost of a month · {sub.vendor}</DialogTitle>
          <DialogDescription>One record per month. Changing it later is saved in the audit log.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Month" htmlFor="cr-month">
              <Input id="cr-month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
            </Field>
            <Field label={`Amount (${sub.cost.currency})`} htmlFor="cr-amount">
              <Input id="cr-amount" inputMode="decimal" placeholder="99" className="font-mono" value={amount} onChange={(e) => setAmount(e.target.value.trim())} />
            </Field>
          </div>
          <Field label="Payment" htmlFor="cr-paid">
            <NativeSelect id="cr-paid" value={paymentStatus} onChange={(e) => setPaymentStatus(e.target.value as "paid" | "unpaid")}>
              <option value="unpaid">Unpaid</option>
              <option value="paid">Paid</option>
            </NativeSelect>
          </Field>
          <label className="flex items-center gap-2.5 text-[13px]">
            <Checkbox checked={estimated} onCheckedChange={(c) => setEstimated(!!c)} /> Estimated (the provider gives no exact figure)
          </label>
          <Field label="Provider invoice reference (optional)" htmlFor="cr-ref" hint="The provider's invoice number, if you have it.">
            <Input id="cr-ref" placeholder="For example: INV-20481" value={reference} onChange={(e) => setReference(e.target.value)} />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={run} disabled={!ok} loading={save.isPending}>
            Save cost
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
