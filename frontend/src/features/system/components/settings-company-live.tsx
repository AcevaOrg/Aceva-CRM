"use client";
/**
 * Company details in LIVE mode (m13). The server keeps them with the billing settings, because they are what is printed
 * on every invoice, so this page and Billing > Settings show the same values. Only the Director changes them
 * (settings.manage), with a reason and the password again; the server checks both.
 */
import * as React from "react";
import { toast } from "sonner";
import { RotateCcw, Save } from "lucide-react";
import { billingSettingsSchema, type BillingSettings } from "@aceva/contracts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/misc";
import { useReason, useStepUp } from "@/components/shared/dialogs";
import { ErrorState } from "@/components/shared/states";
import { useBillingSettings, useSaveBillingSettings } from "@/features/billing/hooks";
import { useCan } from "@/lib/auth/viewer";
import { formatDateTime } from "@/lib/dates";
import { SettingRow } from "./settings-sections-work";

export function LiveCompanySection() {
  // The server shows these only to people who may see billing (the Owner, the Director and Finance).
  const canSee = useCan("billing.view");
  if (!canSee) return <p className="text-[13px] text-muted-foreground">Only the Director and the CEO / Founder / Owner can see the company details.</p>;
  return <CompanyLoader />;
}

function CompanyLoader() {
  const q = useBillingSettings();
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-96 rounded-xl" />;
  return <CompanyForm key={q.data.version} meta={q.data} />;
}

type Meta = { value: BillingSettings; version: number; updatedAt: string | null; updatedByEmpId: string | null };

function CompanyForm({ meta }: { meta: Meta }) {
  const can = useCan("settings.manage");
  const save = useSaveBillingSettings();
  const askReason = useReason();
  const stepUp = useStepUp();
  const saved = meta.value.company;
  const [company, setCompany] = React.useState(saved);
  const set = (key: keyof BillingSettings["company"], value: string) => setCompany((c) => ({ ...c, [key]: value.trim() ? value : null }));

  // The whole billing settings are saved: everything except the company details stays as it was.
  const check = billingSettingsSchema.safeParse({ ...meta.value, company });
  const changed = JSON.stringify(company) !== JSON.stringify(saved);
  const issue = check.success ? null : check.error.issues[0];
  const problem = !changed || !issue ? null : issue.path.join(".") === "company.email" ? "Enter a full email address, or leave it empty." : issue.message;

  const onSave = async () => {
    if (!check.success) return;
    const reason = await askReason({ title: "Save company details", description: "Your reason is kept in the audit log.", confirmLabel: "Save change", minLength: 5 });
    if (!reason) return;
    if (!(await stepUp({ action: "Change the company details" }))) return;
    try {
      await save.mutateAsync({ value: check.data, version: meta.version, reason });
      toast.success("Company details saved", { description: "New invoices show them." });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const field = (key: keyof BillingSettings["company"]) => ({ value: company[key] ?? "", disabled: !can, onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => set(key, e.target.value) });

  return (
    <Card>
      <CardContent className="grid gap-5 pt-5">
        <SettingRow label="Legal name" htmlFor="co-legal" hint="Printed at the top of every invoice.">
          <Input id="co-legal" {...field("legalName")} maxLength={200} placeholder="For example: Example Technologies (Private) Limited" />
        </SettingRow>
        <SettingRow label="Address" htmlFor="co-address">
          <Textarea id="co-address" {...field("address")} maxLength={500} className="min-h-16" placeholder="For example: House 1, Street 2, Karachi, Pakistan" />
        </SettingRow>
        <SettingRow label="Email" htmlFor="co-email" hint="Where clients can reach you.">
          <Input id="co-email" type="email" {...field("email")} maxLength={200} placeholder="accounts@example.com" />
        </SettingRow>
        <SettingRow label="Phone" htmlFor="co-phone">
          <Input id="co-phone" {...field("phone")} maxLength={40} placeholder="+92 21 1234567" />
        </SettingRow>
        <SettingRow label="Tax numbers" htmlFor="co-tax" hint="NTN, STRN or similar.">
          <Input id="co-tax" className="font-mono" {...field("taxNumbers")} maxLength={200} placeholder="NTN 1234567-8" />
        </SettingRow>
        <SettingRow label="How to pay you" htmlFor="co-pay" hint="Your bank details, printed under each invoice.">
          <Textarea id="co-pay" {...field("paymentDetails")} maxLength={1000} className="min-h-20" placeholder="For example: Bank name, account title, IBAN" />
        </SettingRow>
      </CardContent>
      <CardFooter className="flex-wrap justify-between gap-3">
        <span className={problem ? "text-[12.5px] text-danger" : "text-[12px] text-muted-foreground"}>
          {problem ?? (meta.updatedAt ? `Last changed ${formatDateTime(meta.updatedAt)}${meta.updatedByEmpId ? ` by ${meta.updatedByEmpId}` : ""}` : "Not saved yet.")}
        </span>
        {can && (
          <span className="flex gap-2">
            <Button variant="ghost" disabled={!changed} onClick={() => setCompany(saved)}>
              <RotateCcw /> Reset
            </Button>
            <Button disabled={!changed || !check.success} loading={save.isPending} onClick={() => void onSave()}>
              <Save /> Save changes
            </Button>
          </span>
        )}
      </CardFooter>
    </Card>
  );
}
