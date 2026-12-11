"use client";
/** Settings sections: finance, security, alerts, retention, sales, links (backups are in settings-backups.tsx). */
import * as React from "react";
import Link from "next/link";
import { ArrowRight, Info, ListTree, Plug, Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { NativeSelect, Switch } from "@/components/ui/controls";
import { Input } from "@/components/ui/input";
import { TimeField } from "@/components/ui/time-field";
import { EmpChip } from "@/components/shared/emp-chip";
import { useViewer } from "@/lib/auth/viewer";
import { formatDate } from "@/lib/dates";
import { formatMoneyCompact } from "@/lib/format";
import type { TaxSlab } from "@/features/payroll/types";
import { live12 } from "../live";
import { ALERT_LIMITS, alertRulesProblem, RETENTION_FLOORS, RETENTION_MAX_YEARS, retentionProblem } from "../live-map";
import { ChipsEditor, NumberInput, SettingsSection } from "./settings-kit";
import { SettingRow } from "./settings-sections-work";
import { LiveCurrenciesSection } from "./settings-currencies-live";
import { LiveApprovalLimitsSection, LiveFinanceYearSection } from "./settings-finance-live";
import { LiveTaxSlabsSection } from "./settings-tax-live";
import { LiveAlertRulesSection } from "./settings-alerts-live";
import { LiveRetentionSection, LiveSecuritySection } from "./settings-records-live";
import { DeferredSalesSection, TaxSlabTable } from "./settings-linked-live";
import { LiveSalesSettingsSection } from "./settings-sales-live";
import { isLive } from "@/lib/api/http";

/** The finance panels read and save through Module 9 when it is live, or with m12e. */
const liveFinance = () => isLive("m9") || live12("e");

/* ---------------- Approval limits ★ ---------------- */

/**
 * Journal entry approval (plan §13): Finance makes entries and the Director approves every one, any amount.
 * There is no CEO tier: the CEO / Founder / Owner is only notified (view only) of entries above ceoNotifiedAbove
 * and, when the switch is on, of every capital and loan entry. Maker-checker always applies.
 */
type Limits = { ceoNotifiedAbove: number; capitalAndLoansNotifyCeo: boolean; blockIfDirectorMade: boolean };

export function ApprovalLimitsSection() {
  // Live (m9 or m12e): the approval rules from the server (D26: the Director approves any amount). The demo below runs without the backend.
  if (liveFinance()) return <LiveApprovalLimitsSection />;
  return (
    <SettingsSection<Limits> section="approval-limits">
      {(d, set, can) => (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            {[
              { tag: "Approves", who: "Director", range: "Every journal entry Finance makes, any amount." },
              {
                tag: "Notified · view only",
                who: "CEO / Founder / Owner",
                range: `Entries above ${formatMoneyCompact(d.ceoNotifiedAbove)}${d.capitalAndLoansNotifyCeo ? " and every capital or loan entry" : ""}. Approves nothing.`,
              },
            ].map((t) => (
              <div key={t.who} className="rounded-xl border border-border bg-muted/40 p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{t.tag}</p>
                <p className="mt-1 font-semibold">{t.who}</p>
                <p className="text-[12.5px] text-muted-foreground">{t.range}</p>
              </div>
            ))}
          </div>
          <SettingRow label="Notify the CEO / Founder / Owner above" hint="Entries above this amount (PKR) are flagged “CEO / Founder / Owner notified”. The Director still approves them.">
            <NumberInput value={d.ceoNotifiedAbove} onChange={(n) => set({ ceoNotifiedAbove: n })} suffix="PKR" step={10000} disabled={!can} />
          </SettingRow>
          <SettingRow label="Notify the CEO / Founder / Owner of capital and loan entries" hint="Regardless of amount (plan §13). View only; the Director approves.">
            <Switch checked={d.capitalAndLoansNotifyCeo} disabled={!can} onCheckedChange={(v) => set({ capitalAndLoansNotifyCeo: v })} aria-label="Notify the CEO / Founder / Owner of capital and loan entries" />
          </SettingRow>
          <SettingRow
            label="Block entries the Director made"
            hint="Maker-checker: nobody approves their own entry. Finance makes entries and the Director approves them. The Director doesn't make entries; if one is made, nobody else can approve it, so it is blocked. This rule can't be turned off."
          >
            <Switch checked disabled aria-label="Block entries the Director made" />
          </SettingRow>
          {d.ceoNotifiedAbove <= 0 && <p className="text-[12.5px] text-danger">The notification amount must be more than zero.</p>}
        </>
      )}
    </SettingsSection>
  );
}

/* ---------------- Currencies ---------------- */

type Currencies = { base: string; secondary: string; revalueAtMonthEnd: boolean; rates: { date: string; rate: number; by: string }[] };

export function CurrenciesSection() {
  return isLive("m9") ? <LiveCurrenciesSection /> : <MockCurrenciesSection />;
}

function MockCurrenciesSection() {
  const [rate, setRate] = React.useState("");
  const me = useViewer()?.employee.empId ?? "";
  return (
    <SettingsSection<Currencies> section="currencies">
      {(d, set, can) => (
        <>
          <SettingRow label="Main currency" hint="All statements are kept in PKR.">
            <Badge tone="finance" className="text-[13px]">PKR · Pakistani rupee</Badge>
          </SettingRow>
          <SettingRow label="Second currency" hint="Each USD entry saves the rate used.">
            <Badge tone="neutral" className="text-[13px]">USD · US dollar</Badge>
          </SettingRow>
          <SettingRow label="Revalue USD balances at month end" hint="The gain or loss is posted during month close.">
            <Switch checked={d.revalueAtMonthEnd} disabled={!can} onCheckedChange={(v) => set({ revalueAtMonthEnd: v })} aria-label="Revalue at month end" />
          </SettingRow>
          <div className="grid gap-2">
            <p className="text-[13px] font-medium">USD → PKR rates</p>
            <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border text-[13px]">
              {d.rates.map((r, i) => (
                <li key={r.date + i} className="flex items-center justify-between gap-3 px-4 py-2">
                  <span className="w-32 text-muted-foreground">{formatDate(r.date)}</span>
                  <span className="font-mono font-semibold tabular">1 USD = {r.rate.toFixed(2)} PKR</span>
                  <EmpChip empId={r.by} size="sm" showId={false} />
                  {i === 0 && <Badge tone="success">Current</Badge>}
                </li>
              ))}
            </ul>
            {can && (
              <div className="flex max-w-md gap-2">
                <Input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value.replace(/[^\d.]/g, ""))} placeholder="281.50" className="font-mono" aria-label="New USD rate" />
                <Button
                  variant="outline"
                  disabled={!Number(rate)}
                  onClick={() => {
                    set({ rates: [{ date: new Date().toISOString().slice(0, 10), rate: Number(rate), by: me }, ...d.rates] });
                    setRate("");
                  }}
                >
                  <Plus /> Add today&apos;s rate
                </Button>
              </div>
            )}
          </div>
        </>
      )}
    </SettingsSection>
  );
}

