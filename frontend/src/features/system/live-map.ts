/**
 * Module 12 live mode: the server's answers turned into the shapes the screens use, and the few server rules the screens need.
 * Pure (type imports only), so it can be loaded outside Next for a check. Money never passes through here.
 *
 * Local copies of server rules (the frontend does not import runtime code from `@aceva/contracts`). Keep them in step:
 *   - `sizeTableProblem`         backend/src/tasks/rules/task-sizes.ts `checkSizeTable` and `updateSizeRuleRequestSchema`
 *   - `isInternalLink`           backend/src/notifications/rules/notification-rules.ts `isAppLink`
 *   - the settings limits below  packages/contracts/src/system-settings.ts (company, alert rules, retention floors, reason length)
 *                                and backend/src/settings-admin/rules/settings-schemas.ts
 */
import type {
  AuditIntegrityView,
  AuditRecordView,
  BackupStatusView,
  SettingsHistoryView,
  SettingsStoredRecordView,
  SizeRuleView,
  UpdateSizeRuleRequest,
} from "@aceva/contracts";
import type {
  AuditFilters,
  AuditIntegrity,
  AuditRecord,
  BackupStatus,
  SettingsChange,
  SettingsRecord,
  SettingsSectionKey,
  SettingsValues,
} from "./types";

/* ---------------- Audit log ---------------- */

export function toAuditRecord(v: AuditRecordView): AuditRecord {
  return {
    id: v.id,
    seq: v.seq,
    at: v.at,
    empId: v.empId,
    module: v.module,
    action: v.action,
    rawAction: v.rawAction,
    outcome: v.outcome,
    requestId: v.requestId,
    recordType: v.recordType,
    recordId: v.recordId ?? "",
    summary: v.summary,
    changes: v.changes,
    reason: v.reason,
    ip: v.ip,
    hash: v.hash,
    prevHash: v.prevHash,
  };
}

export function toAuditIntegrity(v: AuditIntegrityView): AuditIntegrity {
  return {
    ok: v.ok,
    status: v.status,
    checkedAt: v.checkedAt,
    rows: v.rows,
    brokenAt: v.brokenAt,
    reason: v.reason,
    newestBrokenAt: v.newestBrokenAt,
    brokenRows: v.brokenRows,
    checkAgeHours: v.checkAgeHours,
    waitingRows: v.waitingRows,
    headSeq: v.headSeq,
    headHash: v.headHash,
  };
}

/** The query of `GET /audit` and of its export: only the filters that are set (the search text trimmed, at most 100 characters). */
export function auditParams(f: AuditFilters): Record<string, string | undefined> {
  const given = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined);
  return {
    empId: given(f.empId),
    module: given(f.module),
    action: given(f.action),
    from: given(f.from),
    to: given(f.to),
    q: given(f.q)?.slice(0, 100),
  };
}

/* ---------------- Backups ---------------- */

export function toBackupStatus(v: BackupStatusView): BackupStatus {
  return {
    configured: v.configured,
    offsite: v.offsite,
    offsiteConfigured: v.offsiteConfigured,
    offsiteCopiedAt: v.offsiteCopiedAt,
    offsiteError: v.offsiteError,
    running: v.running,
    lastBackupAt: v.lastBackupAt,
    ok: v.ok,
    nextBackupAt: v.nextBackupAt,
    location: v.location,
    encrypted: v.encrypted,
    dailyCopies: v.dailyCopies,
    dailyKept: v.dailyKept,
    monthlyCopies: v.monthlyCopies,
    monthlyKept: v.monthlyKept,
    recent: v.recent.map((r) => ({ id: r.id, at: r.at, kind: r.kind, sizeMb: r.sizeMb, ok: r.ok, durationMin: r.durationMin, status: r.status, trigger: r.trigger })),
    lastRestoreTest: v.lastRestoreTest,
    restoreTests: v.restoreTests,
  };
}

/* ---------------- Notifications ---------------- */

