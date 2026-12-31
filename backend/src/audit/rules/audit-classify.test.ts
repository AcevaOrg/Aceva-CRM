import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renewalDecisionSchema } from '@aceva/contracts';
import { DUTY_SEEDS, ROLE_SEEDS } from '../../../prisma/permission-catalogue';
import {
  AUDIT_CATEGORIES,
  AUDIT_MODULES,
  CATEGORY_VERB,
  DENIED_REASON_TEXT,
  KNOWN_ACTIONS,
  MODULE_PREFIXES,
  auditRowVisible,
  categoryFromName,
  changeText,
  classifyAudit,
  describeAudit,
  isKnownAction,
  knownActionsOfCategory,
  moduleOf,
  sentenceFor,
  summarizeAudit,
  type AuditCategory,
  type AuditModule,
} from './audit-classify';

/**
 * Every action the code base writes, with the module and category it must get. Written by hand here (and checked against the
 * source below), so a change to the table in the rules file has to be made twice.
 */
const EXPECTED: Record<string, [AuditModule, AuditCategory]> = {
  'access.denied': ['Access', 'denied'],
  'roles.permissions.changed': ['Access', 'permission_change'],
  'duty.assigned': ['Access', 'permission_change'],
  'duty.ended': ['Access', 'permission_change'],
  'standin.created': ['Access', 'create'],
  'standin.revoked': ['Access', 'delete'],
  'org.level.changed': ['Access', 'permission_change'],
  'org.reporting_line.changed': ['Access', 'permission_change'],
  'org.department.created': ['Access', 'create'],
  'org.department.updated': ['Access', 'edit'],
  'org.department.head_changed': ['Access', 'edit'],
  'org.department.deactivated': ['Access', 'delete'],
  'org.office.created': ['Access', 'create'],
  'org.office.updated': ['Access', 'edit'],
  'org.office.deactivated': ['Access', 'delete'],
  'auth.2fa.enabled': ['Access', 'edit'],
  'auth.2fa.disabled': ['Access', 'edit'],
  'auth.2fa.reset': ['Access', 'edit'],
  'auth.2fa.too_many_failures': ['Access', 'denied'],
  'auth.account.locked': ['Access', 'lock'],
  'auth.account.unlocked': ['Access', 'unlock'],
  'auth.password.changed': ['Access', 'edit'],
  'auth.password.reset': ['Access', 'edit'],
  'auth.password.reset_requested': ['Access', 'create'],
  'auth.password.temporary_set': ['Access', 'edit'],
  'auth.session.forced_logout': ['Access', 'edit'],
  'auth.step_up': ['Access', 'edit'],
  'auth.step_up.failed': ['Access', 'denied'],
  'activity.alert.checked': ['Access', 'edit'],
  'activity.export_refused': ['Access', 'denied'],
  'employee.created': ['People', 'create'],
  'employee.profile.updated': ['People', 'edit'],
  'employee.pay.updated': ['People', 'edit'],
  'employee.photo.updated': ['People', 'edit'],
  'employee.document.uploaded': ['People', 'create'],
  'employee.document.downloaded': ['People', 'export'],
  'employee.document.archived': ['People', 'delete'],
  'employee.sensitive.revealed': ['People', 'reveal'],
  'employee.offboarding.set': ['People', 'edit'],
  'employee.offboarding.rescheduled': ['People', 'edit'],
  'employee.offboarding.cancelled': ['People', 'delete'],
  'employee.offboarded': ['People', 'close'],
  'employee.welcome_email_failed': ['People', 'denied'],
  'hire.requested': ['People', 'create'],
  'hire.approved': ['People', 'approve'],
  'hire.rejected': ['People', 'reject'],
  'task.created': ['Tasks', 'create'],
  'task.updated': ['Tasks', 'edit'],
  'task.start': ['Tasks', 'edit'],
  'task.submit': ['Tasks', 'edit'],
  'task.review': ['Tasks', 'edit'],
  'task.approve': ['Tasks', 'approve'],
  'task.rework': ['Tasks', 'reject'],
  'task.hold': ['Tasks', 'edit'],
  'task.resume': ['Tasks', 'edit'],
  'task.cancel': ['Tasks', 'delete'],
  'task.done': ['Tasks', 'approve'],
  'task.reopen': ['Tasks', 'reopen'],
  'task.deadline.changed': ['Tasks', 'edit'],
  'task.extension.requested': ['Tasks', 'create'],
  'task.extension.approved': ['Tasks', 'approve'],
  'task.extension.rejected': ['Tasks', 'reject'],
  'task.handover': ['Tasks', 'edit'],
  'task.comment.added': ['Tasks', 'create'],
  'task.attachment.added': ['Tasks', 'create'],
  'task.attachment.archived': ['Tasks', 'delete'],
  'task.attachment.downloaded': ['Tasks', 'export'],
  'task.repeat.stopped': ['Tasks', 'delete'],
  'task.size_rules.changed': ['Settings', 'edit'],
  'scorecard.drafted': ['Performance', 'create'],
  'scorecard.remark': ['Performance', 'edit'],
  'scorecard.released': ['Performance', 'approve'],
  'scorecard.acknowledged': ['Performance', 'approve'],
  'scorecard.dispute.raised': ['Performance', 'create'],
  'scorecard.dispute.decided': ['Performance', 'approve'],
  'settings.score_weights.created': ['Settings', 'create'],
  'attendance.checked_in': ['Attendance', 'create'],
  'attendance.checked_out': ['Attendance', 'edit'],
  'attendance.auto_closed': ['Attendance', 'close'],
  'attendance.check_in_refused': ['Attendance', 'denied'],
  'attendance.correction_requested': ['Attendance', 'create'],
  'attendance.correction_approved': ['Attendance', 'approve'],
  'attendance.correction_rejected': ['Attendance', 'reject'],
  'attendance.correction_cancelled': ['Attendance', 'delete'],
  'attendance.month_locked': ['Attendance', 'lock'],
  'attendance.auto_checked_out': ['Attendance', 'close'],
  'attendance.auto_check_out_skipped': ['Attendance', 'denied'],
  'attendance.close_day_retired': ['Attendance', 'close'],
  'attendance.session_unclosed_at_lock': ['Attendance', 'lock'],
  'leave.requested': ['Attendance', 'create'],
  'leave.recorded_without_approver': ['Attendance', 'create'],
  'leave.approved': ['Attendance', 'approve'],
  'leave.rejected': ['Attendance', 'reject'],
  'leave.cancelled': ['Attendance', 'delete'],
  'payroll.run.created': ['Payroll', 'create'],
  'payroll.run.calculated': ['Payroll', 'edit'],
  'payroll.run.prepared': ['Payroll', 'edit'],
  'payroll.run.reviewed': ['Payroll', 'edit'],
  'payroll.run.approved': ['Payroll', 'approve'],
  'payroll.run.returned': ['Payroll', 'reject'],
  'payroll.run.paid': ['Payroll', 'post'],
  'payroll.run.viewed': ['Payroll', 'reveal'],
  'payroll.item.added': ['Payroll', 'create'],
  'payroll.item.removed': ['Payroll', 'delete'],
  'payroll.adjustment.created': ['Payroll', 'create'],
  'payroll.advance.created': ['Payroll', 'create'],
  'payroll.bank_sheet.exported': ['Payroll', 'export'],
  'payroll.payslip.viewed': ['Payroll', 'reveal'],
  'payroll.salary_entry.reposted': ['Payroll', 'post'],
  'payroll.tax_slabs.created': ['Settings', 'create'],
  'payroll.month.created': ['Payroll', 'create'],
  'payroll.month.refreshed': ['Payroll', 'edit'],
  'payroll.month.locked': ['Payroll', 'approve'],
  'payroll.month.reopened': ['Payroll', 'edit'],
  'payroll.month.paid_all': ['Payroll', 'post'],
  'payroll.line.updated': ['Payroll', 'edit'],
  'payroll.line.removed': ['Payroll', 'delete'],
  'payroll.line.paid': ['Payroll', 'post'],
  'payroll.line.unpaid': ['Payroll', 'edit'],
  'payroll.report.exported': ['Payroll', 'export'],
  'payroll.payslip.downloaded': ['Payroll', 'reveal'],
  'payroll.salaries.viewed': ['Payroll', 'reveal'],
  'finance.account.created': ['Ledger', 'create'],
  'finance.account.updated': ['Ledger', 'edit'],
  'finance.account.notes_updated': ['Ledger', 'edit'],
  'finance.bank_account.created': ['Ledger', 'create'],
  'finance.bank_account.details_changed': ['Ledger', 'edit'],
  'finance.bank_number.revealed': ['Ledger', 'reveal'],
  'finance.bill.created': ['Ledger', 'create'],
  'finance.bill.notes_updated': ['Ledger', 'edit'],
  'finance.bill.updated': ['Ledger', 'edit'],
  'finance.bill.cancelled': ['Ledger', 'delete'],
  'finance.invoice.updated': ['Ledger', 'edit'],
  'finance.payment.removed': ['Ledger', 'delete'],
  'finance.receipt.removed': ['Ledger', 'delete'],
  'finance.entry.finalized': ['Ledger', 'post'],
  'finance.entry.draft_deleted': ['Ledger', 'delete'],
  'finance.entry.reopened': ['Ledger', 'reopen'],
  'finance.entry.deleted': ['Ledger', 'delete'],
  'finance.entry.linked': ['Ledger', 'edit'],
  'finance.entry.unlinked': ['Ledger', 'edit'],
  'statements.manual.created': ['Statements', 'create'],
  'statements.manual.updated': ['Statements', 'edit'],
  'statements.manual.finalized': ['Statements', 'close'],
  'statements.manual.reopened': ['Statements', 'reopen'],
  'statements.manual.removed': ['Statements', 'delete'],
  'billing.subscription.removed': ['Billing', 'delete'],
  'billing.subscription.cost_removed': ['Billing', 'delete'],
  'finance.daily_expense.added': ['Ledger', 'create'],
  'finance.daily_expense.updated': ['Ledger', 'edit'],
  'finance.daily_expense.removed': ['Ledger', 'delete'],
  'finance.daily_expense.invoice_uploaded': ['Ledger', 'create'],
  'finance.daily_expense.invoice_downloaded': ['Ledger', 'export'],
  'finance.daily_expenses.recorded': ['Ledger', 'create'],
  'finance.entry.created': ['Ledger', 'create'],
  'finance.entry.updated': ['Ledger', 'edit'],
  'finance.entry.submitted': ['Ledger', 'edit'],
  'finance.entry.approved': ['Ledger', 'approve'],
  'finance.entry.rejected': ['Ledger', 'reject'],
  'finance.entry.reversal_created': ['Ledger', 'reverse'],
  'finance.entry.correction_created': ['Ledger', 'reverse'],
  'finance.entry.owner_notified': ['Ledger', 'edit'],
  'finance.export': ['Ledger', 'export'],
  'finance.invoice.created': ['Ledger', 'create'],
  'finance.invoice.document_viewed': ['Ledger', 'reveal'],
  'finance.party.created': ['Ledger', 'create'],
  'finance.party.updated': ['Ledger', 'edit'],
  'finance.party.archived': ['Ledger', 'delete'],
  'finance.payment.received': ['Ledger', 'create'],
  'finance.payment.made': ['Ledger', 'create'],
  'finance.payment.notes_updated': ['Ledger', 'edit'],
  'finance.period.close_requested': ['Ledger', 'close'],
  'finance.period.closed': ['Ledger', 'close'],
  'finance.period.close_rejected': ['Ledger', 'reject'],
  'finance.period.reopened': ['Ledger', 'reopen'],
  'finance.period.notes_updated': ['Ledger', 'edit'],
  'finance.project.created': ['Ledger', 'create'],
  'finance.project.updated': ['Ledger', 'edit'],
  'finance.rate.created': ['Ledger', 'create'],
  'finance.receipt.uploaded': ['Ledger', 'create'],
  'finance.receipt.downloaded': ['Ledger', 'export'],
  'finance.revaluation.created': ['Ledger', 'create'],
  'finance.settings.changed': ['Settings', 'edit'],
  'finance.statement.imported': ['Ledger', 'create'],
  'finance.statement.entry_created': ['Ledger', 'create'],
  'finance.statement.matched': ['Ledger', 'edit'],
  'finance.statement.unmatched': ['Ledger', 'edit'],
  'finance.transfer.created': ['Ledger', 'create'],
  'finance.sheet.imported': ['Ledger', 'create'],
  'finance.sheet.view_saved': ['Ledger', 'create'],
  'finance.sheet.view_updated': ['Ledger', 'edit'],
  'finance.sheet.view_deleted': ['Ledger', 'delete'],
  'sheet.exported': ['Ledger', 'export'],
  'statements.marked_final': ['Statements', 'close'],
  'statements.snapshot_created': ['Statements', 'create'],
  'statements.snapshot_backfilled': ['Statements', 'create'],
  'statements.exported': ['Statements', 'export'],
  'statements.copy_created': ['Statements', 'create'],
  'statements.copy_updated': ['Statements', 'edit'],
  'statements.copy_deleted': ['Statements', 'delete'],
  'settings.work_schedule.created': ['Settings', 'create'],
  'settings.holiday.created': ['Settings', 'create'],
  'settings.holiday.renamed': ['Settings', 'edit'],
  'settings.holiday.archived': ['Settings', 'delete'],
  'settings.leave_type.created': ['Settings', 'create'],
  'settings.leave_type.updated': ['Settings', 'edit'],
  'settings.leave_type.archived': ['Settings', 'delete'],
  'settings.leave_entitlement.set': ['Settings', 'edit'],
  'settings.office_network.created': ['Settings', 'create'],
  'settings.office_network.archived': ['Settings', 'delete'],
  'audit.exported': ['Settings', 'export'],
  'audit.integrity.failed': ['Settings', 'edit'],
  'backup.offsite.copied': ['Settings', 'create'],
  'backup.offsite.failed': ['Settings', 'edit'],
  'backup.offsite.removed': ['Settings', 'delete'],
  'backup.offsite.remove_failed': ['Settings', 'edit'],
  'backup.run.requested': ['Settings', 'create'],
  'backup.restore_test.requested': ['Settings', 'create'],
  'backup.restore_test.recorded': ['Settings', 'create'],
  'finance.account_role.assigned': ['Ledger', 'edit'],
  'finance.invoice.draft_created': ['Ledger', 'create'],
  'finance.invoice.draft_updated': ['Ledger', 'edit'],
  'finance.invoice.issued': ['Ledger', 'edit'],
  'finance.invoice.cancelled': ['Ledger', 'delete'],
  'finance.invoice.restored': ['Ledger', 'edit'],
  'billing.customer.created': ['Billing', 'create'],
  'billing.customer.updated': ['Billing', 'edit'],
  'billing.customer.reviewed': ['Billing', 'edit'],
  'billing.daily.failed': ['Billing', 'edit'],
  'billing.deal_handover.needs_client': ['Billing', 'edit'],
  'billing.deal_handover.resolved': ['Billing', 'edit'],
  'billing.invoice.document_viewed': ['Billing', 'reveal'],
  'billing.invoice.email_queued': ['Billing', 'edit'],
  'billing.invoice.reopened': ['Billing', 'reopen'],
  'billing.invoice.internal_notes_updated': ['Billing', 'edit'],
  'billing.invoices.exported': ['Billing', 'export'],
  'billing.recurring.created': ['Billing', 'create'],
  'billing.recurring.stopped': ['Billing', 'delete'],
  'billing.subscription.created': ['Billing', 'create'],
  'billing.subscription.updated': ['Billing', 'edit'],
  'billing.subscription.renewed': ['Billing', 'edit'],
  'billing.subscription.changed': ['Billing', 'edit'],
  'billing.subscription.cancelled': ['Billing', 'delete'],
  'billing.subscription.usage_recorded': ['Billing', 'create'],
  'billing.subscription.cost_recorded': ['Billing', 'create'],
  'comms.announcement.published': ['Other', 'edit'],
  'comms.announcement.pinned': ['Other', 'edit'],
  'comms.announcement.unpinned': ['Other', 'edit'],
  'comms.conversation.created': ['Other', 'create'],
  'comms.conversation.updated': ['Other', 'edit'],
  'comms.conversation.archived': ['Other', 'delete'],
  'comms.member.added': ['Other', 'create'],
  'comms.member.left': ['Other', 'edit'],
  'comms.member.removed': ['Other', 'delete'],
  'comms.moderator.added': ['Other', 'create'],
  'comms.moderator.removed': ['Other', 'delete'],
  'comms.message.edited': ['Other', 'edit'],
  'comms.message.deleted': ['Other', 'delete'],
  'comms.message.removed': ['Other', 'delete'],
  'comms.message.pinned': ['Other', 'edit'],
  'comms.message.unpinned': ['Other', 'edit'],
  'comms.message.task_linked': ['Other', 'edit'],
  'comms.message.task_unlinked': ['Other', 'edit'],
  'comms.meeting.created': ['Other', 'create'],
  'comms.meeting.updated': ['Other', 'edit'],
  'comms.meeting.invited': ['Other', 'edit'],
  'comms.meeting.cancelled': ['Other', 'delete'],
  'comms.meeting.task_linked': ['Other', 'edit'],
  'comms.meeting.task_unlinked': ['Other', 'edit'],
  'comms.file.uploaded': ['Other', 'create'],
  'comms.file.downloaded': ['Other', 'export'],
  'comms.file.blocked': ['Other', 'edit'],
  'comms.file.discarded': ['Other', 'delete'],
  'sales.company.created': ['Sales', 'create'],
  'sales.company.updated': ['Sales', 'edit'],
  'sales.lead.created': ['Sales', 'create'],
  'sales.lead.updated': ['Sales', 'edit'],
  'sales.lead.reassigned': ['Sales', 'edit'],
  'sales.lead.archived': ['Sales', 'delete'],
  'sales.lead.do_not_contact': ['Sales', 'edit'],
  'sales.leads.import_previewed': ['Sales', 'edit'],
  'sales.leads.imported': ['Sales', 'create'],
  'sales.duplicate_check.limited': ['Sales', 'edit'],
  'sales.dnc.added': ['Sales', 'create'],
  'sales.deal.created': ['Sales', 'create'],
  'sales.deal.updated': ['Sales', 'edit'],
  'sales.deal.moved': ['Sales', 'edit'],
  'sales.deal.follow_up_done': ['Sales', 'edit'],
  'sales.deal.won_requested': ['Sales', 'create'],
  'sales.deal.won_confirmed': ['Sales', 'approve'],
  'sales.deal.won_confirmed_exception': ['Sales', 'approve'],
  'sales.deal.won_rejected': ['Sales', 'reject'],
  'sales.deal.won_rejected_exception': ['Sales', 'reject'],
  'sales.daily_log.saved': ['Sales', 'edit'],
  'sales.proof.requested': ['Sales', 'create'],
  'sales.proof.answered': ['Sales', 'edit'],
  'sales.proof.closed': ['Sales', 'close'],
  'sales.targets.daily_set': ['Sales', 'edit'],
  'sales.targets.monthly_set': ['Sales', 'edit'],
  'sales.offboarding.reassigned': ['Sales', 'edit'],
  'sales.offboarding.no_recipient': ['Sales', 'edit'],
  'sales.commission.baseline_recorded': ['Sales', 'create'],
  'sales.commission.rule_set': ['Sales', 'edit'],
  'sales.commission.recorded': ['Sales', 'create'],
  'sales.commission.calculated': ['Sales', 'edit'],
  'sales.commission.skipped': ['Sales', 'edit'],
  'sales.commission.approved': ['Sales', 'approve'],
  'sales.commission.rejected': ['Sales', 'reject'],
  'sales.commission.held': ['Sales', 'edit'],
  'sales.commission.leaver_decided': ['Sales', 'edit'],
  'integrations.key.saved': ['Integrations', 'edit'],
  'integrations.changed': ['Integrations', 'edit'],
  'integrations.removed': ['Integrations', 'delete'],
  'integrations.account.created': ['Integrations', 'create'],
  'integrations.account.removed': ['Integrations', 'delete'],
  'integrations.tested': ['Integrations', 'edit'],
  'integrations.sync_now': ['Integrations', 'edit'],
  'integrations.mailbox.added': ['Integrations', 'create'],
  'integrations.mailbox.paused': ['Integrations', 'edit'],
  'integrations.mailbox.resumed': ['Integrations', 'edit'],
  'integrations.mailbox.login_changed': ['Integrations', 'edit'],
  'integrations.mailbox.removed': ['Integrations', 'delete'],
  'integrations.user.linked': ['Integrations', 'edit'],
  'integrations.user.unlinked': ['Integrations', 'edit'],
  'integrations.lead.imported': ['Integrations', 'create'],
  'integrations.emails.verified': ['Integrations', 'edit'],
  'integrations.count.flagged': ['Integrations', 'edit'],
  'integrations.count.decided': ['Integrations', 'edit'],
  'notifications.prefs.changed': ['Settings', 'edit'],
  'settings.module.changed': ['Settings', 'edit'],
  'system.bootstrap.completed': ['Other', 'edit'],
};