/* ---------------- Finance year ---------------- */

type FinanceYear = { startMonth: string; startDay: string; currentLabel: string; reportingFramework: string };
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function FinanceYearSection() {
  return isLive("m9") ? <LiveFinanceYearSection /> : <MockFinanceYearSection />;
}

function MockFinanceYearSection() {
  return (
    <SettingsSection<FinanceYear> section="finance-year">
      {(d, set, can) => (
        <>
          <SettingRow label="Finance year starts" hint="Pakistan's normal tax year runs from 1 July to 30 June. The accountant confirms.">
            <NativeSelect value={d.startMonth} disabled={!can} onChange={(e) => set({ startMonth: e.target.value })} aria-label="Start month">
              {MONTHS.map((m, i) => (
                <option key={m} value={String(i + 1).padStart(2, "0")}>
                  1 {m}
                </option>
              ))}
            </NativeSelect>
          </SettingRow>
          <SettingRow label="Current finance year">
            <p className="text-[13px] font-medium">{d.currentLabel}</p>
          </SettingRow>
          <SettingRow label="Statement layout" hint="So the PDFs match what the auditor expects.">
            <Input value={d.reportingFramework} disabled={!can} onChange={(e) => set({ reportingFramework: e.target.value })} placeholder="For example: IFRS for SMEs" aria-label="Reporting framework" />
          </SettingRow>
        </>
      )}
    </SettingsSection>
  );
}

