"use client";
/**
 * Alert rules in LIVE mode (m4), read from and saved to the server (GET/PUT /settings/modules/alert_rules). When a rule
 * matches, the server records a security alert and emails the Director and the CTO. Only the Director changes the rules,
 * with a reason and the password again.
 */
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { RotateCcw, Save } from "lucide-react";
import type { ModuleSettingsView } from "@aceva/contracts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Switch } from "@/components/ui/controls";
import { Skeleton } from "@/components/ui/misc";
import { TimeField } from "@/components/ui/time-field";
import { useReason, useStepUp } from "@/components/shared/dialogs";
import { ErrorState } from "@/components/shared/states";
import { http } from "@/lib/api/http";
import { useCan } from "@/lib/auth/viewer";
import { formatDateTime } from "@/lib/dates";
import { NumberInput } from "./settings-kit";
import { SettingRow } from "./settings-sections-work";

const KEY = ["m4-alert-rules"] as const;
const PATH = "/settings/modules/alert_rules";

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
  const q = useQuery({ queryKey: KEY, queryFn: () => http.get<ModuleSettingsView>(PATH) });
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-96 rounded-xl" />;
  return <AlertsForm key={q.data.version} view={q.data} />;
}

function AlertsForm({ view }: { view: ModuleSettingsView }) {
  const can = useCan("settings.manage");
  const qc = useQueryClient();
  const askReason = useReason();
  const stepUp = useStepUp();
  const saved = view.value as unknown as Rules;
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
      await http.put<ModuleSettingsView>(PATH, { value: rules, version: view.version, reason });
      toast.success("Alert rules saved", { description: "Logged in the audit trail." });
      await qc.invalidateQueries({ queryKey: KEY });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardContent className="grid gap-5 pt-5">
        <p className="text-[12.5px] text-muted-foreground">When one of these happens, the Director and the CTO get an alert and an email.</p>
        <SettingRow label="Sign-in from a new device">
          <Switch checked={rules.newDevice} disabled={!can} onCheckedChange={(v) => set({ newDevice: v })} aria-label="New device" />
        </SettingRow>
        <SettingRow label="Sign-in from a new city" hint="An approximate city from the internet connection, never GPS.">
          <Switch checked={rules.newCity} disabled={!can} onCheckedChange={(v) => set({ newCity: v })} aria-label="New city" />
        </SettingRow>
        <SettingRow label="Sign-in at unusual hours" hint="Pakistan time.">
          <div className="flex flex-wrap items-center gap-2">
            <Switch checked={rules.outsideHours} disabled={!can} onCheckedChange={(v) => set({ outsideHours: v })} aria-label="Unusual hours" />
            <TimeField aria-label="From" value={rules.outsideFrom} disabled={!can || !rules.outsideHours} onChange={(outsideFrom) => set({ outsideFrom })} />
            <span className="text-[12px] text-muted-foreground">to</span>
            <TimeField aria-label="To" value={rules.outsideTo} disabled={!can || !rules.outsideHours} onChange={(outsideTo) => set({ outsideTo })} />
          </div>
        </SettingRow>
        <SettingRow label="Large download" htmlFor="al-export" hint="Finance or employee data downloaded in one go.">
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
          {problem ?? (view.updatedAt ? `Last changed ${formatDateTime(view.updatedAt)}${view.updatedByEmpId ? ` by ${view.updatedByEmpId}` : ""}` : "These are the standard rules. Never changed.")}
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
