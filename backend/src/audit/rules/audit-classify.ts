/**
 * Which module an audit action belongs to, what kind of action it is, and one plain-English sentence for it (Module 12,
 * design 4.1). Pure: no Nest, no Prisma, no database.
 *
 *   classifyAudit('finance.entry.approved', 'success')   { module: 'Ledger', category: 'approve' }
 *   classifyAudit('access.denied', 'denied')              { module: 'Access', category: 'denied' }
 *   summarizeAudit({ action: 'org.level.changed', targetType: 'employee', targetId: 'ACV-0013', details: { before: { level: 5 }, after: { level: 3 } } })
 *                                                         'Changed the level of ACV-0013 (Level: 5 → 3)'
 *
 * MODULE comes from the first segments of the action (the longest matching prefix wins, so one action can be pulled out of its
 * family: `task.size_rules.*` and `payroll.tax_slabs.*` are Settings; `finance.settings.*` is Settings too, which the design did not
 * list but the Settings screen's own history needs). Unknown prefixes are `Other`.
 *
 * CATEGORY is the kind of action. Every action the code base writes is in `KNOWN_ACTIONS` with its own category and sentence (a test
 * scans the source for `action: '...'` literals, so a new action cannot be forgotten silently). Any other action gets the category
 * from its last word (created, approved, ...), and the outcome `denied` always forces `denied`. The fallback sentence is
 * "<Verb> <record type> <record id>" and never uses free text.
 *
 * SUMMARY: no personal names, only Emp-IDs and numbers (an audit row stores those). A row with exactly one changed field gets its
 * old and new value in brackets; `describeAudit` writes all the changes and the reason. Both expect details that were ALREADY
 * redacted (`audit-redact.ts`); `audit-present.ts` does the two in the right order.
 *
 * Signatures chosen where the design left them open: `classifyAudit(action, outcome)` returns the pair; `summarizeAudit(row)` takes
 * `{ action, targetType, targetId, outcome?, reason?, details? }`; module and category filters for the database are in `audit-search.ts`.
 */
import { changesFromAudit, type FieldDiff } from '../../activity/rules/activity-changes';

/** The modules of the audit screen's filter (frontend `AUDIT_MODULES`) plus `Other`. */
export const AUDIT_MODULES = [
  'Access', 'People', 'Tasks', 'Performance', 'Attendance', 'Payroll', 'Ledger', 'Statements', 'Billing', 'Sales', 'Integrations', 'Settings', 'Other',
] as const;
export type AuditModule = (typeof AUDIT_MODULES)[number];

/** The kinds of action (frontend `AuditAction` plus `denied`, the new one the server adds). */
export const AUDIT_CATEGORIES = [
  'create', 'edit', 'delete', 'approve', 'reject', 'post', 'reverse', 'export', 'permission_change', 'lock', 'unlock', 'close', 'reopen', 'reveal', 'denied',
] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

export type AuditOutcome = 'success' | 'denied';

/* ------------------------------------------------------------------ module */

/** `prefix` matches an action that equals it or starts with `prefix.`. The longest matching prefix decides. */
export const MODULE_PREFIXES: ReadonlyArray<{ prefix: string; module: AuditModule }> = [
  { prefix: 'access', module: 'Access' },
  { prefix: 'roles', module: 'Access' },
  { prefix: 'duty', module: 'Access' },
  { prefix: 'standin', module: 'Access' },
  { prefix: 'org', module: 'Access' },
  { prefix: 'auth', module: 'Access' },
  { prefix: 'activity', module: 'Access' },
  { prefix: 'employee', module: 'People' },
  { prefix: 'hire', module: 'People' },
  { prefix: 'task', module: 'Tasks' },
  { prefix: 'task.size_rules', module: 'Settings' },
  { prefix: 'scorecard', module: 'Performance' },
  { prefix: 'score_weights', module: 'Performance' },
  { prefix: 'attendance', module: 'Attendance' },
  { prefix: 'leave', module: 'Attendance' },
  { prefix: 'payroll', module: 'Payroll' },
  { prefix: 'payroll.tax_slabs', module: 'Settings' },
  { prefix: 'finance', module: 'Ledger' },
  { prefix: 'finance.settings', module: 'Settings' },
  { prefix: 'ledger', module: 'Ledger' },
  { prefix: 'sheet', module: 'Ledger' },
  { prefix: 'statements', module: 'Statements' },
  { prefix: 'billing', module: 'Billing' },
  { prefix: 'subscription', module: 'Billing' },
  { prefix: 'sales', module: 'Sales' },
  { prefix: 'integration', module: 'Integrations' },
  { prefix: 'integrations', module: 'Integrations' },
  { prefix: 'settings', module: 'Settings' },
  { prefix: 'audit', module: 'Settings' },
  { prefix: 'backup', module: 'Settings' },
  { prefix: 'notifications', module: 'Settings' },
];

function prefixMatches(action: string, prefix: string): boolean {
  return action === prefix || action.startsWith(`${prefix}.`);
}

/** The module of an action: the longest matching prefix, else `Other`. */
export function moduleOf(action: string): AuditModule {
  let best: { prefix: string; module: AuditModule } | null = null;
  for (const rule of MODULE_PREFIXES) {
    if (prefixMatches(action, rule.prefix) && (best === null || rule.prefix.length > best.prefix.length)) best = rule;
  }
  return best ? best.module : 'Other';
}

/* ------------------------------------------------------------------ category from the last word */

