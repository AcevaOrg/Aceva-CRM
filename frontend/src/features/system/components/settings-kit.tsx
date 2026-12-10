"use client";
/** Shared building blocks for Settings sections (spec §9.12). */
import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowRight, Eye, Plus, RotateCcw, Save, Star, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/misc";
import { useReason, useStepUp } from "@/components/shared/dialogs";
import { EmpChip } from "@/components/shared/emp-chip";
import { NotConnectedYet } from "@/components/shared/demo-only-gate";
import { ErrorState } from "@/components/shared/states";
import { DEMO_ONLY_PARTS } from "@/lib/api/http";
import { useViewer } from "@/lib/auth/viewer";
import { isLive } from "@/lib/api/http";
import { ApiError } from "@/lib/api/mock";
import { formatDateTime, formatRelative } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { isLiveStoredSection } from "../api";
import { systemKeys, useSaveSettings, useSettings, useSettingsHistory } from "../hooks";
import { live12 } from "../live";
import { changedValues, oneLine, SETTINGS_REASON_MAX, SETTINGS_REASON_MIN } from "../live-map";
import { sectionMeta } from "../logic";
import type { SettingsRecord, SettingsSectionKey, SettingsValues } from "../types";

/**
 * Who may edit a section: settings.manage (the Director). ★ sections also need the Director role and a step-up.
 * The CEO / Founder / Owner and others with settings.view see every value read-only. With m12e live the password and session
 * rules are read only for everybody (they are the numbers the login code uses), and without Module 15 live the sales rules wait for it.
 */
export function useSectionAccess(section: SettingsSectionKey) {
  const viewer = useViewer();
  const meta = sectionMeta(section);
  if (live12("e") && section === "security") return { canEdit: false, reason: "Read only: these rules are fixed in the system and cannot be changed here.", protected: false };
  if (live12("e") && !isLive("m15") && section === "sales") return { canEdit: false, reason: undefined, protected: false };
  const canManage = !!viewer?.can("settings.manage");
  const roleOk = !meta.protected || viewer?.employee.role === "director";
  return {
    canEdit: canManage && roleOk,
    reason: !canManage ? "View only. The Director changes settings." : !roleOk ? "Only the Director changes this section, with step-up." : undefined,
    protected: !!meta.protected,
  };
}

const hasCode = (e: unknown, code: string) => e instanceof ApiError && e.code === code;

/**
 * Save with a required reason. Resolves true when saved.
 * Mock: ★ sections confirm again first. Live (stored sections): only the changed fields and the version that was loaded are sent; the
 * server asks for "confirm again" when it wants it, and answers 409 version_conflict when someone else saved first (then the latest
 * values are loaded and the person makes the change again).
 */
export function useSectionSaver(section: SettingsSectionKey) {
  const askReason = useReason();
  const stepUp = useStepUp();
  const save = useSaveSettings();
  const qc = useQueryClient();
  const meta = sectionMeta(section);
  const live = isLiveStoredSection(section);

  const run = async (values: SettingsValues, record?: SettingsRecord) => {
    const send = live && record ? changedValues(record.values, values) : values;
    if (live && !Object.keys(send).length) return false;
    const reason = await askReason({
      title: `Save ${meta.label.toLowerCase()}`,
      description: "Every settings change is saved in the audit log with your reason.",
      confirmLabel: "Save change",
      minLength: live ? SETTINGS_REASON_MIN : undefined,
    });
    if (!reason) return false;
    const confirmAgain = () => stepUp({ action: `Change ${meta.label.toLowerCase()}`, detail: "★ section: the Director only." });
    if (!live && meta.protected && !(await confirmAgain())) return false;
    const attempt = () =>
      save.mutateAsync({ section, values: send, reason: live ? oneLine(reason).slice(0, SETTINGS_REASON_MAX) : reason, version: record?.version ?? null });
    try {
      try {
        await attempt();
      } catch (e) {
        if (!live || !hasCode(e, "step_up_required")) throw e;
        if (!(await confirmAgain())) return false;
        await attempt();
      }
      toast.success(`${meta.label} saved`, { description: "Logged in the audit trail." });
      return true;
    } catch (e) {
      if (hasCode(e, "version_conflict") || hasCode(e, "nothing_changed")) {
        void qc.invalidateQueries({ queryKey: systemKeys.settings(section) });
        void qc.invalidateQueries({ queryKey: systemKeys.settingsHistory(section) });
      }
      if (hasCode(e, "version_conflict")) {
        toast.error("Someone else changed this setting", { duration: 15_000, description: "The latest values are loaded now. Check them, then make your change again." });
      } else toast.error((e as Error).message);
      return false;
    }
  };
  return { save: run, saving: save.isPending };
}