/** Actions whose category is set by hand in the table because the last word of the name would give another one. */
const DELIBERATE: ReadonlyArray<string> = [
  'access.denied', 'roles.permissions.changed',
  'auth.2fa.enabled', 'auth.2fa.disabled', 'auth.2fa.reset', 'auth.2fa.too_many_failures', 'auth.password.reset', 'auth.password.reset_requested',
  'auth.session.forced_logout', 'auth.step_up', 'auth.step_up.failed', 'activity.alert.checked', 'activity.export_refused',
  'employee.offboarding.set', 'employee.offboarding.rescheduled', 'employee.offboarding.cancelled', 'employee.offboarded', 'employee.welcome_email_failed',
  'task.start', 'task.submit', 'task.review', 'task.approve', 'task.rework', 'task.hold', 'task.resume', 'task.cancel', 'task.done', 'task.reopen',
  'task.extension.approved', 'task.extension.rejected', 'task.handover',
  'scorecard.drafted', 'scorecard.remark', 'scorecard.released', 'scorecard.acknowledged', 'scorecard.dispute.raised', 'scorecard.dispute.decided',
  'attendance.checked_in', 'attendance.checked_out', 'attendance.auto_closed', 'attendance.check_in_refused', 'attendance.correction_requested',
  'attendance.correction_approved', 'attendance.correction_rejected', 'attendance.correction_cancelled', 'attendance.month_locked',
  'attendance.auto_checked_out', 'attendance.auto_check_out_skipped', 'attendance.close_day_retired', 'attendance.session_unclosed_at_lock',
  'leave.requested', 'leave.recorded_without_approver',
  'payroll.run.calculated', 'payroll.run.prepared', 'payroll.run.reviewed', 'payroll.run.returned', 'payroll.run.paid', 'payroll.run.viewed', 'payroll.run.approved',
  'payroll.salary_entry.reposted', 'payroll.payslip.viewed',
  'payroll.month.created', 'payroll.month.refreshed', 'payroll.month.locked', 'payroll.month.reopened', 'payroll.month.paid_all', 'payroll.line.updated',
  'payroll.line.removed', 'payroll.line.paid', 'payroll.line.unpaid', 'payroll.report.exported', 'payroll.payslip.downloaded', 'payroll.salaries.viewed',
  'finance.entry.submitted', 'finance.entry.correction_created', 'finance.entry.owner_notified', 'finance.payment.received', 'finance.payment.made',
  'finance.period.close_requested', 'finance.rate.created', 'finance.receipt.downloaded', 'finance.sheet.view_saved', 'finance.sheet.view_updated',
  'finance.sheet.view_deleted', 'finance.statement.matched', 'finance.statement.unmatched', 'finance.bank_account.details_changed', 'finance.settings.changed',
  'statements.marked_final', 'statements.snapshot_created', 'statements.snapshot_backfilled',
  'statements.manual.finalized', // closes the statement; the last word would call it a change
  'finance.entry.finalized', // the maker's own finalizing posts the entry
  'backup.run.requested', 'backup.restore_test.requested', 'backup.restore_test.recorded',
  'audit.integrity.failed', // succeeded: it is the record of a failed CHECK, shown as a change (the last word would make it a refusal)
  'backup.offsite.copied', 'backup.offsite.failed', 'backup.offsite.remove_failed', // a copy made, and two failed transfers (not refusals)
  // Modules 13 to 15: a failed daily-billing step (not a refusal), a discarded file (removed), and the Won decisions (approve / reject)
  'billing.daily.failed', 'comms.file.discarded', 'sales.deal.won_confirmed', 'sales.deal.won_confirmed_exception', 'sales.deal.won_rejected_exception',
];