const CATEGORY_BY_LAST_WORD: Readonly<Record<string, AuditCategory>> = {
  created: 'create', uploaded: 'create', added: 'create', imported: 'create', requested: 'create', raised: 'create', recorded: 'create',
  updated: 'edit', changed: 'edit', renamed: 'edit', set: 'edit', assigned: 'edit',
  archived: 'delete', removed: 'delete', deactivated: 'delete', revoked: 'delete', ended: 'delete', cancelled: 'delete', stopped: 'delete', deleted: 'delete',
  approved: 'approve',
  rejected: 'reject', close_rejected: 'reject',
  posted: 'post',
  reversal_created: 'reverse',
  export: 'export', exported: 'export', downloaded: 'export',
  revealed: 'reveal', viewed: 'reveal', document_viewed: 'reveal',
  locked: 'lock',
  unlocked: 'unlock',
  closed: 'close',
  reopened: 'reopen',
  denied: 'denied', refused: 'denied', failed: 'denied',
};

/** Prefixes whose every action is a change of who may do what. */
const PERMISSION_PREFIXES = ['org.level', 'org.reporting_line', 'roles', 'duty'];

/** The category of an action NOT in the table, from its last word; `edit` when nothing matches (exported for the table's own test). */
export function categoryFromName(action: string): AuditCategory {
  if (PERMISSION_PREFIXES.some((p) => prefixMatches(action, p))) return 'permission_change';
  const last = action.slice(action.lastIndexOf('.') + 1);
  // the whole last word first (reversal_created, close_rejected), then its last part (entry_created, month_locked, welcome_email_failed)
  return CATEGORY_BY_LAST_WORD[last] ?? CATEGORY_BY_LAST_WORD[last.slice(last.lastIndexOf('_') + 1)] ?? 'edit';
}

/* ------------------------------------------------------------------ the table of every action the code base writes */

interface KnownAction {
  category: AuditCategory;
  /** The sentence. `{id}` is the record id, `{type}` the record type in words, `{section}` and `{field}` come from the details. */
  text: string;
}

/**
 * [action, category, sentence] for every action written by `AuditService.record` or `ExportRecorder` in Modules 1 to 16, the audit
 * rows the migrations write and the one the first set-up of a live system writes. A missing `{id}` is simply left out of the sentence.
 */
