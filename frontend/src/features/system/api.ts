/**
 * Module 12 service functions. The demo data (mock) runs unless a part is switched live (./live.ts); each JSDoc names the endpoint.
 * Live: the server decides everything (who may see, change and export, the unread count, the versions, whether backups are set up).
 * These functions only translate between the API and the shapes the screens use (./live-map.ts).
 */
import type {
  AuditIntegrityView,
  AuditRecordView,
  BackupRestoreTestView,
  BackupRunAcceptedView,
  BackupStatusView,
  BackupVerifyAcceptedView,
  ExchangeRateView,
  FinanceSettingsView,
  NotificationUnreadCountView,
  Page,
  ScoreWeightsVersionView,
  SettingsHistoryView,
  SettingsStoredRecordView,
  SettingsViewRecordView,
  SizeRuleView,
  TaxSlabsResponse,
  UpdateSizeRuleRequest,
} from "@aceva/contracts";
import { currentTaxSlabs, setTaxSlabs } from "@/features/payroll/api";
import { livePayrollApi } from "@/features/payroll/live-api";
import type { TaxSlab } from "@/features/payroll/types";
import { watermarkFromCsv } from "@/features/statements/export-name";
import type { ExportedFile } from "@/components/shared/dialogs";
import { http, isLive } from "@/lib/api/http";
import { ApiError, mock, notFound } from "@/lib/api/mock";
import { getViewer } from "@/lib/auth/viewer";
import { uid } from "@/lib/utils";
import { table } from "@/mocks/db";
import { seedNotifications } from "@/mocks/seed/notifications";
import { seedAudit, seedBackupStatus, seedSettings, seedWeightVersions } from "@/mocks/seed/system";
import { auditFileName } from "./export-name";
import { live12 } from "./live";
import { auditParams, isStoredSettingsSection, toAuditIntegrity, toAuditRecord, toBackupStatus, toSettingsChanges, toSettingsRecord } from "./live-map";
import { canViewSection, chainHash, diffValues, GENESIS_HASH, sectionMeta } from "./logic";
import type {
  AuditChange, AuditFilters, AuditIntegrity, AuditRecord, BackupStatus, Notification, NotificationPrefs, RestoreTest, RestoreTestInput,
  SettingsChange, SettingsRecord, SettingsSectionKey, SettingsValues, WeightsVersion,
} from "./types";

const notifications = () => table<Notification>("notifications", seedNotifications);
const prefsTable = () => table<NotificationPrefs & { empId: string }>("notification_prefs", () => []);
const auditTable = () => table<AuditRecord>("system.audit", seedAudit);
const settingsTable = () => table<SettingsRecord>("system.settings", seedSettings);
const weightsTable = () => table<WeightsVersion>("system.weights", seedWeightVersions);
const backupTable = () => table<BackupStatus>("system.backup", () => [seedBackupStatus()]);

/** Live notifications (the server's notification core): NEXT_PUBLIC_LIVE_MODULES contains m12 or m12c. */
const liveNotifications = () => live12("c");
type NotificationWire = Omit<Notification, "body" | "link"> & { body: string | null; link: string | null };
const fromWire = (n: NotificationWire): Notification => ({ ...n, body: n.body ?? undefined, link: n.link ?? undefined });

/** Module 6 live: a score-weights version from the server as the Settings screen uses it (whole percents, unchanged). */
const toWeightsVersion = (v: ScoreWeightsVersionView): WeightsVersion => ({
  id: v.id,
  kind: v.kind,
  weights: v.weights,
  effectiveFrom: v.effectiveFrom,
  createdBy: v.createdBy,
  note: v.note,
  label: v.label,
  versionNo: v.versionNo,
  departmentId: v.departmentId,
  departmentName: v.departmentName,
});

/* ---------------- Notifications ---------------- */