describe('the table of known actions', () => {
  it('has exactly the actions listed here (every one with its module and category)', () => {
    expect([...KNOWN_ACTIONS.keys()].sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(Object.entries(EXPECTED))('%s is classified as expected', (action, [module, category]) => {
    expect(classifyAudit(action, 'success')).toEqual({ module, category });
    expect(isKnownAction(action)).toBe(true);
  });

  it('uses the last word of the name for every action that is not a deliberate exception', () => {
    const mismatches = [...KNOWN_ACTIONS]
      .filter(([action, k]) => !DELIBERATE.includes(action) && categoryFromName(action) !== k.category)
      .map(([action, k]) => `${action}: table ${k.category}, name ${categoryFromName(action)}`);
    expect(mismatches).toEqual([]);
  });

  it('only uses modules and categories that the screen knows', () => {
    for (const [, [module, category]] of Object.entries(EXPECTED)) {
      expect(AUDIT_MODULES).toContain(module);
      expect(AUDIT_CATEGORIES).toContain(category);
    }
    expect(AUDIT_MODULES.at(-1)).toBe('Other');
    expect(AUDIT_CATEGORIES).toHaveLength(15);
  });

  it('has a readable sentence for every action, with its id in it and nothing left unfilled', () => {
    for (const action of KNOWN_ACTIONS.keys()) {
      const sentence = sentenceFor({ action, targetType: 'journal_entry', targetId: 'REC-0042', details: { section: 'job', field: 'salary' } });
      expect(sentence, action).not.toMatch(/[{}]/);
      expect(sentence, action).not.toMatch(/\s{2,}/);
      expect(sentence.length, action).toBeGreaterThan(8);
      expect(sentence.length, action).toBeLessThan(110);
      expect(sentence, action).toMatch(/^[A-Z]/);
      if (KNOWN_ACTIONS.get(action)!.text.includes('{id}')) expect(sentence, action).toContain('REC-0042');
    }
  });

  it('still reads well with no record id and no details', () => {
    for (const action of KNOWN_ACTIONS.keys()) {
      const sentence = sentenceFor({ action, targetType: 'thing', targetId: null });
      expect(sentence, action).not.toMatch(/[{}]|\(\s*\)|\s{2,}|\s[,.)]/);
      expect(sentence.length, action).toBeGreaterThan(5);
    }
  });

  it('knows every action that the source code writes (a new action must be added to the table)', () => {
    const root = resolve(process.cwd(), 'src');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          if (name !== 'generated' && name !== 'node_modules') walk(path);
        } else if (name.endsWith('.ts') && !name.endsWith('.test.ts') && !/\.tmp\./.test(name)) files.push(path);
      }
    };
    walk(root);
    const found = new Set<string>();
    const literal = /\baction: ?(?:[^,}\n]*?\? ?)?['"]([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)['"](?: ?: ?['"]([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)['"])?/g;
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(literal)) {
        found.add(m[1]);
        if (m[2]) found.add(m[2]);
      }
    }
    // the constants that hold an action name
    const constants = [
      ...readFileSync(join(root, 'performance/performance-data.ts'), 'utf8').matchAll(/^\s+\w+: '((?:scorecard|settings)\.[a-z_.]+)',$/gm),
      ...readFileSync(join(root, 'analysis/sheet-views.service.ts'), 'utf8').matchAll(/_(?:SAVED|UPDATED|DELETED) = '([a-z_.]+)'/g),
      ...readFileSync(join(root, 'analysis/sheet-rows.service.ts'), 'utf8').matchAll(/SHEET_EXPORT_ACTION = '([a-z_.]+)'/g),
      ...readFileSync(join(root, 'analysis/sheet-edit.service.ts'), 'utf8').matchAll(/CORRECTION_AUDIT_ACTION = '([a-z_.]+)'/g),
      ...readFileSync(join(root, 'analysis/sheet-import.service.ts'), 'utf8').matchAll(/IMPORT_AUDIT_ACTION = '([a-z_.]+)'/g),
      ...readFileSync(join(root, 'statements/rules/statement-export-rules.ts'), 'utf8').matchAll(/STATEMENT_EXPORT_ACTION = '([a-z_.]+)'/g),
    ];
    for (const m of constants) found.add(m[1]);
    expect(found.size).toBeGreaterThan(100); // the scan really found the actions
    const unknown = [...found].filter((a) => !isKnownAction(a) && !a.endsWith('.requested.step_up')).sort();
    expect(unknown).toEqual([]);
  });

  it('covers the actions that are made up at run time', () => {
    const taskActions = ['start', 'submit', 'review', 'approve', 'rework', 'hold', 'cancel', 'resume', 'done', 'reopen'];
    for (const a of taskActions) expect(isKnownAction(`task.${a}`), a).toBe(true);
    for (const d of ['received', 'made']) expect(isKnownAction(`finance.payment.${d}`), d).toBe(true);
    // Module 13 writes the renewal decision into the action name (the three decisions of the contract)
    for (const d of renewalDecisionSchema.shape.decision.options) expect(KNOWN_ACTIONS.has(`billing.subscription.${d}`), d).toBe(true);
    expect(isKnownAction('finance.party.archived') && isKnownAction('finance.party.updated')).toBe(true);
    expect(isKnownAction('finance.bank_account.created') && isKnownAction('finance.account.created')).toBe(true);
    expect(isKnownAction('employee.offboarding.rescheduled') && isKnownAction('employee.offboarding.set')).toBe(true);
    expect(isKnownAction('hire.approved') && isKnownAction('employee.created') && isKnownAction('leave.requested')).toBe(true);
  });
});