const TABLE: ReadonlyArray<readonly [string, AuditCategory, string]> = [
  // Access: refusals, accounts, levels, duties, stand-ins
  ['access.denied', 'denied', 'Blocked: tried to open or change {type} {id}'],
  ['roles.permissions.changed', 'permission_change', 'Changed the permissions of a role ({id})'],
  ['duty.assigned', 'permission_change', 'Gave a duty to {id}'],
  ['duty.ended', 'permission_change', 'Ended a duty of {id}'],
  ['standin.created', 'create', 'Named a stand-in for {id}'],
  ['standin.revoked', 'delete', 'Ended the stand-in {id}'],
  ['org.level.changed', 'permission_change', 'Changed the level of {id}'],
  ['org.reporting_line.changed', 'permission_change', 'Changed who {id} reports to'],
  ['org.department.created', 'create', 'Created department {id}'],
  ['org.department.updated', 'edit', 'Changed department {id}'],
  ['org.department.head_changed', 'edit', 'Changed the head of department {id}'],
  ['org.department.deactivated', 'delete', 'Closed department {id}'],
  ['org.office.created', 'create', 'Created office {id}'],
  ['org.office.updated', 'edit', 'Changed office {id}'],
  ['org.office.deactivated', 'delete', 'Closed office {id}'],
  ['auth.2fa.enabled', 'edit', 'Turned on two-step login for {id}'],
  ['auth.2fa.disabled', 'edit', 'Turned off two-step login for {id}'],
  ['auth.2fa.reset', 'edit', 'Reset the authenticator of {id}'],
  ['auth.2fa.too_many_failures', 'denied', 'Too many wrong two-step codes for {id}'],
  ['auth.account.locked', 'lock', 'Locked the account of {id}'],
  ['auth.account.unlocked', 'unlock', 'Unlocked the account of {id}'],
  ['auth.password.changed', 'edit', 'Changed the password of {id}'],
  ['auth.password.reset', 'edit', 'Reset the password of {id}'],
  ['auth.password.reset_requested', 'create', 'Asked for a password reset for {id}'],
  ['auth.password.temporary_set', 'edit', 'Set a temporary password for {id}'],
  ['auth.session.forced_logout', 'edit', 'Signed {id} out of every session'],
  ['auth.step_up', 'edit', 'Confirmed their password again'],
  ['auth.step_up.failed', 'denied', 'Failed to confirm their password again'],
  ['activity.alert.checked', 'edit', 'Checked security alert {id}'],
  ['activity.export_refused', 'denied', 'Refused to record an export of {type} {id}'],
  // People
  ['employee.created', 'create', 'Added employee {id}'],
  ['employee.profile.updated', 'edit', 'Changed the {section} details of {id}'],
  ['employee.pay.updated', 'edit', 'Changed the pay details of {id}'],
  ['employee.photo.updated', 'edit', 'Changed the photo of {id}'],
  ['employee.document.uploaded', 'create', 'Added a document to {id}'],
  ['employee.document.downloaded', 'export', 'Downloaded a document of {id}'],
  ['employee.document.archived', 'delete', 'Archived a document of {id}'],
  ['employee.sensitive.revealed', 'reveal', 'Viewed a protected detail ({field}) of {id}'],
  ['employee.offboarding.set', 'edit', 'Set the last working day of {id}'],
  ['employee.offboarding.rescheduled', 'edit', 'Moved the last working day of {id}'],
  ['employee.offboarding.cancelled', 'delete', 'Cancelled the leaving of {id}'],
  ['employee.offboarded', 'close', 'Recorded that {id} has left'],
  ['employee.welcome_email_failed', 'denied', 'The welcome email to {id} could not be sent'],
  ['hire.requested', 'create', 'Asked to hire a new employee ({id})'],
  ['hire.approved', 'approve', 'Approved the hiring of {id}'],
  ['hire.rejected', 'reject', 'Rejected the hire request {id}'],
  // Tasks
  ['task.created', 'create', 'Created task {id}'],
  ['task.updated', 'edit', 'Changed task {id}'],
  ['task.start', 'edit', 'Started task {id}'],
  ['task.submit', 'edit', 'Handed in task {id} for review'],
  ['task.review', 'edit', 'Started reviewing task {id}'],
  ['task.approve', 'approve', 'Approved task {id}'],
  ['task.rework', 'reject', 'Sent task {id} back for rework'],
  ['task.hold', 'edit', 'Put task {id} on hold'],
  ['task.resume', 'edit', 'Resumed task {id}'],
  ['task.cancel', 'delete', 'Cancelled task {id}'],
  ['task.done', 'approve', 'Marked task {id} done'],
  ['task.reopen', 'reopen', 'Reopened task {id}'],
  ['task.deadline.changed', 'edit', 'Changed the deadline of task {id}'],
  ['task.extension.requested', 'create', 'Asked for more time on task {id}'],
  ['task.extension.approved', 'approve', 'Gave more time on task {id}'],
  ['task.extension.rejected', 'reject', 'Refused more time on task {id}'],
  ['task.handover', 'edit', 'Handed over the tasks of {id}'],
  ['task.comment.added', 'create', 'Commented on task {id}'],
  ['task.attachment.added', 'create', 'Attached a file to task {id}'],
  ['task.attachment.archived', 'delete', 'Removed a file from task {id}'],
  ['task.attachment.downloaded', 'export', 'Downloaded a file of task {id}'],
  ['task.repeat.stopped', 'delete', 'Stopped the repeating task {id}'],
  ['task.size_rules.changed', 'edit', 'Changed the rules of task size {id}'],
  // Performance
  ['scorecard.drafted', 'create', 'Drafted the scorecard {id}'],
  ['scorecard.remark', 'edit', 'Wrote a remark on the scorecard {id}'],
  ['scorecard.released', 'approve', 'Released the scorecard {id}'],
  ['scorecard.acknowledged', 'approve', 'Acknowledged the scorecard {id}'],
  ['scorecard.dispute.raised', 'create', 'Disputed the scorecard {id}'],
  ['scorecard.dispute.decided', 'approve', 'Decided the dispute on scorecard {id}'],
  ['settings.score_weights.created', 'create', 'Saved a new set of score weights ({id})'],
  // Attendance and leave
  ['attendance.checked_in', 'create', 'Checked in'],
  ['attendance.checked_out', 'edit', 'Checked out'],
  ['attendance.auto_closed', 'close', 'Closed a missing check-out automatically'],
  ['attendance.check_in_refused', 'denied', 'Check-in refused ({id})'],
  ['attendance.correction_requested', 'create', 'Asked to correct attendance ({id})'],
  ['attendance.correction_approved', 'approve', 'Approved an attendance correction ({id})'],
  ['attendance.correction_rejected', 'reject', 'Rejected an attendance correction ({id})'],
  ['attendance.correction_cancelled', 'delete', 'Cancelled an attendance correction ({id})'],
  ['attendance.month_locked', 'lock', 'Locked attendance for {id}'],
  ['attendance.auto_checked_out', 'close', 'Checked out automatically after 30 minutes without activity ({id})'],
  ['attendance.auto_check_out_skipped', 'denied', 'Automatic check-out skipped: the month is locked ({id})'],
  ['attendance.close_day_retired', 'close', 'An old 2:00 AM attendance close did nothing (retired) ({id})'],
  ['attendance.session_unclosed_at_lock', 'lock', 'Marked an open attendance session unclosed when the month was locked ({id})'],
  ['leave.requested', 'create', 'Asked for leave {id}'],
  ['leave.recorded_without_approver', 'create', 'Recorded leave {id} with no approver above the person'],
  ['leave.approved', 'approve', 'Approved leave {id}'],
  ['leave.rejected', 'reject', 'Rejected leave {id}'],
  ['leave.cancelled', 'delete', 'Cancelled leave {id}'],
  // Payroll
  ['payroll.run.created', 'create', 'Started payroll run {id}'],
  ['payroll.run.calculated', 'edit', 'Calculated payroll run {id}'],
  ['payroll.run.prepared', 'edit', 'Prepared payroll run {id}'],
  ['payroll.run.reviewed', 'edit', 'Reviewed payroll run {id}'],
  ['payroll.run.approved', 'approve', 'Approved payroll run {id}'],
  ['payroll.run.returned', 'reject', 'Sent payroll run {id} back'],
  ['payroll.run.paid', 'post', 'Recorded payment of payroll run {id}'],
  ['payroll.run.viewed', 'reveal', 'Opened the figures of payroll run {id}'],
  ['payroll.item.added', 'create', 'Added a line to payroll run {id}'],
  ['payroll.item.removed', 'delete', 'Removed a line from payroll run {id}'],
  ['payroll.adjustment.created', 'create', 'Added a payroll adjustment ({id})'],
  ['payroll.advance.created', 'create', 'Recorded a salary advance ({id})'],
  ['payroll.bank_sheet.exported', 'export', 'Exported the bank transfer sheet of payroll run {id}'],
  ['payroll.payslip.viewed', 'reveal', 'Opened a payslip of {id}'],
  ['payroll.salary_entry.reposted', 'post', 'Posted the salary entry of payroll run {id} again'],
  ['payroll.tax_slabs.created', 'create', 'Saved a new set of tax slabs ({id})'],
  // The fixed salary payroll (the entries above stay so that earlier history still reads well).
  ['payroll.month.created', 'create', 'Opened the payroll of {id}'],
  ['payroll.month.refreshed', 'edit', 'Refreshed the payroll of {id}'],
  ['payroll.month.locked', 'approve', 'Locked the payroll of {id}'],
  ['payroll.month.reopened', 'edit', 'Opened the payroll of {id} again'],
  ['payroll.month.paid_all', 'post', 'Marked every open salary of {id} paid'],
  ['payroll.line.updated', 'edit', 'Changed a salary line of {id}'],
  ['payroll.line.removed', 'delete', 'Removed a salary line from {id}'],
  ['payroll.line.paid', 'post', 'Marked a salary of {id} paid'],
  ['payroll.line.unpaid', 'edit', 'Took back the paid mark of a salary of {id}'],
  ['payroll.report.exported', 'export', 'Exported the payroll report of {id}'],
  ['payroll.payslip.downloaded', 'reveal', 'Downloaded a payslip of {id}'],
  ['payroll.salaries.viewed', 'reveal', 'Opened the list of fixed salaries'],
  // Ledger (finance)
  ['finance.account.created', 'create', 'Created ledger account {id}'],
  ['finance.account.updated', 'edit', 'Changed ledger account {id}'],
  ['finance.account.notes_updated', 'edit', 'Changed the note on ledger account {id}'],
  ['finance.bank_account.created', 'create', 'Created bank account {id}'],
  ['finance.bank_account.details_changed', 'edit', 'Changed the bank details of account {id}'],
  ['finance.bank_number.revealed', 'reveal', 'Viewed the bank number of account {id}'],
  ['finance.bill.created', 'create', 'Created bill {id}'],
  ['finance.bill.notes_updated', 'edit', 'Changed the note on bill {id}'],
  ['finance.bill.updated', 'edit', 'Changed bill {id}'],
  ['finance.bill.cancelled', 'delete', 'Deleted bill {id}'],
  ['finance.invoice.updated', 'edit', 'Changed invoice {id}'],
  ['finance.payment.removed', 'delete', 'Took back a payment recorded by mistake ({id})'],
  ['finance.receipt.removed', 'delete', 'Removed an attachment ({id})'],
  ['finance.entry.finalized', 'post', 'Finalized journal entry {id}'],
  ['finance.entry.draft_deleted', 'delete', 'Deleted draft journal entry {id}'],
  ['finance.entry.reopened', 'reopen', 'Opened journal entry {id} again to change it'],
  ['finance.entry.deleted', 'delete', 'Deleted finalized journal entry {id}'],
  ['finance.entry.linked', 'edit', 'Linked a record to journal entry {id}'],
  ['finance.entry.unlinked', 'edit', 'Removed a record link from journal entry {id}'],
  ['statements.manual.created', 'create', 'Started a prepared financial statement ({id})'],
  ['statements.manual.updated', 'edit', 'Changed a prepared financial statement ({id})'],
  ['statements.manual.finalized', 'close', 'Made a prepared financial statement final ({id})'],
  ['statements.manual.reopened', 'reopen', 'Reopened a prepared financial statement ({id})'],
  ['statements.manual.removed', 'delete', 'Deleted a draft financial statement ({id})'],
  ['billing.subscription.removed', 'delete', 'Deleted subscription {id}'],
  ['billing.subscription.cost_removed', 'delete', 'Removed a month of costs of subscription {id}'],
  ['finance.daily_expense.added', 'create', 'Added a daily expense ({id})'],
  ['finance.daily_expense.updated', 'edit', 'Changed a daily expense ({id})'],
  ['finance.daily_expense.removed', 'delete', 'Removed a daily expense ({id})'],
  ['finance.daily_expense.invoice_uploaded', 'create', 'Attached an invoice to a daily expense ({id})'],
  ['finance.daily_expense.invoice_downloaded', 'export', 'Downloaded the invoice of a daily expense ({id})'],
  ['finance.daily_expenses.recorded', 'create', 'Recorded the daily expenses of {id} in the books'],
  ['finance.entry.created', 'create', 'Created journal entry {id}'],
  ['finance.entry.updated', 'edit', 'Changed journal entry {id}'],
  ['finance.entry.submitted', 'edit', 'Sent journal entry {id} for approval'],
  ['finance.entry.approved', 'approve', 'Approved journal entry {id}'],
  ['finance.entry.rejected', 'reject', 'Rejected journal entry {id}'],
  ['finance.entry.reversal_created', 'reverse', 'Reversed journal entry {id}'],
  ['finance.entry.correction_created', 'reverse', 'Corrected journal entry {id} with a reversal and a new entry'],
  ['finance.entry.owner_notified', 'edit', 'Told the Owner about journal entry {id}'],
  ['finance.export', 'export', 'Exported the ledger ({id})'],
  ['finance.invoice.created', 'create', 'Created invoice {id}'],
  ['finance.invoice.document_viewed', 'reveal', 'Opened the document of invoice {id}'],
  ['finance.party.created', 'create', 'Added a customer or supplier ({id})'],
  ['finance.party.updated', 'edit', 'Changed a customer or supplier ({id})'],
  ['finance.party.archived', 'delete', 'Archived a customer or supplier ({id})'],
  ['finance.payment.received', 'create', 'Recorded a payment received ({id})'],
  ['finance.payment.made', 'create', 'Recorded a payment made ({id})'],
  ['finance.payment.notes_updated', 'edit', 'Changed the note on a payment ({id})'],
  ['finance.period.close_requested', 'close', 'Asked to close the month {id}'],
  ['finance.period.closed', 'close', 'Closed the month {id}'],
  ['finance.period.close_rejected', 'reject', 'Refused to close the month {id}'],
  ['finance.period.reopened', 'reopen', 'Reopened the month {id}'],
  ['finance.period.notes_updated', 'edit', 'Changed the note on the month {id}'],
  ['finance.project.created', 'create', 'Created project {id}'],
  ['finance.project.updated', 'edit', 'Changed project {id}'],
  ['finance.rate.created', 'create', 'Saved an exchange rate ({id})'],
  ['finance.receipt.uploaded', 'create', 'Attached a receipt to {id}'],
  ['finance.receipt.downloaded', 'export', 'Downloaded a receipt of {id}'],
  ['finance.revaluation.created', 'create', 'Revalued foreign-currency balances for {id}'],
  ['finance.settings.changed', 'edit', 'Changed the finance settings'],
  ['finance.statement.imported', 'create', 'Imported a bank statement into account {id}'],
  ['finance.statement.entry_created', 'create', 'Created an entry from bank statement line {id}'],
  ['finance.statement.matched', 'edit', 'Matched bank statement line {id}'],
  ['finance.statement.unmatched', 'edit', 'Unmatched bank statement line {id}'],
  ['finance.transfer.created', 'create', 'Recorded a transfer between accounts ({id})'],
  ['finance.sheet.imported', 'create', 'Imported entries from a spreadsheet'],
  ['finance.sheet.view_saved', 'create', 'Saved a spreadsheet view'],
  ['finance.sheet.view_updated', 'edit', 'Changed a spreadsheet view'],
  ['finance.sheet.view_deleted', 'delete', 'Deleted a spreadsheet view'],
  ['sheet.exported', 'export', 'Exported the spreadsheet ({id})'],
  // Statements (Module 10)
  ['statements.marked_final', 'close', 'Marked a financial statement final ({id})'],
  ['statements.snapshot_created', 'create', 'Saved the statements of the closed month {id}'],
  ['statements.snapshot_backfilled', 'create', 'Saved the statements of the closed month {id} (repair)'],
  ['statements.exported', 'export', 'Exported a financial statement ({id})'],
  ['statements.copy_created', 'create', 'Saved an edited copy of a financial statement ({id})'],
  ['statements.copy_updated', 'edit', 'Changed an edited copy of a financial statement ({id})'],
  ['statements.copy_deleted', 'delete', 'Deleted an edited copy of a financial statement ({id})'],
  // Settings (Module 7 and Module 12)
  ['settings.work_schedule.created', 'create', 'Saved a new working-hours rule'],
  ['settings.holiday.created', 'create', 'Added a holiday'],
  ['settings.holiday.renamed', 'edit', 'Renamed a holiday'],
  ['settings.holiday.archived', 'delete', 'Removed a holiday'],
  ['settings.leave_type.created', 'create', 'Added leave type {id}'],
  ['settings.leave_type.updated', 'edit', 'Changed leave type {id}'],
  ['settings.leave_type.archived', 'delete', 'Removed leave type {id}'],
  ['settings.leave_entitlement.set', 'edit', 'Set a yearly leave balance ({id})'],
  ['settings.office_network.created', 'create', 'Added an office network'],
  ['settings.office_network.archived', 'delete', 'Removed an office network'],
  // Audit, backup (Module 12)
  ['audit.exported', 'export', 'Exported the audit log'],
  ['audit.integrity.failed', 'edit', 'The audit log check found a problem'],
  ['backup.offsite.copied', 'create', 'Copied a backup to the off-site server ({id})'],
  ['backup.offsite.failed', 'edit', 'The off-site copy of a backup failed ({id})'],
  ['backup.offsite.removed', 'delete', 'Removed an old backup from the off-site server ({id})'],
  ['backup.offsite.remove_failed', 'edit', 'Could not remove an old backup from the off-site server ({id})'],
  ['backup.run.requested', 'create', 'Started a backup by hand'],
  ['backup.restore_test.requested', 'create', 'Started a restore check'],
  ['backup.restore_test.recorded', 'create', 'Recorded the result of a restore test'],
  // Ledger
  ['finance.account_role.assigned', 'edit', 'Gave an account role to ledger account {id}'],
  ['finance.invoice.draft_created', 'create', 'Created draft invoice {id}'],
  ['finance.invoice.draft_updated', 'edit', 'Changed draft invoice {id}'],
  ['finance.invoice.issued', 'edit', 'Issued invoice {id}'],
  ['finance.invoice.cancelled', 'delete', 'Cancelled invoice {id}'],
  ['finance.invoice.restored', 'edit', 'Restored invoice {id} after its cancellation was refused'],
  // Billing (Module 13)
  ['billing.customer.created', 'create', 'Added a billing customer ({id})'],
  ['billing.customer.updated', 'edit', 'Changed a billing customer ({id})'],
  ['billing.customer.reviewed', 'edit', 'Checked a billing customer made from a deal ({id})'],
  ['billing.daily.failed', 'edit', 'A step of the daily billing run failed ({type} {id})'],
  ['billing.deal_handover.needs_client', 'edit', 'A won deal waits for its billing client ({id})'],
  ['billing.deal_handover.resolved', 'edit', 'Chose the billing client of deal {id}'],
  ['billing.invoice.document_viewed', 'reveal', 'Opened the document of invoice {id}'],
  ['billing.invoice.email_queued', 'edit', 'Queued the email of invoice {id}'],
  ['billing.invoice.reopened', 'reopen', 'Reopened invoice {id} after a payment was reversed'],
  ['billing.invoice.internal_notes_updated', 'edit', 'Changed the internal note on invoice {id}'],
  ['billing.invoices.exported', 'export', 'Exported the list of invoices'],
  ['billing.recurring.created', 'create', 'Set up recurring billing ({id})'],
  ['billing.recurring.stopped', 'delete', 'Stopped recurring billing ({id})'],
  ['billing.subscription.created', 'create', 'Added subscription {id}'],
  ['billing.subscription.updated', 'edit', 'Changed the details of subscription {id}'],
  ['billing.subscription.renewed', 'edit', 'Renewed subscription {id}'],
  ['billing.subscription.changed', 'edit', 'Changed the plan or cost of subscription {id}'],
  ['billing.subscription.cancelled', 'delete', 'Cancelled subscription {id}'],
  ['billing.subscription.usage_recorded', 'create', 'Recorded the usage of subscription {id}'],
  ['billing.subscription.cost_recorded', 'create', 'Recorded a month of costs of subscription {id}'],
  // Communication (Module 14): the audit screen has no module for it, so it shows as Other
  ['comms.announcement.published', 'edit', 'Published an announcement ({id})'],
  ['comms.announcement.pinned', 'edit', 'Pinned an announcement ({id})'],
  ['comms.announcement.unpinned', 'edit', 'Unpinned an announcement ({id})'],
  ['comms.conversation.created', 'create', 'Started a conversation ({id})'],
  ['comms.conversation.updated', 'edit', 'Changed a conversation ({id})'],
  ['comms.conversation.archived', 'delete', 'Archived a conversation ({id})'],
  ['comms.member.added', 'create', 'Added people to a conversation ({id})'],
  ['comms.member.left', 'edit', 'Left a conversation ({id})'],
  ['comms.member.removed', 'delete', 'Removed a person from a conversation ({id})'],
  ['comms.moderator.added', 'create', 'Made a person a moderator of a conversation ({id})'],
  ['comms.moderator.removed', 'delete', 'Ended a moderator role in a conversation ({id})'],
  ['comms.message.edited', 'edit', 'Edited a message ({id})'],
  ['comms.message.deleted', 'delete', 'Deleted their own message ({id})'],
  ['comms.message.removed', 'delete', "Removed another person's message ({id})"],
  ['comms.message.pinned', 'edit', 'Pinned a message ({id})'],
  ['comms.message.unpinned', 'edit', 'Unpinned a message ({id})'],
  ['comms.message.task_linked', 'edit', 'Linked a task to a message ({id})'],
  ['comms.message.task_unlinked', 'edit', 'Unlinked a task from a message ({id})'],
  ['comms.meeting.created', 'create', 'Set up a meeting ({id})'],
  ['comms.meeting.updated', 'edit', 'Changed a meeting ({id})'],
  ['comms.meeting.invited', 'edit', 'Invited more people to a meeting ({id})'],
  ['comms.meeting.cancelled', 'delete', 'Cancelled a meeting ({id})'],
  ['comms.meeting.task_linked', 'edit', 'Linked a task to a meeting ({id})'],
  ['comms.meeting.task_unlinked', 'edit', 'Unlinked a task from a meeting ({id})'],
  ['comms.file.uploaded', 'create', 'Shared a file ({id})'],
  ['comms.file.downloaded', 'export', 'Downloaded a shared file ({id})'],
  ['comms.file.blocked', 'edit', 'The virus check blocked a shared file ({id})'],
  ['comms.file.discarded', 'delete', 'Discarded a file that was never sent ({id})'],
  // Sales (Module 15)
  ['sales.company.created', 'create', 'Added a sales company ({id})'],
  ['sales.company.updated', 'edit', 'Changed a sales company ({id})'],
  ['sales.lead.created', 'create', 'Added a lead ({id})'],
  ['sales.lead.updated', 'edit', 'Changed a lead ({id})'],
  ['sales.lead.reassigned', 'edit', 'Gave a lead to another person ({id})'],
  ['sales.lead.archived', 'delete', 'Archived an inactive lead ({id})'],
  ['sales.lead.do_not_contact', 'edit', 'Marked a lead as do not contact ({id})'],
  ['sales.leads.import_previewed', 'edit', 'Previewed an import of leads ({id})'],
  ['sales.leads.imported', 'create', 'Imported leads from a file ({id})'],
  ['sales.duplicate_check.limited', 'edit', 'Too many checks for duplicate leads in a short time'],
  ['sales.dnc.added', 'create', 'Added an address to the do-not-contact list ({id})'],
  ['sales.deal.created', 'create', 'Created deal {id}'],
  ['sales.deal.updated', 'edit', 'Changed deal {id}'],
  ['sales.deal.moved', 'edit', 'Moved deal {id} to another stage'],
  ['sales.deal.follow_up_done', 'edit', 'Marked a follow-up done on deal {id}'],
  ['sales.deal.won_requested', 'create', 'Asked to confirm deal {id} as won'],
  ['sales.deal.won_confirmed', 'approve', 'Confirmed deal {id} as won'],
  ['sales.deal.won_confirmed_exception', 'approve', 'Confirmed deal {id} as won by exception'],
  ['sales.deal.won_rejected', 'reject', 'Sent back the won request of deal {id}'],
  ['sales.deal.won_rejected_exception', 'reject', 'Sent back the won request of deal {id} by exception'],
  ['sales.daily_log.saved', 'edit', 'Saved a daily sales log ({id})'],
  ['sales.proof.requested', 'create', 'Asked for proof of a day of sales work ({id})'],
  ['sales.proof.answered', 'edit', 'Answered a request for proof of sales work ({id})'],
  ['sales.proof.closed', 'close', 'Closed a request for proof of sales work ({id})'],
  ['sales.targets.daily_set', 'edit', 'Set the daily sales targets of {id}'],
  ['sales.targets.monthly_set', 'edit', 'Set the monthly sales targets of {id}'],
  ['sales.offboarding.reassigned', 'edit', 'Handed over the sales work of {id}'],
  ['sales.offboarding.no_recipient', 'edit', 'Nobody could take over the sales work of {id}'],
  ['sales.commission.baseline_recorded', 'create', 'Recorded the starting point of sales commission'],
  ['sales.commission.rule_set', 'edit', 'Set a new sales commission rate (version {id})'],
  ['sales.commission.recorded', 'create', 'Recorded a sales commission line ({id})'],
  ['sales.commission.calculated', 'edit', 'Calculated a sales commission line ({id})'],
  ['sales.commission.skipped', 'edit', 'No commission line was made for deal {id}'],
  ['sales.commission.approved', 'approve', 'Approved a sales commission line ({id})'],
  ['sales.commission.rejected', 'reject', 'Rejected a sales commission line ({id})'],
  ['sales.commission.held', 'edit', 'Put a sales commission line on hold ({id})'],
  ['sales.commission.leaver_decided', 'edit', 'Decided the commission of a person who left ({id})'],
  // Sales tool integrations (Module 16)
  ['integrations.key.saved', 'edit', 'Saved a new key for the {id} connection'],
  ['integrations.changed', 'edit', 'Changed the {id} connection'],
  ['integrations.removed', 'delete', 'Removed the {id} connection'],
  ['integrations.account.created', 'create', 'Added an account to the {id} connection'],
  ['integrations.account.removed', 'delete', 'Removed an account from the {id} connection'],
  ['integrations.tested', 'edit', 'Tested a sales tool connection ({id})'],
  ['integrations.sync_now', 'edit', 'Started a sync by hand ({id})'],
  ['integrations.mailbox.added', 'create', 'Added an outreach mailbox ({id})'],
  ['integrations.mailbox.paused', 'edit', 'Paused an outreach mailbox ({id})'],
  ['integrations.mailbox.resumed', 'edit', 'Resumed an outreach mailbox ({id})'],
  ['integrations.mailbox.login_changed', 'edit', 'Changed the login of an outreach mailbox ({id})'],
  ['integrations.mailbox.removed', 'delete', 'Removed an outreach mailbox ({id})'],
  ['integrations.user.linked', 'edit', 'Linked a tool user to an employee ({id})'],
  ['integrations.user.unlinked', 'edit', 'Closed the link of a tool user to an employee ({id})'],
  ['integrations.lead.imported', 'create', 'Imported a lead from a sales tool ({id})'],
  ['integrations.emails.verified', 'edit', 'Sent lead emails to be verified ({id})'],
  ['integrations.count.flagged', 'edit', 'Flagged a synced sales count as wrong ({id})'],
  ['integrations.count.decided', 'edit', 'Decided a flagged sales count ({id})'],
  // Notifications, module settings (Cycle 3) and the first set-up of a live system
  ['notifications.prefs.changed', 'edit', 'Changed the email choices of {id}'],
  ['settings.module.changed', 'edit', 'Changed the settings of the {id} module'],
  ['system.bootstrap.completed', 'edit', 'Set up the system for the first time'],
];