export const notificationsApi = {
  /** GET /notifications (the person's own notices, newest first: the latest 100; the server does not count it as activity) */
  list: () =>
    liveNotifications()
      // A passive read: looking for new notifications on a timer must not keep the session alive.
      ? http.getPassive<NotificationWire[]>("/notifications").then((rows) => rows.map(fromWire))
      : mock(() => notifications().filter((n) => n.empId === getViewer().employee.empId), { delay: 120 }),

  /** GET /notifications/unread-count (the bell polls it; the server does not count it as activity, so it never keeps a session alive) */
  unreadCount: (): Promise<number> =>
    liveNotifications()
      ? http.getPassive<NotificationUnreadCountView>("/notifications/unread-count").then((r) => r.count)
      : mock(() => notifications().filter((n) => n.empId === getViewer().employee.empId && !n.read).length, { delay: 60 }),

  /** POST /notifications/read { ids } (no ids = all) */
  markRead: (ids?: string[]) =>
    liveNotifications()
      ? http.post<{ updated: number }>("/notifications/read", ids?.length ? { ids } : {}).then(() => undefined)
      : mock(() => {
          const me = getViewer().employee.empId;
          notifications().forEach((n) => {
            if (n.empId === me && (!ids || ids.includes(n.id))) n.read = true;
          });
        }),

  /** GET /notifications/prefs */
  getPrefs: () =>
    liveNotifications()
      ? http.get<NotificationPrefs>("/notifications/prefs")
      : mock<NotificationPrefs>(() => {
          const me = getViewer().employee.empId;
          return prefsTable().find((p) => p.empId === me) ?? { email: {}, dailySummary: true };
        }),

  /** PATCH /notifications/prefs: replaces every choice, so the whole record is sent (the server refuses turning off approvals and security alerts) */
  savePrefs: (prefs: NotificationPrefs) =>
    liveNotifications()
      ? http.patch<NotificationPrefs>("/notifications/prefs", { email: prefs.email, dailySummary: prefs.dailySummary }).then(() => undefined)
      : mock(() => {
          const me = getViewer().employee.empId;
          const list = prefsTable();
          const i = list.findIndex((p) => p.empId === me);
          const row = { email: prefs.email, dailySummary: prefs.dailySummary, empId: me };
          if (i >= 0) list[i] = row;
          else list.push(row);
        }),
};

/* ---------------- Audit log ---------------- */

/** Append a row to the tamper-proof chain (mock only: live, the server writes every row itself). */
export function appendAudit(row: Omit<AuditRecord, "id" | "seq" | "hash" | "prevHash" | "at"> & { at?: string }) {
  const list = auditTable();
  const last = list.reduce<AuditRecord | null>((m, r) => (!m || (r.seq ?? 0) > (m.seq ?? 0) ? r : m), null);
  const seq = (last?.seq ?? 0) + 1;
  const prevHash = last?.hash ?? GENESIS_HASH;
  const at = row.at ?? new Date().toISOString();
  const hash = chainHash(prevHash, `${seq}|${at}|${row.empId}|${row.module}|${row.action}|${row.recordId}|${JSON.stringify(row.changes ?? [])}`);
  const rec: AuditRecord = { ...row, id: uid("aud"), seq, at, hash, prevHash };
  list.push(rec);
  return rec;
}

function requireAudit() {
  const v = getViewer();
  if (!v.can("audit.view")) notFound("Audit log");
  return v;
}

/** Rows per page of the audit screen ("Load more"). The server's largest page is 500. */
export const AUDIT_PAGE_SIZE = 50;
/** The most rows one export may hold; the server refuses more (`too_many_rows`). */
export const AUDIT_EXPORT_MAX_ROWS = 20_000;