/* ---------------- Tax slabs ---------------- */

export function TaxSlabsSection() {
  return isLive("m8") ? <LiveTaxSlabsSection /> : <MockTaxSlabsSection />;
}

function MockTaxSlabsSection() {
  return (
    <SettingsSection<{ slabs: TaxSlab[] }> section="tax-slabs">
      {(d, set, can) => (
        <>
          <TaxSlabTable slabs={d.slabs} onChange={(slabs) => set({ slabs })} disabled={!can} />
          <p className="text-[12px] text-muted-foreground">Payroll uses these slabs from the next calculation. Approved runs keep the tax they were approved with.</p>
        </>
      )}
    </SettingsSection>
  );
}

/* ---------------- Security ★ ---------------- */

type Security = { minLength: number; historyCount: number; lockoutAttempts: number; idleMinutes: number; financeIdleMinutes: number; maxSessionHours: number; resetLinkMinutes: number; twoFactorFor: string; rememberMeForFinance: boolean; officeOnlyFinance: boolean };

export function SecuritySection() {
  return isLive("m2") ? <LiveSecuritySection /> : <MockSecuritySection />;
}

function MockSecuritySection() {
  return (
    <SettingsSection<Security> section="security">
      {(d, set, can) => (
        <>
          <SettingRow label="Password" hint="Minimum length and how many old passwords can't be reused.">
            <div className="grid grid-cols-2 gap-2">
              <NumberInput value={d.minLength} onChange={(n) => set({ minLength: Math.max(10, n) })} min={10} suffix="characters" disabled={!can} />
              <NumberInput value={d.historyCount} onChange={(n) => set({ historyCount: n })} suffix="remembered" disabled={!can} />
            </div>
          </SettingRow>
          <SettingRow label="Lock the account after" hint="The person's manager or the Director (HR duty) unlocks it.">
            <NumberInput value={d.lockoutAttempts} onChange={(n) => set({ lockoutAttempts: n })} suffix="wrong passwords" disabled={!can} />
          </SettingRow>
          <SettingRow label="Sign out after no activity" hint="Finance screens use the shorter limit.">
            <div className="grid grid-cols-2 gap-2">
              <NumberInput value={d.idleMinutes} onChange={(n) => set({ idleMinutes: n })} suffix="min" disabled={!can} />
              <NumberInput value={d.financeIdleMinutes} onChange={(n) => set({ financeIdleMinutes: n })} suffix="min finance" disabled={!can} />
            </div>
          </SettingRow>
          <SettingRow label="Maximum session" hint="Signed out after this time in any case.">
            <NumberInput value={d.maxSessionHours} onChange={(n) => set({ maxSessionHours: n })} suffix="hours" disabled={!can} />
          </SettingRow>
          <SettingRow label="Password reset link valid for">
            <NumberInput value={d.resetLinkMinutes} onChange={(n) => set({ resetLinkMinutes: n })} suffix="min" disabled={!can} />
          </SettingRow>
          <SettingRow label="Two-step login required for" hint="Finance access always requires it (plan §16), so Finance is always included.">
            <NativeSelect value={d.twoFactorFor} disabled={!can} onChange={(e) => set({ twoFactorFor: e.target.value })} aria-label="Two-step login required for">
              <option value="levels_1_3_and_finance">CEO / Founder / Owner, Director, CTO and Finance</option>
              <option value="levels_1_4_and_finance">CEO / Founder / Owner, Director, CTO, Finance and Sales</option>
              <option value="everyone">Everyone (adds Development)</option>
            </NativeSelect>
          </SettingRow>
          <SettingRow label="“Remember me” for finance users" hint="Off by plan §6.">
            <Switch checked={d.rememberMeForFinance} disabled aria-label="Remember me for finance users" />
          </SettingRow>
          <SettingRow label="Finance screens from office network only" hint="The Director decides. Remote finance work needs an approved device.">
            <Switch checked={d.officeOnlyFinance} disabled={!can} onCheckedChange={(v) => set({ officeOnlyFinance: v })} aria-label="Finance from office network only" />
          </SettingRow>
        </>
      )}
    </SettingsSection>
  );
}