export const KNOWN_ACTIONS: ReadonlyMap<string, KnownAction> = new Map(
  TABLE.map(([action, category, text]): [string, KnownAction] => [action, { category, text }]),
);

/** True for an action in the table (or one of the generic `settings.<section>.changed` rows of Module 12). */
export function isKnownAction(action: string): boolean {
  return KNOWN_ACTIONS.has(action) || SETTINGS_CHANGED.test(action);
}

/** Module 12 writes `settings.<section with underscores>.changed` for every stored section (alert_rules, company, retention). */
const SETTINGS_CHANGED = /^settings\.([a-z][a-z_]*)\.changed$/;

/** The actions in a category, from the table (the database filter for a category uses this plus the default rule, see `audit-search.ts`). */
export function knownActionsOfCategory(category: AuditCategory): string[] {
  return [...KNOWN_ACTIONS].filter(([, k]) => k.category === category).map(([action]) => action);
}

/* ------------------------------------------------------------------ classify */

/** The module and the category of an audit row. The outcome `denied` always gives `denied`. */
export function classifyAudit(action: string, outcome: AuditOutcome = 'success'): { module: AuditModule; category: AuditCategory } {
  const module = moduleOf(action);
  if (outcome === 'denied') return { module, category: 'denied' };
  const known = KNOWN_ACTIONS.get(action);
  if (known) return { module, category: known.category };
  if (SETTINGS_CHANGED.test(action)) return { module, category: 'edit' };
  return { module, category: categoryFromName(action) };
}