export const auditApi = {
  /** GET /audit?empId&module&action&from&to&q&page&pageSize (newest first; secrets are removed by the server) */
  list: (f: AuditFilters, page = 1): Promise<Page<AuditRecord>> => {
    if (live12("a")) {
      return http
        .get<Page<AuditRecordView>>("/audit", { ...auditParams(f), page, pageSize: AUDIT_PAGE_SIZE })
        .then((p) => ({ items: p.items.map(toAuditRecord), total: p.total, page: p.page, pageSize: p.pageSize }));
    }
    return mock<Page<AuditRecord>>(() => {
      requireAudit();
      const q = f.q?.trim().toLowerCase();
      const rows = auditTable()
        .filter((r) => !f.empId || r.empId === f.empId)
        .filter((r) => !f.module || r.module === f.module)
        .filter((r) => !f.action || r.action === f.action)
        .filter((r) => !f.from || r.at.slice(0, 10) >= f.from)
        .filter((r) => !f.to || r.at.slice(0, 10) <= f.to)
        .filter((r) => !q || `${r.summary} ${r.recordId} ${r.recordType} ${r.empId}`.toLowerCase().includes(q))
        .sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0));
      return { items: rows.slice((page - 1) * AUDIT_PAGE_SIZE, page * AUDIT_PAGE_SIZE), total: rows.length, page, pageSize: AUDIT_PAGE_SIZE };
    });
  },

  /** GET /audit/integrity (the status of the chain and its newest fingerprint; the server checks every night) */
  integrity: (): Promise<AuditIntegrity> => {
    if (live12("a")) return http.get<AuditIntegrityView>("/audit/integrity").then(toAuditIntegrity);
    return mock<AuditIntegrity>(() => {
      requireAudit();
      const rows = [...auditTable()].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
      let prev = GENESIS_HASH;
      let brokenAt: number | undefined;
      for (const r of rows) {
        const expect = chainHash(prev, `${r.seq}|${r.at}|${r.empId}|${r.module}|${r.action}|${r.recordId}|${JSON.stringify(r.changes ?? [])}`);
        if (r.prevHash !== prev || r.hash !== expect) {
          brokenAt = r.seq ?? 0;
          break;
        }
        prev = r.hash;
      }
      const checked = new Date();
      if (checked.getHours() < 2) checked.setDate(checked.getDate() - 1);
      checked.setHours(2, 0, 0, 0);
      const checkAgeHours = Math.max(0, Math.floor((Date.now() - checked.getTime()) / 3_600_000));
      return { ok: brokenAt === undefined, status: brokenAt === undefined ? "ok" : "broken", checkedAt: checked.toISOString(), rows: rows.length, brokenAt, checkAgeHours, waitingRows: 0 };
    });
  },

  /**
   * GET /audit/export?<the filters>&format=csv (live only, after "confirm again"): the SERVER checks the permission and level, writes the
   * watermark (HIGHLY CONFIDENTIAL) into the file and logs the export. The file name follows the server's rule (export-name.ts); the
   * watermark line shown to the person is read back out of the file the server sent.
   */
  exportFile: async (f: AuditFilters): Promise<ExportedFile> => {
    const params = auditParams(f);
    const blob = await http.blob("/audit/export", { ...params, format: "csv" });
    const watermark = watermarkFromCsv(await blob.slice(0, 2048).text());
    return { blob, fileName: auditFileName(params.from, params.to), watermark };
  },
};

/* ---------------- Settings ---------------- */

/** settings.view plus the section's own permission (finance and sales sections are hidden from the CTO). */
function requireSectionView(section: SettingsSectionKey) {
  const v = getViewer();
  if (!v.can("settings.view") || !canViewSection(sectionMeta(section), v.can)) notFound("Settings");
  return v;
}

/**
 * The Director changes every section (settings.manage); ★ sections also need the Director role and a step-up
 * in the UI. The CEO / Founder / Owner and everyone else with settings.view can only view.
 */
function canEditSection(section: SettingsSectionKey) {
  const v = requireSectionView(section);
  if (!v.can("settings.manage")) return { ok: false, reason: "View only. The Director changes settings." };
  if (sectionMeta(section).protected && v.employee.role !== "director") return { ok: false, reason: "Only the Director changes this section, with step-up." };
  return { ok: true as const };
}

/** A section the generic routes store, with m12e live: company, alert rules and data retention. */
export const isLiveStoredSection = (section: SettingsSectionKey) => live12("e") && isStoredSettingsSection(section);

