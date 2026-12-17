/**
 * Module 12 · Audit log, backup, notifications, settings (plan §17)
 * Owner: Developer C (cycle 4). Spec §9.12.
 * This file is the API contract for the module.
 */

export type NotificationType =
  | "task_assigned" | "task_due_soon" | "task_overdue" | "task_reviewed"
  | "extension_requested" | "extension_answered"
  | "leave_requested" | "leave_answered" | "correction_answered"
  | "approval_waiting" | "payroll_ready" | "payslip_available" | "scorecard_released"
  | "security_alert" | "sales_reply" | "sales_follow_up" | "sales_tool_problem"
  | "message_mention" | "announcement" | "renewal_due" | "invoice_overdue"
  | "invoice_due" | "invoice_draft_ready" | "usage_alert"
  | "message_new" | "message_reply" | "meeting_invited" | "meeting_cancelled"
  // M15.6: the nightly daily sales report is ready, and a manager asked for proof of a day's log
  | "sales_daily_report" | "sales_proof_requested"
  // M15.7: the earner's commission line was approved, rejected or put on hold
  | "sales_commission_decided"
  // Module 12: the managers' weekday summary (its text is several lines)
  | "daily_summary";

export interface Notification {
  id: string;
  /** Mock only: whose notice it is. The live API returns the signed-in person's own notices and no Emp-ID. */
  empId?: string;
  type: NotificationType;
  title: string;
  body?: string;
  link?: string;
  at: string;
  read: boolean;
  /** Approvals and security alerts cannot be turned off (plan §17). */
  essential: boolean;
}

export interface NotificationPrefs {
  email: Partial<Record<NotificationType, boolean>>;
  dailySummary: boolean;
}

export const NOTIFICATION_GROUP: Record<NotificationType, "approvals" | "mentions" | "other"> = {
  task_assigned: "other", task_due_soon: "other", task_overdue: "other", task_reviewed: "other",
  extension_requested: "approvals", extension_answered: "other",
  leave_requested: "approvals", leave_answered: "other", correction_answered: "other",
  approval_waiting: "approvals", payroll_ready: "approvals", payslip_available: "other", scorecard_released: "other",
  security_alert: "other", sales_reply: "other", sales_follow_up: "other", sales_tool_problem: "other",
  message_mention: "mentions", announcement: "other", renewal_due: "other", invoice_overdue: "other",
  invoice_due: "other", invoice_draft_ready: "other", usage_alert: "other",
  message_new: "other", message_reply: "mentions", meeting_invited: "other", meeting_cancelled: "other",
  sales_daily_report: "other", sales_proof_requested: "other", sales_commission_decided: "other",
  daily_summary: "other",
};

export const ESSENTIAL_TYPES: NotificationType[] = ["approval_waiting", "payroll_ready", "leave_requested", "extension_requested", "security_alert"];

/* ---------------- Audit log (plan §17, §16 tamper-proof chain) ---------------- */

export type AuditAction =
  | "create" | "edit" | "delete" | "approve" | "reject" | "post" | "reverse" | "export"
  | "permission_change" | "lock" | "unlock" | "close" | "reopen" | "reveal" | "denied";

export interface AuditChange {
  field: string;
  from: string;
  to: string;
}

export interface AuditRecord {
  id: string;
  /** Position in the chain, 1-based. Null (live) for a row written in the last minute that is not linked into the chain yet. */
  seq: number | null;
  at: string;
  /** An Emp-ID, or "system" when no person did it. */
  empId: string;
  module: string;
  action: AuditAction;
  /** Live only: the stored action name, such as "finance.entry.approved". */
  rawAction?: string;
  /** Live only: a refused attempt is "denied". */
  outcome?: "success" | "denied";
  /** Live only: joins the row to the activity record. */
  requestId?: string;
  recordType: string;
  /** Empty when the row has no record number. */
  recordId: string;
  summary: string;
  changes?: AuditChange[];
  reason?: string;
  ip?: string;
  /** Fingerprint of this row including prevHash; a direct DB edit breaks the chain. Null while not chained yet. */
  hash: string | null;
  prevHash: string | null;
}

/** Why the integrity check failed (the server's five reasons). */
export type AuditFailureReason = "hash_mismatch" | "prev_hash_mismatch" | "gap" | "truncated" | "anchor_mismatch";

export interface AuditFilters {
  empId?: string;
  module?: string;
  action?: AuditAction | "";
  from?: string;
  to?: string;
  q?: string;
}

