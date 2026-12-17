"use client";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "@/lib/auth/session";
import { useCan } from "@/lib/auth/viewer";
import { isLive } from "@/lib/api/http";
import { auditApi, backupApi, notificationsApi, settingsApi } from "./api";
import { unreadBySection } from "./nav-alerts";
import { NOTIFICATION_POLL_MS } from "./notification-popups";
import type { AuditFilters, NotificationPrefs, RestoreTestInput, SettingsSectionKey, SettingsValues, WeightsVersion } from "./types";

export const systemKeys = {
  all: ["system"] as const,
  notifications: (empId: string | null) => ["system", "notifications", empId] as const,
  unread: (empId: string | null) => ["system", "notifications-unread", empId] as const,
  prefs: (empId: string | null) => ["system", "notification-prefs", empId] as const,
  audit: (f: AuditFilters) => ["system", "audit", f] as const,
  integrity: ["system", "audit-integrity"] as const,
  settings: (section: SettingsSectionKey) => ["system", "settings", section] as const,
  settingsHistory: (section: SettingsSectionKey) => ["system", "settings-history", section] as const,
  /** The live panels of the sections other modules own (task sizes, rates, tax slabs, security rules). */
  linked: (name: string) => ["system", "settings-linked", name] as const,
  weights: ["system", "weights"] as const,
  backup: ["system", "backup"] as const,
};

/** The bell reads the unread count as often as the pop-ups look. The server does not count this as activity, so it never keeps a session alive. */
export const UNREAD_POLL_MS = NOTIFICATION_POLL_MS;
/** While a backup runs, its status is read every 3 seconds; then the polling stops. */
export const BACKUP_POLL_MS = 3_000;
/** While the newest backup is on its way to the second server (not off-site yet, no error), the status is read every 15 seconds. */
export const OFFSITE_POLL_MS = 15_000;

/* ---------------- Notifications ---------------- */

/** The person's total unread count (the server's number: the list holds only the newest notices, so the bell never counts it itself). */
export function useUnreadCount() {
  const empId = useSession((s) => s.empId);
  return useQuery({
    queryKey: systemKeys.unread(empId),
    queryFn: () => notificationsApi.unreadCount(),
    enabled: !!empId,
    refetchInterval: isLive("m12") ? UNREAD_POLL_MS : false,
    refetchOnWindowFocus: true,
  });
}

/**
 * The newest notices, newest first (the notifications page, and the bell's list while it is open). With `poll` (the
 * pop-ups) it looks again every 30 seconds while the tab is open, and when the person comes back to it.
 */
export function useNotifications({ enabled = true, poll = false }: { enabled?: boolean; poll?: boolean } = {}) {
  const empId = useSession((s) => s.empId);
  return useQuery({
    queryKey: systemKeys.notifications(empId),
    queryFn: () => notificationsApi.list(),
    enabled: !!empId && enabled,
    staleTime: 0,
    refetchInterval: poll && isLive("m12") ? NOTIFICATION_POLL_MS : false,
    refetchOnWindowFocus: true,
  });
}

/** Unread notifications per side bar entry, read from the same list as the pop-ups (no request of its own while that is fresh). */
export function useUnreadBySection() {
  const empId = useSession((s) => s.empId);
  return useQuery({
    queryKey: systemKeys.notifications(empId),
    queryFn: () => notificationsApi.list(),
    enabled: !!empId,
    staleTime: NOTIFICATION_POLL_MS,
    select: unreadBySection,
    notifyOnChangeProps: ["data"],
  }).data;
}

export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ids?: string[]) => notificationsApi.markRead(ids),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["system", "notifications"] });
      qc.invalidateQueries({ queryKey: ["system", "notifications-unread"] });
    },
  });
}

export function useNotificationPrefs() {
  const empId = useSession((s) => s.empId);
  return useQuery({ queryKey: systemKeys.prefs(empId), queryFn: () => notificationsApi.getPrefs(), enabled: !!empId });
}

export function useSaveNotificationPrefs() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (prefs: NotificationPrefs) => notificationsApi.savePrefs(prefs),
    // Not awaited: the form is rebuilt from the new values, and its "saved" message must run before that.
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["system", "notification-prefs"] });
    },
  });
}

/* ---------------- Audit ---------------- */

export function useAuditLog(filters: AuditFilters) {
  return useInfiniteQuery({
    queryKey: systemKeys.audit(filters),
    queryFn: ({ pageParam }) => auditApi.list(filters, pageParam),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page * last.pageSize < last.total ? last.page + 1 : undefined),
  });
}

export function useAuditIntegrity() {
  return useQuery({ queryKey: systemKeys.integrity, queryFn: () => auditApi.integrity() });
}

/* ---------------- Settings ---------------- */

export function useSettings(section: SettingsSectionKey) {
  return useQuery({ queryKey: systemKeys.settings(section), queryFn: () => settingsApi.get(section) });
}

export function useSettingsHistory(section: SettingsSectionKey) {
  return useQuery({ queryKey: systemKeys.settingsHistory(section), queryFn: () => settingsApi.history(section), retry: false });
}

export function useSaveSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ section, values, reason, version }: { section: SettingsSectionKey; values: SettingsValues; reason: string; version?: string | null }) =>
      settingsApi.save(section, values, reason, version),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["system"] });
      qc.invalidateQueries({ queryKey: ["payroll", "tax-slabs"] });
    },
  });
}

export function useWeightVersions() {
  return useQuery({ queryKey: systemKeys.weights, queryFn: () => settingsApi.weightVersions() });
}

export function useSaveWeights() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ kind, weights, reason }: { kind: WeightsVersion["kind"]; weights: Record<string, number>; reason: string }) => settingsApi.saveWeights(kind, weights, reason),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["system"] });
      // the live performance cards show the weights version in force
      qc.invalidateQueries({ queryKey: ["performance"] });
    },
  });
}

/* ---------------- Backups ---------------- */

/**
 * Backup status for Settings -> Backups and the Home dashboard (people with backup.view). Read again every few seconds only while a
 * backup is running.
 * Returns BackupStatus: { configured, offsite, running, lastBackupAt (null = none yet), ok, nextBackupAt, copies, lastRestoreTest
 * (null = none yet), recent[], restoreTests[] }.
 */
export function useBackupStatus() {
  const allowed = useCan("backup.view");
  return useQuery({
    queryKey: systemKeys.backup,
    queryFn: () => backupApi.status(),
    enabled: allowed,
    refetchInterval: (query) => {
      const s = query.state.data;
      if (s?.running) return BACKUP_POLL_MS;
      return s?.configured && s.offsiteConfigured && !s.offsite && !s.offsiteError && s.lastBackupAt ? OFFSITE_POLL_MS : false;
    },
  });
}

export function useRunBackup() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: () => backupApi.runNow(), onSuccess: () => qc.invalidateQueries({ queryKey: ["system"] }) });
}

export function useRecordRestoreTest() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (input: RestoreTestInput) => backupApi.recordRestoreTest(input), onSuccess: () => qc.invalidateQueries({ queryKey: ["system"] }) });
}

export function useVerifyBackup() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: () => backupApi.verify(), onSuccess: () => qc.invalidateQueries({ queryKey: systemKeys.backup }) });
}