export const settingsApi = {
  /** GET /settings/:section (live: the stored sections; the linked ones have their own panels and routes below) */
  get: (section: SettingsSectionKey): Promise<SettingsRecord> => {
    if (isLiveStoredSection(section)) return http.get<SettingsStoredRecordView>(`/settings/${section}`).then(toSettingsRecord);
    return mock<SettingsRecord>(() => {
      requireSectionView(section);
      const rec = settingsTable().find((s) => s.section === section);
      if (!rec) notFound("Settings section");
      if (section === "tax-slabs") return { ...rec, values: { slabs: currentTaxSlabs() } };
      return rec;
    }, { delay: 120 });
  },

  /**
   * PATCH /settings/:section { value, reason, version }. Live: `values` holds only the changed fields and `version` is sent back exactly
   * as it was read (null while nothing was saved); someone else's save in between answers 409 version_conflict. Mock: the whole record.
   */
  save: (section: SettingsSectionKey, values: SettingsValues, reason: string, version?: string | null): Promise<SettingsRecord> => {
    if (isLiveStoredSection(section)) {
      return http.patch<SettingsStoredRecordView>(`/settings/${section}`, { value: values, reason, version: version ?? null }).then(toSettingsRecord);
    }
    return mock<SettingsRecord>(() => {
      const v = getViewer();
      const allowed = canEditSection(section);
      if (!allowed.ok) throw new ApiError("forbidden", allowed.reason, 403);
      if (!reason || reason.trim().length < 3) throw new ApiError("validation", "A reason is required.");
      const rec = settingsTable().find((s) => s.section === section);
      if (!rec) notFound("Settings section");
      const before = section === "tax-slabs" ? { slabs: currentTaxSlabs() } : rec.values;
      const changes: AuditChange[] = diffValues(before, values);
      rec.values = structuredClone(values);
      rec.updatedAt = new Date().toISOString();
      rec.updatedBy = v.employee.empId;
      if (section === "tax-slabs") setTaxSlabs(values.slabs as TaxSlab[]);
      appendAudit({ empId: v.employee.empId, module: "Settings", action: "edit", recordType: "settings", recordId: section, summary: `Changed ${sectionMeta(section).label.toLowerCase()}`, changes, reason });
      return rec;
    });
  },

  /** GET /settings/:section/history?limit=5 (the recent changes, from the audit log; also for the CTO, who cannot open it) */
  history: (section: SettingsSectionKey): Promise<SettingsChange[]> => {
    if (live12("e")) return http.get<SettingsHistoryView>(`/settings/${section}/history`, { limit: 5 }).then(toSettingsChanges);
    return mock<SettingsChange[]>(() => {
      requireSectionView(section);
      return auditTable()
        .filter((r) => r.recordType === "settings" && r.recordId === section)
        .sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0))
        .slice(0, 5)
        .map((r) => ({ id: r.id, at: r.at, empId: r.empId, reason: r.reason, changes: r.changes }));
    }, { delay: 100 });
  },

  /**
   * GET /settings/score-weights (all versions, newest first).
   * Module 6 live: the server's versions as they are: WHOLE PERCENTS that add up to exactly 100, each with its label
   * ("Standard v2"), who saved it (null = the starting version) and its note; a department's own set carries its departmentId.
   */
  weightVersions: (): Promise<WeightsVersion[]> => {
    if (isLive("m6")) return http.get<ScoreWeightsVersionView[]>("/settings/score-weights").then((rows) => rows.map(toWeightsVersion));
    return mock(() => {
      if (!getViewer().can("settings.view")) notFound("Settings");
      return [...weightsTable()].sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
    });
  },

  /**
   * POST /settings/score-weights { kind, weights, reason } (creates a new version; old scorecards keep theirs).
   * Module 6 live: only the Director (performance.weights); the server checks the whole percents add up to exactly 100,
   * keeps every version (never edited) and records who saved it and why in the audit log.
   */
  saveWeights: (kind: WeightsVersion["kind"], weights: Record<string, number>, reason: string): Promise<WeightsVersion> => {
    if (isLive("m6")) return http.post<ScoreWeightsVersionView>("/settings/score-weights", { kind, weights, reason: reason.trim() }).then(toWeightsVersion);
    return mock(() => {
      const v = getViewer();
      if (!v.can("performance.weights")) throw new ApiError("forbidden", "Only the Director sets score weights.", 403);
      const total = Object.values(weights).reduce((a, b) => a + b, 0);
      if (total !== 100) throw new ApiError("validation", `Weights must add up to 100% (now ${total}%).`);
      const prev = weightsTable().filter((w) => w.kind === kind).sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0];
      const ver: WeightsVersion = { id: uid("wv"), kind, weights, effectiveFrom: new Date().toISOString(), createdBy: v.employee.empId, note: reason };
      weightsTable().push(ver);
      appendAudit({
        empId: v.employee.empId,
        module: "Settings",
        action: "edit",
        recordType: "settings",
        recordId: "score-weights",
        summary: `Saved new ${kind} score weights`,
        changes: diffValues(prev?.weights ?? {}, weights).map((c) => ({ ...c, from: `${c.from}%`, to: `${c.to}%` })),
        reason,
      });
      return ver;
    });
  },

  /** POST /settings/:section/test-alert etc. are added per section when the backend exists. */
};

/**
 * The settings other modules own, through their own routes (LIVE panels only, design 8.4). Each module checks, audits and refuses on
 * its own; the Owner and the CTO only view.
 */