describe('moduleOf', () => {
  it('uses the longest matching prefix', () => {
    expect(moduleOf('task.created')).toBe('Tasks');
    expect(moduleOf('task.size_rules.changed')).toBe('Settings');
    expect(moduleOf('payroll.run.approved')).toBe('Payroll');
    expect(moduleOf('payroll.tax_slabs.created')).toBe('Settings');
    expect(moduleOf('finance.entry.approved')).toBe('Ledger');
    expect(moduleOf('finance.settings.changed')).toBe('Settings');
    expect(moduleOf('finance.statement.matched')).toBe('Ledger');
    expect(moduleOf('settings.score_weights.created')).toBe('Settings');
  });

  it('matches whole words only', () => {
    expect(moduleOf('tasks.created')).toBe('Other');
    expect(moduleOf('taskforce.x')).toBe('Other');
    expect(moduleOf('financed.x')).toBe('Other');
    expect(moduleOf('task')).toBe('Tasks');
  });

  it('puts modules of later cycles where the screen filter expects them', () => {
    expect(moduleOf('billing.invoice.created')).toBe('Billing');
    expect(moduleOf('subscription.renewal_decided')).toBe('Billing');
    expect(moduleOf('sales.deal.won')).toBe('Sales');
    expect(moduleOf('integration.key.rotated')).toBe('Integrations');
    expect(moduleOf('ledger.entry.posted')).toBe('Ledger');
    expect(moduleOf('notifications.prefs.changed')).toBe('Settings');
  });

  it('has a unique prefix per rule and only known modules', () => {
    const prefixes = MODULE_PREFIXES.map((r) => r.prefix);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    for (const r of MODULE_PREFIXES) expect(AUDIT_MODULES).toContain(r.module);
  });
});