/**
 * Loads a section, keeps a draft, and renders the frame with Save / Reset.
 * children receive (draft, setDraft, canEdit). `invalid` may say why the draft cannot be saved yet (then Save is off).
 */
export function SettingsSection<T extends SettingsValues>(props: {
  section: SettingsSectionKey;
  children: (draft: T, set: (patch: Partial<T>) => void, canEdit: boolean) => React.ReactNode;
  hideSave?: boolean;
  invalid?: (draft: T) => string | null;
}) {
  // Values with no server side live in the browser only: once people sign in for real, say so instead.
  if (!DEMO_ONLY_PARTS && !isLiveStoredSection(props.section)) return <NotConnectedYet title={sectionMeta(props.section).label} compact />;
  return <LoadedSettingsSection<T> {...props} />;
}

function LoadedSettingsSection<T extends SettingsValues>({
  section,
  children,
  hideSave,
  invalid,
}: {
  section: SettingsSectionKey;
  children: (draft: T, set: (patch: Partial<T>) => void, canEdit: boolean) => React.ReactNode;
  hideSave?: boolean;
  invalid?: (draft: T) => string | null;
}) {
  const q = useSettings(section);
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-96 rounded-xl" />;
  // Remount the body when the saved record changes, so the draft starts from it.
  return (
    <SectionBody<T> key={`${q.data.version ?? q.data.updatedAt}`} section={section} record={q.data} hideSave={hideSave} invalid={invalid}>
      {children}
    </SectionBody>
  );
}

function SectionBody<T extends SettingsValues>({
  section,
  record,
  children,
  hideSave,
  invalid,
}: {
  section: SettingsSectionKey;
  record: SettingsRecord;
  children: (draft: T, set: (patch: Partial<T>) => void, canEdit: boolean) => React.ReactNode;
  hideSave?: boolean;
  invalid?: (draft: T) => string | null;
}) {
  const access = useSectionAccess(section);
  const canEdit = access.canEdit && record.canEdit !== false;
  const { save, saving } = useSectionSaver(section);
  const [draft, setDraft] = React.useState<T>(() => structuredClone(record.values) as T);

  const dirty = JSON.stringify(draft) !== JSON.stringify(record.values);
  const problem = dirty ? (invalid?.(draft) ?? null) : null;
  const set = (patch: Partial<T>) => setDraft((d) => ({ ...d, ...patch }));

  return (
    <div className="grid gap-5">
      <Card>
        <CardContent className="grid gap-5 pt-5">{children(draft, set, canEdit)}</CardContent>
        {!hideSave && (
          <CardFooter className="flex-wrap justify-between gap-3">
            <span className="text-[12px] text-muted-foreground">
              {record.isDefault || !record.updatedAt ? (
                "These are the starting values: nothing has been saved yet."
              ) : (
                <>
                  Last changed {formatRelative(record.updatedAt)} by <EmpChip empId={record.updatedBy} size="sm" showId={false} className="align-middle" />
                </>
              )}
              {problem && <span className="block text-danger">{problem}</span>}
            </span>
            {canEdit ? (
              <span className="flex gap-2">
                <Button variant="ghost" disabled={!dirty} onClick={() => setDraft(structuredClone(record.values) as T)}>
                  <RotateCcw /> Reset
                </Button>
                <Button disabled={!dirty || !!problem} loading={saving} onClick={() => save(draft, record)}>
                  <Save /> Save changes
                </Button>
              </span>
            ) : (
              <Badge tone="outline">
                <Eye /> Read-only
              </Badge>
            )}
          </CardFooter>
        )}
      </Card>
      {/* With m12e live, the screen shows the server's history under every section it does not store itself. */}
      {(!live12("e") || isLiveStoredSection(section)) && <RecentChanges section={section} />}
    </div>
  );
}

