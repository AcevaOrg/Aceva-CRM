"use client";
/**
 * Alert rules in LIVE mode (m12e), read from and saved to the server (GET/PATCH /settings/alert-rules). When a rule
 * matches, the server records a security alert and emails the Director and the CTO. Only the Director changes the rules,
 * with a reason and the password again, and the CEO / Founder / Owner and the CTO are told about every change.
 */
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { RotateCcw, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Switch } from "@/components/ui/controls";
import { Skeleton } from "@/components/ui/misc";
import { TimeField } from "@/components/ui/time-field";
import { useReason, useStepUp } from "@/components/shared/dialogs";
import { ErrorState } from "@/components/shared/states";
import { ApiError } from "@/lib/api/mock";
import { useCan } from "@/lib/auth/viewer";
import { formatDateTime } from "@/lib/dates";
import { settingsApi } from "../api";
import { systemKeys } from "../hooks";
import type { SettingsRecord } from "../types";
import { NumberInput } from "./settings-kit";
import { SettingRow } from "./settings-sections-work";

const KEY = [...systemKeys.all, "alert-rules-form"] as const;

type Rules = {
  newDevice: boolean;
  newCity: boolean;
  outsideHours: boolean;
  outsideFrom: string;
  outsideTo: string;
  largeExportRows: number;
  salaryViewsPerHour: number;
  financeAttempts: number;
};

export function LiveAlertRulesSection() {
  const q = useQuery({ queryKey: KEY, queryFn: () => settingsApi.get("alert-rules") });
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-96 rounded-xl" />;
  return <AlertsForm key={q.data.version ?? "never-saved"} view={q.data} />;
}

function AlertsForm({ view }: { view: SettingsRecord }) {
  const can = useCan("settings.manage");
  const qc = useQueryClient();
  const askReason = useReason();
  const stepUp = useStepUp();
  const saved = view.values as unknown as Rules;
  const [rules, setRules] = React.useState(saved);
  const [busy, setBusy] = React.useState(false);
  const set = (patch: Partial<Rules>) => setRules((r) => ({ ...r, ...patch }));
  const changed = JSON.stringify(rules) !== JSON.stringify(saved);
  const whole = (n: number) => Number.isInteger(n) && n >= 1;
  const problem = [rules.largeExportRows, rules.salaryViewsPerHour, rules.financeAttempts].every(whole) ? null : "Each number must be 1 or more.";

  const onSave = async () => {
    const reason = await askReason({ title: "Save alert rules", description: "Your reason is kept in the audit log with the old and the new values.", confirmLabel: "Save change", minLength: 5 });
    if (!reason) return;
    if (!(await stepUp({ action: "Change the alert rules" }))) return;
    setBusy(true);
    try {
      // Only what changed is sent; the server keeps the rest.
      const changes = Object.fromEntries(Object.entries(rules).filter(([key, value]) => saved[key as keyof Rules] !== value));
      await settingsApi.save("alert-rules", changes, reason, view.version);
      toast.success("Alert rules saved", { description: "The CEO / Founder / Owner and the CTO are told." });
      await qc.invalidateQueries({ queryKey: systemKeys.all });
    } catch (e) {
      if (e instanceof ApiError && e.code === "version_conflict") {
        // Someone saved after this window was opened: show theirs, so the next save starts from it.
        toast.error("Someone else changed this setting", { duration: 15_000, description: "The latest values are loaded now. Check them, then make your change again." });
        await qc.invalidateQueries({ queryKey: systemKeys.all });
      } else toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardContent className="grid gap-5 pt-5">
        <p className="text-[12.5px] text-muted-foreground">The Director and the CTO get an alert and an email.</p>
        <SettingRow label="Sign-in from a new device">
          <Switch checked={rules.newDevice} disabled={!can} onCheckedChange={(v) => set({ newDevice: v })} aria-label="New device" />
        </SettingRow>
        <SettingRow label="Sign-in from a new city" hint="An approximate city from the internet connection, never GPS.">
          <Switch checked={rules.newCity} disabled={!can} onCheckedChange={(v) => set({ newCity: v })} aria-label="New city" />
        </SettingRow>
        <SettingRow label="Sign-in at unusual hours" hint="Pakistan time. Signing in during your working hours, or an hour either side, never raises this.">
          <div className="flex flex-wrap items-center gap-2">
            <Switch checked={rules.outsideHours} disabled={!can} onCheckedChange={(v) => set({ outsideHours: v })} aria-label="Unusual hours" />
            <TimeField aria-label="From" value={rules.outsideFrom} disabled={!can || !rules.outsideHours} onChange={(outsideFrom) => set({ outsideFrom })} />
            <span className="text-[12px] text-muted-foreground">to</span>
            <TimeField aria-label="To" value={rules.outsideTo} disabled={!can || !rules.outsideHours} onChange={(outsideTo) => set({ outsideTo })} />
          </div>
        </SettingRow>
        <SettingRow label="Large download" htmlFor="al-export" hint="Finance or employee data.">
          <NumberInput id="al-export" value={rules.largeExportRows} onChange={(n) => set({ largeExportRows: n })} min={1} suffix="rows or more" disabled={!can} />
        </SettingRow>
        <SettingRow label="Many salary records opened" htmlFor="al-salary">
          <NumberInput id="al-salary" value={rules.salaryViewsPerHour} onChange={(n) => set({ salaryViewsPerHour: n })} min={1} suffix="in one hour" disabled={!can} />
        </SettingRow>
        <SettingRow label="Blocked tries to open finance pages" htmlFor="al-finance" hint="Within 15 minutes, by someone without access.">
          <NumberInput id="al-finance" value={rules.financeAttempts} onChange={(n) => set({ financeAttempts: n })} min={1} suffix="tries" disabled={!can} />
        </SettingRow>
        <p className="text-[12.5px] text-muted-foreground">An account locked after 5 wrong passwords always raises an alert.</p>
      </CardContent>
      <CardFooter className="flex-wrap justify-between gap-3">
        <span className={problem ? "text-[12.5px] text-danger" : "text-[12px] text-muted-foreground"}>
          {problem ?? (view.updatedAt && !view.isDefault ? `Last changed ${formatDateTime(view.updatedAt)}${view.updatedBy ? ` by ${view.updatedBy}` : ""}` : "These are the standard rules. Never changed.")}
        </span>
        {can && (
          <span className="flex gap-2">
            <Button variant="ghost" disabled={!changed} onClick={() => setRules(saved)}>
              <RotateCcw /> Reset
            </Button>
            <Button disabled={!changed || !!problem} loading={busy} onClick={() => void onSave()}>
              <Save /> Save changes
            </Button>
          </span>
        )}
      </CardFooter>
    </Card>
  );
}