describe('classifyAudit: examples of the design', () => {
  it.each([
    ['finance.entry.approved', 'success', 'Ledger', 'approve'],
    ['access.denied', 'denied', 'Access', 'denied'],
    ['finance.period.reopened', 'success', 'Ledger', 'reopen'],
    ['employee.sensitive.revealed', 'success', 'People', 'reveal'],
    ['auth.account.locked', 'success', 'Access', 'lock'],
    ['foo.bar.baz', 'success', 'Other', 'edit'],
  ] as const)('%s (%s) gives %s, %s', (action, outcome, module, category) => {
    expect(classifyAudit(action, outcome)).toEqual({ module, category });
  });

  it('forces denied when the outcome is denied, whatever the action', () => {
    expect(classifyAudit('finance.entry.approved', 'denied')).toEqual({ module: 'Ledger', category: 'denied' });
    expect(classifyAudit('foo.bar.created', 'denied')).toEqual({ module: 'Other', category: 'denied' });
  });

  it('gives an action that is not in the table its category from the last word', () => {
    const cases: Array<[string, AuditCategory]> = [
      ['sales.deal.created', 'create'], ['sales.lead.imported', 'create'], ['x.y.uploaded', 'create'], ['x.y.added', 'create'],
      ['x.y.updated', 'edit'], ['x.y.renamed', 'edit'], ['x.y.set', 'edit'], ['x.y.assigned', 'edit'],
      ['x.y.archived', 'delete'], ['x.y.removed', 'delete'], ['x.y.revoked', 'delete'], ['x.y.ended', 'delete'],
      ['x.y.approved', 'approve'], ['x.y.rejected', 'reject'], ['x.y.close_rejected', 'reject'], ['x.y.posted', 'post'],
      ['x.y.reversal_created', 'reverse'], ['x.y.export', 'export'], ['x.y.exported', 'export'], ['x.y.downloaded', 'export'],
      ['x.y.revealed', 'reveal'], ['x.y.viewed', 'reveal'], ['x.y.document_viewed', 'reveal'],
      ['x.y.locked', 'lock'], ['x.y.unlocked', 'unlock'], ['x.y.closed', 'close'], ['x.y.reopened', 'reopen'],
      ['x.y.sparkled', 'edit'], ['plainaction', 'edit'],
      // the last part of a word with an underscore (entry_created); a listed whole word wins (reversal_created is a reversal, close_rejected a rejection)
      ['x.y.entry_created', 'create'], ['x.y.month_locked', 'lock'], ['x.y.welcome_email_failed', 'denied'], ['x.y.close_rejected', 'reject'],
    ];
    for (const [action, category] of cases) expect(classifyAudit(action, 'success').category, action).toBe(category);
  });

  it('treats every org level, reporting line, role and duty action as a permission change', () => {
    for (const a of ['org.level.anything', 'org.reporting_line.set', 'roles.created', 'roles.permissions.granted', 'duty.paused']) {
      expect(classifyAudit(a, 'success').category, a).toBe('permission_change');
    }
    expect(classifyAudit('org.department.created', 'success').category).toBe('create');
  });

  it('reads the generic settings change of Module 12', () => {
    expect(classifyAudit('settings.alert_rules.changed', 'success')).toEqual({ module: 'Settings', category: 'edit' });
    expect(classifyAudit('settings.retention.changed', 'success')).toEqual({ module: 'Settings', category: 'edit' });
    expect(isKnownAction('settings.company.changed')).toBe(true);
    expect(isKnownAction('settings.Company.changed')).toBe(false);
  });

  it('lists the known actions of a category', () => {
    expect(knownActionsOfCategory('export')).toContain('audit.exported');
    expect(knownActionsOfCategory('reopen').sort()).toEqual(['billing.invoice.reopened', 'finance.entry.reopened', 'finance.period.reopened', 'statements.manual.reopened', 'task.reopen']);
    expect(knownActionsOfCategory('unlock')).toEqual(['auth.account.unlocked']);
    expect(knownActionsOfCategory('permission_change')).toContain('org.level.changed');
    expect(AUDIT_CATEGORIES.flatMap((c) => knownActionsOfCategory(c)).sort()).toEqual([...KNOWN_ACTIONS.keys()].sort());
  });
});