export function RecentChanges({ section }: { section: SettingsSectionKey }) {
  const h = useSettingsHistory(section);
  if (!h.data?.length) return null;
  return (
    <section aria-label="Recent changes">
      <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Recent changes</h3>
      <ul className="grid gap-2">
        {h.data.map((r) => (
          <li key={r.id} className="grid gap-1.5 rounded-xl border border-border bg-card px-4 py-3 text-[12.5px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              {r.empId === "system" ? <Badge tone="outline">System</Badge> : <EmpChip empId={r.empId} size="sm" />}
              <span className="text-muted-foreground">{formatDateTime(r.at)}</span>
            </div>
            {r.changes?.slice(0, 4).map((c, i) => (
              <p key={`${c.field}-${i}`} className="flex flex-wrap items-center gap-1.5">
                <span className="font-medium">{c.field}</span>
                <span className="font-mono text-muted-foreground line-through">{c.from}</span>
                <ArrowRight className="size-3 text-muted-foreground" />
                <span className="font-mono">{c.to}</span>
              </p>
            ))}
            {r.reason && <p className="text-muted-foreground">Reason: “{r.reason}”</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ProtectedBadge() {
  return (
    <Badge tone="warning">
      <Star className="fill-current" /> Director only · step-up
    </Badge>
  );
}

/** Editable list of short strings (deal stages, lost reasons, networks). */
export function ChipsEditor({ value, onChange, disabled, placeholder = "Add item", ordered }: { value: string[]; onChange: (v: string[]) => void; disabled?: boolean; placeholder?: string; ordered?: boolean }) {
  const [text, setText] = React.useState("");
  const add = () => {
    const t = text.trim();
    if (!t || value.includes(t)) return;
    onChange([...value, t]);
    setText("");
  };
  return (
    <div className="grid gap-2">
      <ul className="flex flex-wrap gap-1.5">
        {value.map((v, i) => (
          <li key={v} className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2.5 py-1 text-[12.5px]">
            {ordered && <span className="font-mono text-[11px] text-muted-foreground">{i + 1}</span>}
            {v}
            {!disabled && (
              <button type="button" onClick={() => onChange(value.filter((x) => x !== v))} className="rounded-full p-0.5 text-muted-foreground hover:bg-card hover:text-foreground" aria-label={`Remove ${v}`}>
                <X className="size-3" />
              </button>
            )}
          </li>
        ))}
      </ul>
      {!disabled && (
        <div className="flex max-w-sm gap-2">
          <Input
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                add();
              }
            }}
            placeholder={placeholder}
          />
          <Button type="button" variant="outline" onClick={add} disabled={!text.trim()}>
            <Plus /> Add
          </Button>
        </div>
      )}
    </div>
  );
}

/** Number input with a unit suffix. */
export function NumberInput({ value, onChange, suffix, disabled, id, min = 0, max, step = 1, className, label }: { value: number; onChange: (n: number) => void; suffix?: string; disabled?: boolean; id?: string; min?: number; max?: number; step?: number; className?: string; label?: string }) {
  return (
    <div className={cn("flex h-9 items-stretch overflow-hidden rounded-lg border border-input bg-card focus-within:border-ring focus-within:outline-2 focus-within:outline-ring/30", disabled && "opacity-60", className)}>
      <input
        id={id}
        type="number"
        inputMode="decimal"
        placeholder="0"
        min={min}
        max={max}
        step={step}
        aria-label={label}
        disabled={disabled}
        value={Number.isFinite(value) ? value : ""}
        onChange={(e) => onChange(e.target.value === "" ? 0 : Number(e.target.value))}
        className="min-w-0 flex-1 bg-transparent px-3 font-mono text-sm tabular outline-none disabled:cursor-not-allowed"
      />
      {suffix && <span className="grid place-content-center border-l border-border bg-muted px-2.5 text-[12px] text-muted-foreground">{suffix}</span>}
    </div>
  );
}