/** The server's `isAppLink`: a path inside this app only (one leading slash, no scheme or host, no "//" and no ".." segment). */
const APP_LINK = /^\/[A-Za-z0-9/_?=&%.#-]*$/;

export function isInternalLink(link: unknown): link is string {
  if (typeof link !== "string" || link.length === 0 || link.length > 200) return false;
  if (!APP_LINK.test(link)) return false;
  if (link.startsWith("//")) return false;
  const path = link.split(/[?#]/, 1)[0];
  return !path.includes("//") && !path.split("/").includes("..");
}

/** Where a click on a notice goes: its own link when it is a path inside the app, else the notifications page. Never another site. */
export const notificationHref = (n: { link?: string }): string => (isInternalLink(n.link) ? n.link : "/notifications");

/* ---------------- Settings ---------------- */

/** The sections the generic settings routes store (`GET` and `PATCH /settings/:section`). */
export const STORED_SETTINGS_SECTIONS: readonly SettingsSectionKey[] = ["company", "alert-rules", "retention"];

export const isStoredSettingsSection = (section: SettingsSectionKey) => STORED_SETTINGS_SECTIONS.includes(section);

/** A change needs a reason of 5 to 500 characters, on one line. */
export const SETTINGS_REASON_MIN = 5;
export const SETTINGS_REASON_MAX = 500;

/** The plan's minimum retention times, in years, and the largest value accepted. */
export const RETENTION_FLOORS = { sessionsYears: 1, actionsYears: 3, financeYears: 10 } as const;
export const RETENTION_MAX_YEARS = 100;

/** The longest text of each company field. */
export const COMPANY_MAX = {
  legalName: 120,
  tradingName: 120,
  ntn: 20,
  secpNumber: 30,
  address: 300,
  phone: 30,
  website: 100,
  emailDomain: 100,
  outreachPostalAddress: 300,
} as const;

/** Limits of the alert thresholds, all whole numbers. The sales tool thresholds are not here: the Sales tools module owns them. */
export const ALERT_LIMITS = {
  largeExportRows: { min: 1, max: 1_000_000, label: "Large export rows" },
  salaryViewsPerHour: { min: 1, max: 1000, label: "Salary records opened in one hour" },
  financeAttempts: { min: 1, max: 1000, label: "Blocked finance attempts" },
} as const;

/** Why the retention times cannot be saved yet (null when they can). The server checks the same floors. */
export function retentionProblem(values: SettingsValues): string | null {
  for (const field of Object.keys(RETENTION_FLOORS) as (keyof typeof RETENTION_FLOORS)[]) {
    const v = values[field];
    const floor = RETENTION_FLOORS[field];
    if (typeof v !== "number" || !Number.isInteger(v)) return "Use whole years.";
    if (v < floor) return `The plan's minimum is ${floor} year${floor === 1 ? "" : "s"}.`;
    if (v > RETENTION_MAX_YEARS) return `At most ${RETENTION_MAX_YEARS} years.`;
  }
  return null;
}

/** Why the alert rules cannot be saved yet (null when they can). The server checks the same limits. */
export function alertRulesProblem(values: SettingsValues): string | null {
  for (const field of Object.keys(ALERT_LIMITS) as (keyof typeof ALERT_LIMITS)[]) {
    const { min, max, label } = ALERT_LIMITS[field];
    const v = values[field];
    if (typeof v !== "number") continue;
    if (!Number.isInteger(v)) return `${label}: use a whole number.`;
    if (v < min || v > max) return `${label}: from ${min.toLocaleString("en-US")} to ${max.toLocaleString("en-US")}.`;
  }
  return null;
}

/* ---------------- Task sizes (Module 5's own route) ---------------- */

const SIZE_ORDER: readonly SizeRuleView["size"][] = ["XS", "S", "M", "L", "XL"];
const bySize = (rules: readonly SizeRuleView[]) => [...rules].sort((a, b) => SIZE_ORDER.indexOf(a.size) - SIZE_ORDER.indexOf(b.size));

/**
 * Why the size table cannot be saved (null when it can). The field limits of `updateSizeRuleRequestSchema` and the table rules of the
 * server's `checkSizeTable` (backend/src/tasks/rules/task-sizes.ts): a bigger size never has fewer hours, points or suggested working
 * days than a smaller one (XS to L), and XL never has suggested days.
 */
export function sizeTableProblem(rules: readonly SizeRuleView[]): string | null {
  const sorted = bySize(rules);
  const whole = (n: number, max: number) => Number.isInteger(n) && n >= 0 && n <= max;
  for (const r of sorted) {
    if (r.meaning.trim().length < 2 || r.meaning.trim().length > 120) return `${r.size}: the meaning needs 2 to 120 characters.`;
    if (!r.hoursLabel.trim() || r.hoursLabel.trim().length > 60) return `${r.size}: "shown as" needs 1 to 60 characters.`;
    if (!(r.hours >= 0.5 && r.hours <= 500)) return `${r.size}: hours from 0.5 to 500.`;
    if (!whole(r.points, 100)) return `${r.size}: points are a whole number from 0 to 100.`;
    if (r.size === "XL") {
      if (r.days !== null) return "XL tasks must be split: they cannot have suggested days.";
    } else if (r.days === null) return `${r.size} needs suggested working days.`;
    else if (!whole(r.days, 60)) return `${r.size}: suggested days are a whole number from 0 to 60.`;
  }
  const scored = sorted.filter((r) => r.size !== "XL");
  for (let i = 1; i < scored.length; i++) {
    const smaller = scored[i - 1];
    const bigger = scored[i];
    if (bigger.hours < smaller.hours) return `${bigger.size} cannot have fewer hours than ${smaller.size}.`;
    if (bigger.points < smaller.points) return `${bigger.size} cannot be worth fewer points than ${smaller.size}.`;
    if ((bigger.days ?? 0) < (smaller.days ?? 0)) return `${bigger.size} cannot have fewer suggested days than ${smaller.size}.`;
  }
  return null;
}

export type SizeRulePatch = Omit<UpdateSizeRuleRequest, "reason">;

/**
 * The `PATCH /settings/task-sizes/:size` calls that turn `before` into `after` (both valid tables), in an order the server accepts: it
 * checks the whole table after EVERY call. Raised numbers go first, from the largest size down; lowered numbers then, from the smallest
 * size up. A row that raises one number and lowers another is saved in two calls; every other row in one.
 */
export function sizeSaveSteps(before: readonly SizeRuleView[], after: readonly SizeRuleView[]): { size: SizeRuleView["size"]; patch: SizeRulePatch }[] {
  const raises: { size: SizeRuleView["size"]; patch: SizeRulePatch }[] = [];
  const lowers: { size: SizeRuleView["size"]; patch: SizeRulePatch }[] = [];
  for (const next of bySize(after)) {
    const prev = before.find((r) => r.size === next.size);
    if (!prev) continue;
    const up: SizeRulePatch = {};
    const down: SizeRulePatch = {};
    const text: SizeRulePatch = {};
    if (next.meaning !== prev.meaning) text.meaning = next.meaning;
    if (next.hoursLabel !== prev.hoursLabel) text.hoursLabel = next.hoursLabel;
    if (next.hours !== prev.hours) (next.hours > prev.hours ? up : down).hours = next.hours;
    if (next.points !== prev.points) (next.points > prev.points ? up : down).points = next.points;
    if (next.days !== null && next.days !== prev.days) (next.days > (prev.days ?? 0) ? up : down).days = next.days;
    const hasUp = Object.keys(up).length > 0;
    const hasDown = Object.keys(down).length > 0;
    if (hasUp) raises.push({ size: next.size, patch: { ...text, ...up } });
    if (hasDown) lowers.push({ size: next.size, patch: hasUp ? down : { ...text, ...down } });
    if (!hasUp && !hasDown && Object.keys(text).length) lowers.push({ size: next.size, patch: text });
  }
  return [...raises.reverse(), ...lowers];
}

/** The fields of `after` that differ from `before` (what a PATCH sends). */
export function changedValues(before: SettingsValues, after: SettingsValues): SettingsValues {
  const out: SettingsValues = {};
  for (const [key, value] of Object.entries(after)) if (JSON.stringify(before[key]) !== JSON.stringify(value)) out[key] = value;
  return out;
}

/** A reason or note on one line (the server refuses line breaks and other control characters). */
export const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export function toSettingsRecord(v: SettingsStoredRecordView): SettingsRecord {
  return {
    section: v.section,
    values: v.values,
    version: v.version,
    isDefault: v.isDefault,
    updatedAt: v.updatedAt,
    updatedBy: v.updatedBy,
    canEdit: v.canEdit,
    starred: v.starred,
  };
}

export function toSettingsChanges(v: SettingsHistoryView): SettingsChange[] {
  return v.items.map((item, i) => ({
    id: `${item.at}:${i}`,
    at: item.at,
    empId: item.empId,
    reason: item.reason ?? undefined,
    changes: item.changes,
  }));
}