/* ------------------------------------------------------------------ summary */

/** The verb of the fallback sentence, per category. */
export const CATEGORY_VERB: Readonly<Record<AuditCategory, string>> = {
  create: 'Created',
  edit: 'Changed',
  delete: 'Removed',
  approve: 'Approved',
  reject: 'Rejected',
  post: 'Posted',
  reverse: 'Reversed',
  export: 'Exported',
  permission_change: 'Changed permissions on',
  lock: 'Locked',
  unlock: 'Unlocked',
  close: 'Closed',
  reopen: 'Reopened',
  reveal: 'Viewed',
  denied: 'Blocked an attempt on',
};

/** The reasons a refusal is written with, in words. Other reasons are shown as plain words from the code. */
export const DENIED_REASON_TEXT: Readonly<Record<string, string>> = {
  unauthenticated: 'not signed in',
  origin_not_allowed: 'request came from a site that is not allowed',
  missing_permission: 'the person does not have the permission',
  out_of_scope: 'the person is outside their reach',
  step_up_required: 'the person did not confirm their password again',
  activity_not_allowed: 'activity of this person may not be opened',
  own_alert: 'a person may not decide their own alert',
  not_above_person: 'the person is not above the other person',
  not_own_session: 'a session of someone else',
  level_not_assignable: 'a level that cannot be given',
};