/* ---------------- Alert rules ---------------- */

type Alerts = { newDevice: boolean; newCity: boolean; outsideHours: boolean; outsideFrom: string; outsideTo: string; largeExportRows: number; salaryViewsPerHour: number; financeAttempts: number };

export function AlertRulesSection() {
  return live12("e") ? <LiveAlertRulesSection /> : <MockAlertRulesSection />;
}

function MockAlertRulesSection() {
  return (
    <SettingsSection<Alerts> section="alert-rules" invalid={live12("e") ? alertRulesProblem : undefined}>
      {(d, set, can) => (
        <>
          <SettingRow label="Login from a new device" hint="Alert the CEO / Founder / Owner, the Director and the CTO.">
            <Switch checked={d.newDevice} disabled={!can} onCheckedChange={(v) => set({ newDevice: v })} aria-label="New device" />
          </SettingRow>
          <SettingRow label="Login from a new city" hint="Approximate city from the network, never GPS.">
            <Switch checked={d.newCity} disabled={!can} onCheckedChange={(v) => set({ newCity: v })} aria-label="New city" />
          </SettingRow>
          <SettingRow label="Login outside working hours">
            <div className="flex flex-wrap items-center gap-2">
              <Switch checked={d.outsideHours} disabled={!can} onCheckedChange={(v) => set({ outsideHours: v })} aria-label="Outside working hours" />
              <TimeField aria-label="From" value={d.outsideFrom} disabled={!can || !d.outsideHours} onChange={(outsideFrom) => set({ outsideFrom })} />
              <span className="text-[12px] text-muted-foreground">to</span>
              <TimeField aria-label="To" value={d.outsideTo} disabled={!can || !d.outsideHours} onChange={(outsideTo) => set({ outsideTo })} />
            </div>
          </SettingRow>
          <SettingRow label="Large export" hint="Finance or employee data.">
            <NumberInput value={d.largeExportRows} onChange={(n) => set({ largeExportRows: n })} {...ALERT_LIMITS.largeExportRows} suffix="rows or more" disabled={!can} />
          </SettingRow>
          <SettingRow label="Many salary records opened">
            <NumberInput value={d.salaryViewsPerHour} onChange={(n) => set({ salaryViewsPerHour: n })} {...ALERT_LIMITS.salaryViewsPerHour} suffix="in one hour" disabled={!can} />
          </SettingRow>
          <SettingRow label="Repeated blocked finance attempts">
            <NumberInput value={d.financeAttempts} onChange={(n) => set({ financeAttempts: n })} {...ALERT_LIMITS.financeAttempts} suffix="attempts" disabled={!can} />
          </SettingRow>
        </>
      )}
    </SettingsSection>
  );
}

/* ---------------- Retention ---------------- */

type Retention = { sessionsYears: number; actionsYears: number; financeYears: number; rawSyncDays: number; inactiveLeadsMonths: number; messagesMonths: number; filesMonths: number };

export function RetentionSection() {
  return (
    <div className="grid gap-5">
      <PlanRetentionSection />
      {/* Messages and shared files have their own periods, which the server applies. */}
      {isLive("m14") && <LiveRetentionSection />}
    </div>
  );
}