export interface AuditIntegrity {
  /** False only when the last check found a broken chain. */
  ok: boolean;
  /** Live: "never_checked" before the first check. Missing (mock) means ok or broken, as `ok` says. */
  status?: "ok" | "broken" | "never_checked";
  /** Null when no check has run yet. */
  checkedAt: string | null;
  rows: number;
  /** seq of the first broken row, if any */
  brokenAt?: number;
  reason?: AuditFailureReason;
  /** Live, broken only: the newest broken row and how many are broken (the check goes on past the first one). */
  newestBrokenAt?: number;
  brokenRows?: number;
  /** Whole hours since the last check (null before the first one). */
  checkAgeHours?: number | null;
  /** Rows not linked into the chain yet (new rows are linked within a minute). */
  waitingRows?: number;
  /** Live: the newest chain row the last check saw (the anchor). */
  headSeq?: number | null;
  headHash?: string | null;
}

/* ---------------- Backups ---------------- */

export interface BackupRun {
  id: string;
  at: string;
  kind: "daily" | "monthly";
  sizeMb: number;
  ok: boolean;
  durationMin: number;
  /** Live only. */
  status?: "running" | "succeeded" | "failed";
  /** Live only: the nightly job or "Back up now". */
  trigger?: "scheduled" | "manual";
}

/** What the server's automatic restore check looked at. */
export interface RestoreChecks {
  decrypted: boolean;
  sha256: boolean;
  tocEntries: number | null;
  filesOk?: boolean;
  restoredToScratch: boolean;
  auditChainOk: boolean | null;
}

export interface RestoreTest {
  at: string;
  ok: boolean;
  /** An Emp-ID, or "system" for the automatic check. */
  by: string;
  durationMin: number;
  note: string;
  /** Live only: the monthly automatic check, or a person's record of a real restore. */
  kind?: "automatic" | "manual";
  /** Live only: what the automatic check looked at (null for a person's record). */
  checks?: RestoreChecks | null;
}

/** What a person records after trying a real restore on a test server. */
export interface RestoreTestInput {
  ok: boolean;
  durationMin: number;
  note: string;
}

export interface BackupStatus {
  /** Null while no backup has finished. */
  lastBackupAt: string | null;
  ok: boolean;
  /** Null when nothing is scheduled (backups are not set up). */
  nextBackupAt: string | null;
  location: string;
  encrypted: boolean;
  dailyCopies: number;
  dailyKept: number;
  monthlyCopies: number;
  monthlyKept: number;
  recent: BackupRun[];
  lastRestoreTest: RestoreTest | null;
  restoreTests: RestoreTest[];
  /** Live: false when backups are switched off or the key or folder is missing. Missing (mock) means set up. */
  configured?: boolean;
  /** Live: true only when the newest successful backup also has a checked copy off-site. */
  offsite?: boolean;
  /** Live: a second server for the off-site copy is set up. */
  offsiteConfigured?: boolean;
  /** Live: when the off-site copy of the newest successful backup was checked on the second server. */
  offsiteCopiedAt?: string | null;
  /** Live: why the newest attempt to copy that backup off-site failed (a plain sentence from the server). */
  offsiteError?: string | null;
  /** Live: a backup is running now. */
  running?: boolean;
}

/* ---------------- Settings ---------------- */

export type SettingsSectionKey =
  | "company" | "schedule" | "holidays" | "leave-types" | "task-sizes" | "score-weights"
  | "approval-limits" | "currencies" | "finance-year" | "chart-of-accounts" | "account-roles" | "tax-slabs"
  | "security" | "alert-rules" | "sales" | "sales-tools" | "retention" | "backups";

export type SettingsValues = Record<string, unknown>;

export interface SettingsRecord {
  section: SettingsSectionKey;
  values: SettingsValues;
  /** Null (live) while nothing has been saved. */
  updatedAt: string | null;
  updatedBy: string | null;
  /** Live, stored sections only: the time of the last save, sent back exactly as it was read (null = nothing saved yet). */
  version?: string | null;
  /** Live: the values shown are the starting values. */
  isDefault?: boolean;
  /** Live: what the server says about this person. */
  canEdit?: boolean;
  /** Live: the server asks for "confirm again" when this section is saved. */
  starred?: boolean;
}

/** One earlier change of a section ("Recent changes"). */
export interface SettingsChange {
  id: string;
  at: string;
  /** An Emp-ID, or "system". */
  empId: string;
  reason?: string;
  changes?: AuditChange[];
}

/** A set of score weights, in WHOLE PERCENTS that add up to 100 (35, 25 ...). The performance screens use fractions (0.35) instead. */
export interface WeightsVersion {
  id: string;
  /** standard: Software Development, and Management · sales: the Sales department. */
  kind: "standard" | "sales";
  weights: Record<string, number>;
  effectiveFrom: string;
  /** Emp-ID of the Director who saved it; null = the starting version that came with the system (live only). */
  createdBy: string | null;
  note?: string;
  /** Live only: "Standard v2". */
  label?: string;
  /** Live only. */
  versionNo?: number;
  /** Live only: the department this set is for; absent = the company-wide set. */
  departmentId?: string;
  departmentName?: string;
}