describe('summarizeAudit', () => {
  it('writes the sentences of the design', () => {
    expect(summarizeAudit({ action: 'finance.entry.approved', targetType: 'journal_entry', targetId: 'JE-2026-0309' })).toBe('Approved journal entry JE-2026-0309');
    expect(summarizeAudit({ action: 'org.level.changed', targetType: 'employee', targetId: 'ACV-0013' })).toBe('Changed the level of ACV-0013');
    expect(summarizeAudit({ action: 'finance.period.reopened', targetType: 'finance_period', targetId: '2026-10' })).toBe('Reopened the month 2026-10');
  });

  it('adds the old and new value when exactly one field changed', () => {
    const row = { action: 'org.level.changed', targetType: 'employee', targetId: 'ACV-0013', details: { before: { level: 5 }, after: { level: 3 } } };
    expect(summarizeAudit(row)).toBe('Changed the level of ACV-0013 (Level: 5 → 3)');
    expect(summarizeAudit({ ...row, details: { before: { level: 5, head: 'ACV-0004' }, after: { level: 3, head: 'ACV-0003' } } })).toBe('Changed the level of ACV-0013');
  });

  it('does not add a tail for a list of field names', () => {
    const row = { action: 'employee.profile.updated', targetType: 'employee', targetId: 'ACV-0006', details: { section: 'personal', fields: ['Phone'] } };
    expect(summarizeAudit(row)).toBe('Changed the personal details of ACV-0006');
  });

  it('shows an emptied value as "empty" and cuts a long value', () => {
    expect(changeText({ field: 'Head', from: '', to: 'ACV-0004' })).toBe('Head: empty → ACV-0004');
    expect(changeText({ field: 'Note', from: 'x'.repeat(100), to: 'y' })).toBe(`Note: ${'x'.repeat(39)}… → y`);
  });

  it('uses the profile section and the revealed field from the details, and ignores anything odd', () => {
    expect(sentenceFor({ action: 'employee.sensitive.revealed', targetType: 'employee', targetId: 'ACV-0006', details: { field: 'Bank account' } })).toBe('Viewed a protected detail (bank account) of ACV-0006');
    expect(sentenceFor({ action: 'employee.sensitive.revealed', targetType: 'employee', targetId: 'ACV-0006', details: { field: '<script>' } })).toBe('Viewed a protected detail of ACV-0006');
    expect(sentenceFor({ action: 'employee.profile.updated', targetType: 'employee', targetId: 'ACV-0006', details: { section: 'x'.repeat(80) } })).toBe('Changed the details of ACV-0006');
  });

  it('turns a refusal reason into words for access.denied', () => {
    const base = { action: 'access.denied', targetType: 'journal_entry', targetId: 'JE-1', outcome: 'denied' as const };
    expect(sentenceFor({ ...base, reason: 'missing_permission' })).toBe('Blocked: tried to open or change journal entry JE-1 (the person does not have the permission)');
    expect(sentenceFor({ ...base, reason: 'something_new' })).toBe('Blocked: tried to open or change journal entry JE-1');
    for (const text of Object.values(DENIED_REASON_TEXT)) expect(text).not.toMatch(/[A-Z]|_/);
  });

  it('writes the settings pattern of Module 12 in words', () => {
    expect(summarizeAudit({ action: 'settings.alert_rules.changed', targetType: 'settings', targetId: 'alert-rules' })).toBe('Changed the alert rules settings');
  });

  it('never repeats the unknown action name: a safe fallback of verb, record type and id', () => {
    expect(summarizeAudit({ action: 'foo.bar.baz', targetType: 'widget', targetId: 'W-1' })).toBe('Changed widget W-1');
    expect(summarizeAudit({ action: 'foo.bar.created', targetType: 'purchase_order', targetId: 'PO-7' })).toBe('Created purchase order PO-7');
    expect(summarizeAudit({ action: 'foo.bar.archived', targetType: 'widget', targetId: null })).toBe('Removed widget');
    expect(summarizeAudit({ action: 'foo.bar.created', targetType: 'widget', targetId: 'W-1', outcome: 'denied' })).toBe('Blocked an attempt on widget W-1');
    for (const category of AUDIT_CATEGORIES) expect(CATEGORY_VERB[category]).toMatch(/^[A-Z][a-z]+( [a-z]+)*$/);
  });

  it('makes a record id safe for one line of text (control characters, length, replacement patterns, placeholders)', () => {
    const line = (id: string | null) => summarizeAudit({ action: 'task.updated', targetType: 'task', targetId: id });
    expect(line('T-1\nInjected: second line\t')).toBe('Changed task T-1 Injected: second line');
    expect(line('x'.repeat(200))).toBe(`Changed task ${'x'.repeat(59)}…`);
    expect(line("$&$'$1")).toBe("Changed task $&$'$1");
    expect(line('{type}')).toBe('Changed task {type}');
    expect(summarizeAudit({ action: 'foo.bar.baz', targetType: 'a\u0000b', targetId: 'X' })).toBe('Changed a b X');
  });
});