function PlanRetentionSection() {
  // Live (m12e) the server stores the three plan times only (messaging and sales keep their own rules in their modules).
  const live = live12("e");
  return (
    <SettingsSection<Retention> section="retention" invalid={live ? retentionProblem : undefined}>
      {(d, set, can) => (
        <>
          <p className="flex items-start gap-2 rounded-lg border border-info/30 bg-info/10 px-3 py-2 text-[12.5px]">
            <Info className="mt-0.5 size-4 shrink-0 text-info" />
            No automatic deletion yet: these are the times the company keeps records. Nothing deletes them today, and the audit log is never deleted.
            Backups keep 30 daily and 12 monthly copies; keeping an archive for longer is a deployment decision.
          </p>
          <SettingRow label="Session and screen records" hint={`At least ${RETENTION_FLOORS.sessionsYears} year (the plan's minimum).`}>
            <NumberInput value={d.sessionsYears} onChange={(n) => set({ sessionsYears: n })} min={RETENTION_FLOORS.sessionsYears} max={RETENTION_MAX_YEARS} suffix="years" disabled={!can} label="Session and screen records (years)" />
          </SettingRow>
          <SettingRow label="Action records" hint={`At least ${RETENTION_FLOORS.actionsYears} years (the plan's minimum).`}>
            <NumberInput value={d.actionsYears} onChange={(n) => set({ actionsYears: n })} min={RETENTION_FLOORS.actionsYears} max={RETENTION_MAX_YEARS} suffix="years" disabled={!can} label="Action records (years)" />
          </SettingRow>
          <SettingRow label="Finance records and anything linked to them" hint="Companies Act 2017 s.220: at least ten financial years. Can't go lower.">
            <NumberInput
              value={d.financeYears}
              // the demo clamps; live, the screen says why and the server refuses a shorter time
              onChange={(n) => set({ financeYears: live ? n : Math.max(RETENTION_FLOORS.financeYears, n) })}
              min={RETENTION_FLOORS.financeYears}
              max={RETENTION_MAX_YEARS}
              suffix="years"
              disabled={!can}
              label="Finance records (years)"
            />
          </SettingRow>
          {!live && (
            <>
              <SettingRow label="Raw sales-tool answers" hint="Kept only to help fix sync problems.">
                <NumberInput value={d.rawSyncDays} onChange={(n) => set({ rawSyncDays: n })} suffix="days" disabled={!can} />
              </SettingRow>
              <SettingRow label="Archive leads with no activity after" hint="Contact details are removed when archived.">
                <NumberInput value={d.inactiveLeadsMonths} onChange={(n) => set({ inactiveLeadsMonths: n })} suffix="months" disabled={!can} />
              </SettingRow>
              <SettingRow label="Messages and shared files" hint="The Director confirms before launch (spec §14).">
                <div className="grid grid-cols-2 gap-2">
                  <NumberInput value={d.messagesMonths} onChange={(n) => set({ messagesMonths: n })} suffix="months msgs" disabled={!can} />
                  <NumberInput value={d.filesMonths} onChange={(n) => set({ filesMonths: n })} suffix="months files" disabled={!can} />
                </div>
              </SettingRow>
            </>
          )}
        </>
      )}
    </SettingsSection>
  );
}

/* ---------------- Sales rules ---------------- */

type Sales = { dailyLeads: number; dailyEmailsChecked: number; dailyEmailsSent: number; dailyFollowUps: number; monthlyMeetings: number; monthlyProposals: number; stages: string[]; lostReasons: string[]; commissionPct: number; commissionBasis: string; recontactMonths: number };