/** What a summary needs of an audit row. */
export interface AuditSummaryInput {
  action: string;
  targetType: string;
  targetId: string | null;
  outcome?: AuditOutcome;
  reason?: string | null;
  /** Already redacted. */
  details?: unknown;
}

/** A record id or type made safe for one line of text: no control characters, at most 60 characters. */
function safeWord(value: string | null | undefined): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length > 60 ? `${cleaned.slice(0, 59)}…` : cleaned;
}

const typeInWords = (targetType: string) => safeWord(targetType.replace(/_/g, ' ')).toLowerCase();

/** A short word from the details (the profile section, the revealed field). Anything but plain letters and spaces is dropped. */
function detailWord(details: unknown, key: string): string {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return '';
  const value = (details as Record<string, unknown>)[key];
  return typeof value === 'string' && /^[A-Za-z][A-Za-z _-]{0,30}$/.test(value) ? value.replace(/[_-]+/g, ' ').toLowerCase() : '';
}

function fill(text: string, row: AuditSummaryInput): string {
  // One pass with a function replacer: a record id such as "$&" or "{type}" must never be read as a pattern or filled again.
  return text
    .replace(/\{(id|type|section|field)\}/g, (_match, key: string) => {
      if (key === 'id') return safeWord(row.targetId);
      if (key === 'type') return typeInWords(row.targetType);
      return detailWord(row.details, key);
    })
    .replace(/\(\s*\)/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.)])/g, '$1')
    .trim();
}