export const linkedSettingsApi = {
  /** GET /settings/security (read only: the numbers the login code really uses) */
  security: () => http.get<SettingsViewRecordView>("/settings/security").then((r) => r.values),

  /** GET /settings/task-sizes (Module 5) */
  sizeRules: () => http.get<SizeRuleView[]>("/settings/task-sizes"),
  /** PATCH /settings/task-sizes/:size (the Director: only the changed fields and a reason of at least 5 characters) */
  updateSizeRule: (size: SizeRuleView["size"], body: UpdateSizeRuleRequest) => http.patch<SizeRuleView>(`/settings/task-sizes/${size}`, body),

  /** GET /exchange-rates (Module 9, a finance screen) */
  rates: () => http.get<ExchangeRateView[]>("/exchange-rates"),
  /** POST /exchange-rates (finance.entry_create: one USD rate a day) */
  addRate: (date: string, rate: string) => http.post<ExchangeRateView>("/exchange-rates", { date, rate }),

  /** GET /settings/finance (Module 9: confirm-again amount, report-to-Owner amount, finance year start) */
  finance: () => http.get<FinanceSettingsView>("/settings/finance"),
  /** PUT /settings/finance (the Director, with a reason and "confirm again": the whole record) */
  saveFinance: (body: FinanceSettingsView & { reason: string }) => http.put<FinanceSettingsView>("/settings/finance", body),

  /** GET /settings/tax-slabs (Module 8: the version in force and every earlier version) */
  taxSlabs: () => http.get<TaxSlabsResponse>("/settings/tax-slabs"),
  /** POST /settings/tax-slabs (a NEW version with the day it takes effect; the Director; audited) */
  addTaxSlabs: (slabs: TaxSlab[], version: { effectiveFrom: string; label: string }) => livePayrollApi.saveTaxSlabs(slabs, version),
};

/* ---------------- Backups ---------------- */

/** Starting a backup and recording restore tests need backup.manage (the Director and the CTO). The Owner only views. */
export function canRunBackup(v: Pick<ReturnType<typeof getViewer>, "can">) {
  return v.can("backup.manage");
}

function requireBackupManager() {
  const v = getViewer();
  if (!canRunBackup(v)) throw new ApiError("forbidden", "Only the CTO and the Director run backups and record restore tests.", 403);
  return v;
}

export const backupApi = {
  /** GET /backups/status (live: polled while a backup runs; the server does not count it as activity) */
  status: (): Promise<BackupStatus> => {
    if (live12("b")) return http.get<BackupStatusView>("/backups/status").then(toBackupStatus);
    return mock<BackupStatus>(() => {
      if (!getViewer().can("backup.view")) notFound("Backups");
      return backupTable()[0];
    });
  },

  /** POST /backups/run (202 at once; the screen then reads the status until the run is finished). 409 backup_running / backup_not_configured */
  runNow: (): Promise<{ runId: string }> => {
    if (live12("b")) return http.post<BackupRunAcceptedView>("/backups/run", {});
    return mock(() => {
      const v = requireBackupManager();
      const s = backupTable()[0];
      const at = new Date().toISOString();
      const id = uid("bk");
      s.recent.unshift({ id, at, kind: "daily", sizeMb: (s.recent[0]?.sizeMb ?? 840) + 2, ok: true, durationMin: 8 });
      s.recent = s.recent.slice(0, 7);
      s.lastBackupAt = at;
      appendAudit({ empId: v.employee.empId, module: "Settings", action: "create", recordType: "backup", recordId: "manual", summary: "Started a manual encrypted backup" });
      return { runId: id };
    }, { delay: 900 });
  },

  /** POST /backups/restore-tests { ok, durationMin, note } (a real restore tried on a test server; the newest good copy) */
  recordRestoreTest: (input: RestoreTestInput): Promise<void> => {
    if (live12("b")) return http.post<BackupRestoreTestView>("/backups/restore-tests", input).then(() => undefined);
    return mock(() => {
      const v = requireBackupManager();
      const s = backupTable()[0];
      const test: RestoreTest = { at: new Date().toISOString(), ok: input.ok, by: v.employee.empId, durationMin: input.durationMin, note: input.note, kind: "manual" };
      s.restoreTests = [test, ...s.restoreTests].slice(0, 6);
      s.lastRestoreTest = test;
      appendAudit({ empId: v.employee.empId, module: "Settings", action: "create", recordType: "backup", recordId: "restore-test", summary: "Recorded a restore test", reason: input.note });
    });
  },

  /** POST /backups/restore-tests/verify (202: the automatic check runs as a job and its result appears in the list) */
  verify: (): Promise<void> => {
    if (live12("b")) return http.post<BackupVerifyAcceptedView>("/backups/restore-tests/verify", {}).then(() => undefined);
    return mock(() => {
      requireBackupManager();
      const s = backupTable()[0];
      const test: RestoreTest = { at: new Date().toISOString(), ok: true, by: "system", durationMin: 3, note: "Demo: the newest copy was read back and matched.", kind: "automatic" };
      s.restoreTests = [test, ...s.restoreTests].slice(0, 6);
      s.lastRestoreTest = test;
    });
  },
};