export function SalesRulesSection() {
  // Live (m15): the sales settings the server keeps (lost reasons, re-contact period, shared domains).
  if (isLive("m15")) return <LiveSalesSettingsSection />;
  // Live settings (m12e) without Module 15: the Sales module owns these and is not switched on.
  if (live12("e")) return <DeferredSalesSection />;
  // The old demo: only without the backend.
  return (
    <SettingsSection<Sales> section="sales">
      {(d, set, can) => (
        <>
          <SettingRow label="Default daily targets" hint="The Director (sales manager) can change them per person.">
            <div className="grid grid-cols-2 gap-2">
              <NumberInput value={d.dailyLeads} onChange={(n) => set({ dailyLeads: n })} suffix="leads" disabled={!can} />
              <NumberInput value={d.dailyEmailsChecked} onChange={(n) => set({ dailyEmailsChecked: n })} suffix="checked" disabled={!can} />
              <NumberInput value={d.dailyEmailsSent} onChange={(n) => set({ dailyEmailsSent: n })} suffix="sent" disabled={!can} />
              <NumberInput value={d.dailyFollowUps} onChange={(n) => set({ dailyFollowUps: n })} suffix="follow-ups" disabled={!can} />
            </div>
          </SettingRow>
          <SettingRow label="Default monthly targets">
            <div className="grid grid-cols-2 gap-2">
              <NumberInput value={d.monthlyMeetings} onChange={(n) => set({ monthlyMeetings: n })} suffix="meetings" disabled={!can} />
              <NumberInput value={d.monthlyProposals} onChange={(n) => set({ monthlyProposals: n })} suffix="proposals" disabled={!can} />
            </div>
          </SettingRow>
          <SettingRow label="Deal stages" hint="In pipeline order. Won and Lost must stay.">
            <ChipsEditor value={d.stages} onChange={(v) => set({ stages: v.includes("Won") && v.includes("Lost") ? v : d.stages })} disabled={!can} ordered placeholder="Add a stage" />
          </SettingRow>
          <SettingRow label="Lost reasons" hint="Required when a deal moves to Lost.">
            <ChipsEditor value={d.lostReasons} onChange={(v) => set({ lostReasons: v })} disabled={!can} placeholder="Add a reason" />
          </SettingRow>
          <SettingRow label="Commission" hint="Calculated when the client's first invoice is paid, approved by the Director, then sent to payroll.">
            <div className="grid grid-cols-[120px_1fr] gap-2">
              <NumberInput value={d.commissionPct} onChange={(n) => set({ commissionPct: n })} suffix="%" step={0.5} disabled={!can} />
              <NativeSelect value={d.commissionBasis} disabled={!can} onChange={(e) => set({ commissionBasis: e.target.value })} aria-label="Commission basis">
                <option value="first_payment">of the client&apos;s first payment</option>
                <option value="deal_value">of the won deal value</option>
              </NativeSelect>
            </div>
          </SettingRow>
          <SettingRow label="Lost leads can be contacted again after">
            <NumberInput value={d.recontactMonths} onChange={(n) => set({ recontactMonths: n })} suffix="months" disabled={!can} />
          </SettingRow>
        </>
      )}
    </SettingsSection>
  );
}

/* ---------------- Link sections ---------------- */

export function LinkSection({ icon, title, body, href, cta }: { icon: React.ReactNode; title: string; body: string; href: string; cta: string }) {
  return (
    <Card>
      <CardContent className="flex flex-wrap items-center gap-4 pt-5">
        <span className="grid size-12 place-content-center rounded-2xl bg-muted text-muted-foreground [&_svg]:size-5">{icon}</span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{title}</p>
          <p className="text-[13px] text-muted-foreground">{body}</p>
        </div>
        <Button asChild variant="outline">
          <Link href={href}>
            {cta} <ArrowRight />
          </Link>
        </Button>
      </CardContent>
    </Card>
  );
}

export const ChartOfAccountsLink = () => (
  <LinkSection
    icon={<ListTree />}
    title="Chart of accounts"
    body="Five groups with number codes: 1000 assets, 2000 liabilities, 3000 equity, 4000 income, 5000 expenses. The accountant signs it off before go-live."
    href="/finance/accounts"
    cta="Open accounts"
  />
);

export const SalesToolsLink = () => (
  <LinkSection
    icon={<Plug />}
    title="Sales tool connections"
    body="Apollo, MillionVerifier, outreach mailboxes and Salesforce. Only the CTO or the Director add or change a connection, after typing their password again. The CEO / Founder / Owner can view them."
    href="/integrations"
    cta="Open integrations"
  />
);