/** The sentence of an action, without changes or reason: the table text, the settings pattern, or the safe fallback. */
export function sentenceFor(row: AuditSummaryInput): string {
  const outcome = row.outcome ?? 'success';
  const known = KNOWN_ACTIONS.get(row.action);
  let sentence: string;
  if (known) {
    sentence = fill(known.text, row);
  } else {
    const settings = SETTINGS_CHANGED.exec(row.action);
    if (settings) {
      sentence = `Changed the ${settings[1].replace(/_/g, ' ')} settings`;
    } else {
      const { category } = classifyAudit(row.action, outcome);
      sentence = fill(`${CATEGORY_VERB[category]} {type} {id}`, row);
    }
  }
  if (outcome === 'denied' && row.reason && DENIED_REASON_TEXT[row.reason] && row.action === 'access.denied') {
    sentence = `${sentence} (${DENIED_REASON_TEXT[row.reason]})`;
  }
  return sentence;
}

const MAX_SUMMARY_VALUE = 40;

function shortValue(value: string): string {
  const v = safeWord(value);
  const shown = v === '' ? 'empty' : v;
  return shown.length > MAX_SUMMARY_VALUE ? `${shown.slice(0, MAX_SUMMARY_VALUE - 1)}…` : shown;
}

/** One change as text: "Level: 5 → 3". */
export function changeText(change: FieldDiff): string {
  return `${change.field}: ${shortValue(change.from)} → ${shortValue(change.to)}`;
}

