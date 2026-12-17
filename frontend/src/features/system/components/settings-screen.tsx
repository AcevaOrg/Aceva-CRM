"use client";
import * as React from "react";
import { Info, Star } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { NativeSelect } from "@/components/ui/controls";
import { RequireAccess } from "@/components/shared/can";
import { useUrlState } from "@/hooks/use-url-state";
import { isLive } from "@/lib/api/http";
import { useViewer } from "@/lib/auth/viewer";
import { cn } from "@/lib/utils";
import { live12 } from "../live";
import { isStoredSettingsSection } from "../live-map";
import { canViewSection, SECTIONS, sectionMeta, type SectionMeta } from "../logic";
import type { SettingsSectionKey } from "../types";
import { BackupsSection } from "./settings-backups";
import { AccountRolesSection } from "./settings-roles-live";
import { ProtectedBadge, RecentChanges, useSectionAccess } from "./settings-kit";
import {
  AlertRulesSection, ApprovalLimitsSection, ChartOfAccountsLink, CurrenciesSection, FinanceYearSection, RetentionSection,
  SalesRulesSection, SalesToolsLink, SecuritySection, TaxSlabsSection,
} from "./settings-sections-control";
import { CompanySection, HolidaysSection, LeaveTypesSection, ScheduleSection, ScoreWeightsSection, TaskSizesSection } from "./settings-sections-work";

/** Sections with no change history on the server. */
const NO_HISTORY: SettingsSectionKey[] = ["security", "sales", "sales-tools"];

/** A star = the Director only, with "confirm again". Live, the password and session rules are read only for everybody, so no star. */
const isStarred = (s: SectionMeta) => !!s.protected && !(live12("e") && s.key === "security");

const PANELS: Record<SettingsSectionKey, React.ComponentType> = {
  company: CompanySection,
  schedule: ScheduleSection,
  holidays: HolidaysSection,
  "leave-types": LeaveTypesSection,
  "task-sizes": TaskSizesSection,
  "score-weights": ScoreWeightsSection,
  "approval-limits": ApprovalLimitsSection,
  currencies: CurrenciesSection,
  "finance-year": FinanceYearSection,
  "chart-of-accounts": ChartOfAccountsLink,
  "account-roles": AccountRolesSection,
  "tax-slabs": TaxSlabsSection,
  security: SecuritySection,
  "alert-rules": AlertRulesSection,
  retention: RetentionSection,
  backups: BackupsSection,
  sales: SalesRulesSection,
  "sales-tools": SalesToolsLink,
};

export function SettingsScreen() {
  return (
    <RequireAccess permission="settings.view">
      <SettingsInner />
    </RequireAccess>
  );
}

function SettingsInner() {
  const viewer = useViewer();
  const [raw, setSection] = useUrlState<string>("section", "company");
  // Finance and sales sections are hidden from people without that access (the CTO sees neither).
  const visible = SECTIONS.filter((s) => !!viewer && canViewSection(s, viewer.can));
  const groups = Array.from(new Set(visible.map((s) => s.group)));
  const section = (visible.some((s) => s.key === raw) ? raw : "company") as SettingsSectionKey;
  const meta = sectionMeta(section);
  const access = useSectionAccess(section);
  const Panel = PANELS[section];
  // Sections without a "the Director changes this" form explain themselves: links, live exchange rates (Finance adds
  // them), the fixed sign-in rules and backups.
  const noForm =
    section === "chart-of-accounts" ||
    section === "sales-tools" ||
    section === "backups" ||
    (section === "currencies" && isLive("m9")) ||
    (section === "security" && isLive("m2"));
  // With m12e live, the server's history (who, when, why, old and new) is shown under every section whose own form does
  // not show it already. Alert rules has its own live form, so it needs the list here too.
  const showHistory = live12("e") && (!isStoredSettingsSection(section) || section === "alert-rules") && !NO_HISTORY.includes(section);

  return (
    <>
      <PageHeader title="Settings" description="Company rules every module reads. Changes are saved in the audit log." />
      <div className="grid gap-6 lg:grid-cols-[240px_minmax(0,1fr)]">
        <div className="lg:hidden">
          <NativeSelect value={section} onChange={(e) => setSection(e.target.value)} aria-label="Settings section">
            {groups.map((g) => (
              <optgroup key={g} label={g}>
                {visible.filter((s) => s.group === g).map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                    {isStarred(s) ? " ★" : ""}
                  </option>
                ))}
              </optgroup>
            ))}
          </NativeSelect>
        </div>
        <nav aria-label="Settings sections" className="hidden lg:block">
          <div className="sticky top-20 grid gap-4">
            {groups.map((g) => (
              <div key={g}>
                <p className="mb-1 px-2.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{g}</p>
                <ul className="grid gap-0.5">
                  {visible.filter((s) => s.group === g).map((s) => {
                    const active = s.key === section;
                    return (
                      <li key={s.key}>
                        <button
                          onClick={() => setSection(s.key)}
                          aria-current={active ? "page" : undefined}
                          className={cn(
                            "flex h-8 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-[13px] transition-colors",
                            active ? "bg-card font-medium text-foreground shadow-strata ring-1 ring-border" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                          )}
                        >
                          <span className="truncate">{s.label}</span>
                          {isStarred(s) && <Star className="size-3 shrink-0 fill-warning text-warning" aria-label="Director only, with step-up" />}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        </nav>

        <section className="grid min-w-0 content-start gap-5" aria-labelledby="settings-title">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-zone-control">{meta.group}</p>
              <h2 id="settings-title" className="mt-0.5 text-xl font-semibold tracking-tight">
                {meta.label}
              </h2>
              <p className="mt-1 max-w-2xl text-[13px] text-muted-foreground">{meta.description}</p>
            </div>
            {isStarred(meta) && !noForm && <ProtectedBadge />}
          </div>
          {!noForm && access.reason && (
            <p className="flex items-start gap-2 rounded-lg border border-info/30 bg-info/10 px-3 py-2 text-[12.5px]">
              <Info className="mt-0.5 size-4 shrink-0 text-info" />
              {access.reason}
            </p>
          )}
          {!noForm && access.canEdit && isStarred(meta) && (
            <p className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/12 px-3 py-2 text-[12.5px]">
              <Star className="mt-0.5 size-4 shrink-0 fill-warning text-warning" />
              Saving asks for a reason and then your password again.
            </p>
          )}
          <Panel key={section} />
          {showHistory && <RecentChanges key={`history-${section}`} section={section} />}
        </section>
      </div>
    </>
  );
}
