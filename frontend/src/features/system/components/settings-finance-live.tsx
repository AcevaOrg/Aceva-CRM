"use client";
/**
 * Finance settings in LIVE mode (m9), read from and saved to the server (decision D26): the Director approves every
 * journal entry whatever its amount, so there are no approval tiers. Two amounts remain: the "confirm again" amount (approving
 * an entry above it asks for the password and code again, plan s.16) and the amount above which the Owner is told about an
 * entry (the Owner only views; capital and loan entries are always reported). The month the finance year starts is saved
 * with them (its own Settings page). Every change asks for a reason and for the password (and code) again; the server checks
 * both and keeps the change in the audit log.
 * Only the Director edits (finance.authority_manage); everyone else with finance access sees them read-only.
 * A new database has no finance settings, and the server refuses every entry until they are saved once.
 */
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Save, TriangleAlert } from "lucide-react";
import type { FinanceSettingsView } from "@aceva/contracts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/controls";
import { Skeleton } from "@/components/ui/misc";
import { useReason, useStepUp } from "@/components/shared/dialogs";
import { ErrorState } from "@/components/shared/states";
import { http } from "@/lib/api/http";
import { ApiError } from "@/lib/api/mock";
import { useCan } from "@/lib/auth/viewer";
import { pkCalendarDay } from "@/lib/dates";
import { formatMoneyCompact } from "@/lib/format";
import { financeYearRange } from "../settings-forms";
import { NumberInput } from "./settings-kit";
import { SettingRow } from "./settings-sections-work";

const KEY = ["m9-settings"] as const;
/** Shown, and saved with the rest, only until the Director saves for the first time. */
const FIRST_VALUES: FinanceSettingsView = { stepUpAbove: "50000", ownerNotifyAbove: "500000", financeYearStartMonth: 7 };
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

type Loaded = { saved: boolean; values: FinanceSettingsView };

function useFinanceSettings() {
  return useQuery({
    queryKey: [...KEY, "finance"],
    queryFn: async (): Promise<Loaded> => {
      try {
        return { saved: true, values: await http.get<FinanceSettingsView>("/settings/finance") };
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return { saved: false, values: FIRST_VALUES };
        throw e;
      }
    },
  });
}