/** One line for the audit table: the sentence, with the old and new value in brackets when exactly one field changed. */
export function summarizeAudit(row: AuditSummaryInput): string {
  const sentence = sentenceFor(row);
  const changes = changesFromAudit(row.details);
  if (changes.length === 1 && changes[0].to !== 'changed') return `${sentence} (${changeText(changes[0])})`;
  return sentence;
}

/** The long form (notifications, the Owner's email): the sentence, every change and the reason. */
export function describeAudit(row: AuditSummaryInput): string {
  const parts = [sentenceFor(row)];
  const changes = changesFromAudit(row.details);
  if (changes.length > 0) parts.push(changes.map((c) => (c.to === 'changed' ? c.field : changeText(c))).join('; '));
  const reason = safeWord(row.reason);
  if (reason !== '' && !(row.action === 'access.denied' && DENIED_REASON_TEXT[reason])) parts.push(`Reason: ${reason}`);
  return parts.join('. ');
}

/* ------------------------------------------------------------------ who may see the row at all */

type Permissions = ReadonlySet<string> | readonly string[];

const has = (perms: Permissions, key: string): boolean => (Array.isArray(perms) ? (perms as readonly string[]).includes(key) : (perms as ReadonlySet<string>).has(key));
const hasAny = (perms: Permissions, keys: readonly string[]): boolean => keys.some((k) => has(perms, k));

/**
 * Belt and braces for a future `audit.view` grant: a viewer needs the matching finance or pay right to see finance and pay rows.
 * Ledger rows need `finance.view`, Statements rows `statements.view` or `finance.view`, Payroll rows `payroll.view`, Billing rows
 * `billing.view`, and the pay rows of an employee (`employee.pay.*`) `people.view_pay` or `payroll.view`. The Owner and the
 * Director hold all of these, so today this filters nothing; it stops a later grant from leaking finance or salary rows.
 */
export function auditRowVisible(perms: Permissions, action: string): boolean {
  if (prefixMatches(action, 'employee.pay')) return hasAny(perms, ['people.view_pay', 'payroll.view']);
  switch (moduleOf(action)) {
    case 'Ledger':
      return has(perms, 'finance.view');
    case 'Statements':
      return hasAny(perms, ['statements.view', 'finance.view']);
    case 'Payroll':
      return has(perms, 'payroll.view');
    case 'Billing':
      return has(perms, 'billing.view');
    default:
      return true;
  }
}