describe('describeAudit', () => {
  it('writes the sentence, every change and the reason', () => {
    const row = {
      action: 'org.level.changed',
      targetType: 'employee',
      targetId: 'ACV-0013',
      reason: 'Promoted after the review',
      details: { before: { level: 5, reportsTo: 'ACV-0004' }, after: { level: 3, reportsTo: 'ACV-0003' } },
    };
    expect(describeAudit(row)).toBe('Changed the level of ACV-0013. Level: 5 → 3; Reports to: ACV-0004 → ACV-0003. Reason: Promoted after the review');
  });

  it('writes only the sentence when there is nothing more', () => {
    expect(describeAudit({ action: 'finance.entry.approved', targetType: 'journal_entry', targetId: 'JE-1' })).toBe('Approved journal entry JE-1');
  });

  it('names the changed fields of a field list and does not repeat the reason of a refusal that is already in words', () => {
    expect(describeAudit({ action: 'employee.profile.updated', targetType: 'employee', targetId: 'ACV-0006', details: { section: 'personal', fields: ['Phone', 'Address'] } })).toBe(
      'Changed the personal details of ACV-0006. Phone; Address',
    );
    expect(describeAudit({ action: 'access.denied', targetType: 'route', targetId: '/audit', outcome: 'denied', reason: 'missing_permission' })).toBe(
      'Blocked: tried to open or change route /audit (the person does not have the permission)',
    );
  });
});