function useSaveFinanceSettings() {
  const qc = useQueryClient();
  const askReason = useReason();
  const stepUp = useStepUp();
  return async (title: string, values: FinanceSettingsView) => {
    const reason = await askReason({ title, description: "These settings protect the ledger. Your reason is kept in the audit log.", confirmLabel: "Continue", minLength: 5 });
    if (!reason) return;
    if (!(await stepUp({ action: title, detail: "Finance settings need your password (and code) again." }))) return;
    try {
      await http.put("/settings/finance", { reason, ...values });
      toast.success("Saved", { description: "Logged in the audit trail." });
      await qc.invalidateQueries({ queryKey: KEY });
      await qc.invalidateQueries({ queryKey: ["ledger"] });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
}

function NotSavedYet() {
  return (
    <p className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/12 px-3 py-2 text-[12.5px]">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
      Not saved yet. Until the Director saves these once, no accounting entry can be sent for approval (bills, payments, payroll or daily expenses).
    </p>
  );
}

/* ---------------- Approval rules ---------------- */

export function LiveApprovalLimitsSection() {
  const finance = useFinanceSettings();
  if (finance.isError) return <ErrorState error={finance.error} onRetry={() => finance.refetch()} />;
  if (!finance.data) return <Skeleton className="h-60 rounded-xl" />;
  return <ApprovalForm key={JSON.stringify(finance.data)} {...finance.data} />;
}

function ApprovalForm({ saved, values }: Loaded) {
  const can = useCan("finance.authority_manage"); // decision D26: the Director only; the server checks it too
  const write = useSaveFinanceSettings();
  const [stepUpAbove, setStepUpAbove] = React.useState(() => Number(values.stepUpAbove));
  const [ownerNotifyAbove, setOwnerNotifyAbove] = React.useState(() => Number(values.ownerNotifyAbove));

  const valid = stepUpAbove >= 0 && ownerNotifyAbove >= 0;
  const changed = !saved || stepUpAbove !== Number(values.stepUpAbove) || ownerNotifyAbove !== Number(values.ownerNotifyAbove);
  const now = (amount: string) => `${saved ? "Now" : "Suggested:"} ${formatMoneyCompact(Number(amount))}.`;

  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        {!saved && <NotSavedYet />}
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="rounded-xl border border-border bg-muted/40 p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Level 2</p>
            <p className="mt-1 font-semibold">Director</p>
            <p className="text-[12.5px] text-muted-foreground">Approves every journal entry, whatever its amount, including capital and loan entries.</p>
          </div>
          <div className="rounded-xl border border-border bg-muted/40 p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Level 1</p>
            <p className="mt-1 font-semibold">CEO / Founder / Owner</p>
            <p className="text-[12.5px] text-muted-foreground">Only views. Approves just the entries the Director made, and is told about large and capital or loan entries.</p>
          </div>
        </div>
        <SettingRow label="Director approves above" hint={`A journal entry above this amount goes to the Director; up to it the Finance Manager finalizes it. Approving one above it also asks for the password (and code) again. ${now(values.stepUpAbove)}`}>
          <NumberInput value={stepUpAbove} onChange={setStepUpAbove} suffix="PKR" step={10000} disabled={!can} />
        </SettingRow>
        <SettingRow label="Tell the Owner above" hint={`An entry above this amount is reported to the Owner (view only; it does not wait for the Owner). ${now(values.ownerNotifyAbove)}`}>
          <NumberInput value={ownerNotifyAbove} onChange={setOwnerNotifyAbove} suffix="PKR" step={50000} disabled={!can} />
        </SettingRow>
        <p className="text-[12.5px] text-muted-foreground">Nobody approves their own entry. An entry the Director made goes one level up, to the Owner.</p>
        {!valid && <p className="text-[12.5px] text-danger">Each amount must be zero or more.</p>}
      </CardContent>
      {can && (
        <CardFooter className="justify-end">
          <Button onClick={() => write("Change finance approval settings", { ...values, stepUpAbove: String(stepUpAbove), ownerNotifyAbove: String(ownerNotifyAbove) })} disabled={!valid || !changed}>
            <Save /> Save changes
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}

/* ---------------- Finance year ---------------- */

export function LiveFinanceYearSection() {
  const finance = useFinanceSettings();
  if (finance.isError) return <ErrorState error={finance.error} onRetry={() => finance.refetch()} />;
  if (!finance.data) return <Skeleton className="h-60 rounded-xl" />;
  return <YearForm key={JSON.stringify(finance.data)} {...finance.data} />;
}

function YearForm({ saved, values }: Loaded) {
  const can = useCan("finance.authority_manage");
  const write = useSaveFinanceSettings();
  const [month, setMonth] = React.useState(values.financeYearStartMonth);

  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        {!saved && <NotSavedYet />}
        <SettingRow label="Finance year starts" htmlFor="fy-month" hint="Pakistan's normal tax year runs from 1 July to 30 June. The accountant confirms.">
          <NativeSelect id="fy-month" value={String(month)} disabled={!can} onChange={(e) => setMonth(Number(e.target.value))}>
            {MONTHS.map((m, i) => (
              <option key={m} value={i + 1}>
                1 {m}
              </option>
            ))}
          </NativeSelect>
        </SettingRow>
        <SettingRow label="Current finance year">
          <p className="text-[13px] font-medium">{financeYearRange(month, pkCalendarDay())}</p>
        </SettingRow>
        {!saved && (
          <p className="text-[12.5px] text-muted-foreground">
            Saving also sets the two approval amounts: the Director approves journal entries above {formatMoneyCompact(Number(values.stepUpAbove))}, and the Owner is told above {formatMoneyCompact(Number(values.ownerNotifyAbove))}. You can change them under Approval rules.
          </p>
        )}
      </CardContent>
      {can && (
        <CardFooter className="justify-end">
          <Button onClick={() => write("Change the finance year", { ...values, financeYearStartMonth: month })} disabled={saved && month === values.financeYearStartMonth}>
            <Save /> Save changes
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}