describe('auditRowVisible', () => {
  const persona = (role: string, duties: string[] = []): Set<string> =>
    new Set([...ROLE_SEEDS.find((r) => r.key === role)!.permissions, ...duties.flatMap((d) => DUTY_SEEDS.find((x) => x.key === d)!.permissions)]);
  const owner = persona('owner');
  const director = persona('director', ['hr', 'sales_manager']);
  const cto = persona('cto');
  const finance = persona('finance', ['finance']);
  const developer = persona('employee');
  const rows = ['finance.entry.approved', 'statements.marked_final', 'payroll.run.approved', 'employee.pay.updated', 'sheet.exported', 'task.created', 'access.denied', 'auth.account.locked', 'employee.profile.updated', 'settings.holiday.created'];

  it('shows the Owner and the Director every row', () => {
    for (const a of rows) {
      expect(auditRowVisible(owner, a), a).toBe(true);
      expect(auditRowVisible(director, a), a).toBe(true);
    }
  });

  it('hides finance, statement, payroll and pay rows from a viewer without those rights (the CTO, a developer) and keeps the others', () => {
    for (const viewer of [cto, developer]) {
      for (const a of ['finance.entry.approved', 'statements.marked_final', 'payroll.run.approved', 'employee.pay.updated', 'sheet.exported', 'finance.export']) {
        expect(auditRowVisible(viewer, a), a).toBe(false);
      }
      for (const a of ['task.created', 'access.denied', 'auth.account.locked', 'employee.profile.updated', 'settings.holiday.created', 'task.size_rules.changed']) {
        expect(auditRowVisible(viewer, a), a).toBe(true);
      }
    }
  });

  it('gives the finance person finance and payroll rows and the pay rows (people.view_pay) but not other people', () => {
    expect(auditRowVisible(finance, 'finance.entry.created')).toBe(true);
    expect(auditRowVisible(finance, 'statements.marked_final')).toBe(true);
    expect(auditRowVisible(finance, 'payroll.run.prepared')).toBe(true);
    expect(auditRowVisible(finance, 'employee.pay.updated')).toBe(true);
  });

  it('works with an array of permissions as well as a set, and a settings change of finance counts as Settings (visible)', () => {
    expect(auditRowVisible(['finance.view'], 'finance.entry.created')).toBe(true);
    expect(auditRowVisible([], 'finance.entry.created')).toBe(false);
    expect(auditRowVisible(['statements.view'], 'statements.exported')).toBe(true);
    expect(auditRowVisible(['billing.view'], 'billing.invoice.created')).toBe(true);
    expect(auditRowVisible([], 'billing.invoice.created')).toBe(false);
    expect(auditRowVisible([], 'finance.settings.changed')).toBe(true);
  });
});
