import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { NotificationType } from '@aceva/contracts';
import { AuditService } from '../access/audit.service';
import { Clock } from '../common/clock';
import { withDbRules } from '../common/db-rules';
import { dec, money, ZERO } from '../common/money';
import { addDays, dayOf, dbDate, pkDate, pkInstant } from '../common/pakistan-time';
import { ENV } from '../config/config.module';
import { backgroundWorkersOn, type Env } from '../config/env';
import { OutboxService } from '../events/outbox.service';
import type { Prisma } from '../generated/prisma/client';
import { LedgerQueryService } from '../finance/ledger-query.service';
import { JobRunner } from '../jobs/job-runner.service';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';
import { daysDiff } from './billing-dates';
import { failureText, type DailyFailure } from './billing-failures';
import { ALREADY_PAID, BillingService, PAYMENT_WAITS } from './billing.service';
import { SubscriptionsService } from './subscriptions.service';

export const BILLING_DAILY_JOB = 'billing.daily';
/** The daily billing run starts at 09:00 Pakistan time. */
const RUN_MINUTE = 9 * 60;
/** A reminder is still sent this many days after its day (the server was down); older ones are skipped, never sent late. */
const LATE_GRACE_DAYS = 2;

/** Who is told about a failure (the people who can fix it), and how. */
const FAILURE_NOTICE: Record<DailyFailure['step'], { permission: string; type: NotificationType; title: string; link: string; fix: string }> = {
  recurring: { permission: 'billing.manage', type: 'invoice_draft_ready', title: 'A recurring invoice could not be made', link: '/billing', fix: 'Fix the cause (for example, restore an archived client) or stop the recurring invoice.' },
  reminder: { permission: 'billing.manage', type: 'invoice_due', title: 'A billing reminder could not be sent', link: '/billing', fix: 'Check the invoice and follow it up by hand.' },
  overdue: { permission: 'billing.manage', type: 'invoice_overdue', title: 'An overdue invoice could not be processed', link: '/billing', fix: 'Check the invoice and follow it up by hand.' },
  renewal_alert: { permission: 'subscriptions.manage', type: 'renewal_due', title: 'A renewal alert could not be sent', link: '/billing/subscriptions', fix: 'Check the subscription and its renewal date.' },
};

export interface DailyRunResult {
  recurringDrafts: number;
  remindersSent: number;
  remindersSkipped: number;
  overdueEvents: number;
  renewalAlerts: number;
  /** Items (or whole steps) that failed; everything else was still done. */
  failures: number;
}

/**
 * The daily billing run (plan section 18: "a scheduled job checks upcoming invoice due dates and subscription renewals
 * each day ... and records each alert"). Every step can run twice without doing anything twice: drafts are unique per
 * rule and period, reminders per invoice, day and audience, the overdue event per invoice, renewal alerts per
 * subscription and renewal date, and notifications and emails per dedupe key. One rule, reminder, invoice or subscription
 * that fails never stops the others, and nothing that fails stops tomorrow's run.
 */
@Injectable()
export class BillingDailyService implements OnModuleInit {
  private readonly logger = new Logger('BillingDaily');

  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
    private readonly subscriptions: SubscriptionsService,
    private readonly ledger: LedgerQueryService,
    private readonly notifications: NotificationService,
    private readonly outbox: OutboxService,
    private readonly jobs: JobRunner,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
  ) {
    this.jobs.register(BILLING_DAILY_JOB, async (payload) => {
      const day = String(payload.day);
      // Tomorrow is scheduled FIRST: whatever happens to today's run, the daily chain goes on.
      await this.scheduleFor(addDays(day, 1));
      const { failures } = await this.run(day);
      // Everything else is done. Failing the job makes the runner try today again (safe, nothing is done twice; it helps
      // with a passing fault) and keeps the error on the job row.
      if (failures) throw new Error(`${failures} billing item(s) failed on ${day}; the rest of the run was done (see the audit log, billing.daily.failed)`);
    });
  }

  async onModuleInit(): Promise<void> {
    if (!backgroundWorkersOn(this.env)) return; // tests run the day themselves
    // Today's run (at 09:00, or now if the server starts later); an existing one, even finished, is left alone.
    await this.scheduleFor(pkDate(this.clock.now()), true).catch((e) => this.logger.error(`Could not schedule the billing run: ${(e as Error).message}`));
  }

  private async scheduleFor(day: string, keepExisting = false): Promise<void> {
    const runAt = pkInstant(day, RUN_MINUTE);
    const dedupeKey = `${BILLING_DAILY_JOB}:${day}`;
    if (keepExisting) {
      await this.prisma.scheduledJob.createMany({ data: [{ type: BILLING_DAILY_JOB, dedupeKey, runAt, payload: { day } }], skipDuplicates: true });
      return;
    }
    if (await this.prisma.scheduledJob.findUnique({ where: { dedupeKey }, select: { id: true } })) return;
    await this.jobs.schedule(BILLING_DAILY_JOB, dedupeKey, runAt, { day }, null);
  }

  async run(day: string): Promise<DailyRunResult> {
    const failures: DailyFailure[] = [];
    // A whole step that fails (its own query, not one item) does not stop the steps after it.
    const step = async <T>(name: DailyFailure['step'], nothing: T, work: () => Promise<T>): Promise<T> => {
      try {
        return await work();
      } catch (error) {
        failures.push({ step: name, targetType: 'billing_run', targetId: name, key: day, what: `the whole "${name}" step`, error });
        return nothing;
      }
    };
    const recurringDrafts = await step('recurring', 0, () => this.billing.generateRecurring(day, failures));
    const { sent, skipped } = await step('reminder', { sent: 0, skipped: 0 }, () => this.runReminders(day, failures));
    const overdueEvents = await step('overdue', 0, () => this.runOverdue(day, failures));
    const renewalAlerts = await step('renewal_alert', 0, () => this.subscriptions.runRenewalAlerts(day, failures));
    for (const f of failures) await this.report(day, f);
    return { recurringDrafts, remindersSent: sent, remindersSkipped: skipped, overdueEvents, renewalAlerts, failures: failures.length };
  }

  /** Makes a failure visible. Logged every time; audited and told once per problem. Never throws. */
  private async report(day: string, f: DailyFailure): Promise<void> {
    this.logger.error(`Billing run ${day}: ${f.step} failed for ${f.targetType} ${f.targetId}: ${(f.error as Error)?.message}`);
    const { code, message } = failureText(f.error);
    const notice = FAILURE_NOTICE[f.step];
    try {
      await this.prisma.$transaction(async (tx) => {
        const recorded = await tx.auditLog.findFirst({
          where: { action: 'billing.daily.failed', targetType: f.targetType, targetId: f.targetId, AND: [{ details: { path: ['step'], equals: f.step } }, { details: { path: ['key'], equals: f.key } }] },
          select: { id: true },
        });
        if (!recorded) await this.audit.record({ actorId: null, action: 'billing.daily.failed', targetType: f.targetType, targetId: f.targetId, reason: code, details: { step: f.step, key: f.key, day, message } }, tx);
        for (const person of await this.billing.holders(tx, notice.permission)) {
          await this.notifications.create(tx, {
            recipientId: person.id,
            type: notice.type,
            title: notice.title,
            body: `The daily billing run could not handle ${f.what}: ${message}. ${notice.fix}`,
            link: notice.link,
            dedupeKey: `billing_failed:${f.step}:${f.targetId}:${f.key}`,
          });
        }
      });
    } catch (error) {
      this.logger.error(`Billing run ${day}: the failure of ${f.targetType} ${f.targetId} could not be recorded: ${(error as Error).message}`);
    }
  }

  /**
   * Reminders whose day has come. Never for a paid or cancelled invoice, nor one whose payment is recorded and waits for
   * approval. When several reminders of an invoice are due at once (missed days), only the latest one is sent.
   */
  async runReminders(day: string, failures: DailyFailure[] = []): Promise<{ sent: number; skipped: number }> {
    const due = await this.prisma.invoiceReminder.findMany({ where: { status: 'scheduled', scheduledFor: { lte: dbDate(day) } }, orderBy: [{ invoiceId: 'asc' }, { offsetDays: 'asc' }] });
    const groups = new Map<string, typeof due>();
    for (const r of due) {
      const key = `${r.invoiceId}:${r.audience}`;
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    let sent = 0;
    let skipped = 0;
    for (const list of groups.values()) {
      const latest = list[list.length - 1];
      try {
        for (const r of list.slice(0, -1)) {
          await this.prisma.invoiceReminder.updateMany({ where: { id: r.id, status: 'scheduled' }, data: { status: 'skipped', reason: 'A later reminder replaced it' } });
          skipped++;
        }
        const outcome = await withDbRules(() => this.prisma.$transaction((tx) => this.sendReminder(tx, latest.id, day)));
        if (outcome === 'sent') sent++;
        else if (outcome === 'skipped') skipped++;
      } catch (error) {
        // It stays scheduled: the next run tries it again (until it is too late to send).
        failures.push({ step: 'reminder', targetType: 'invoice_reminder', targetId: latest.id, key: dayOf(latest.scheduledFor), what: `the ${latest.audience} reminder of ${dayOf(latest.scheduledFor)} of an invoice`, error });
      }
    }
    return { sent, skipped };
  }

  private async sendReminder(tx: Prisma.TransactionClient, reminderId: string, day: string): Promise<'sent' | 'skipped' | 'none'> {
    await tx.$queryRaw`SELECT id FROM invoice_reminders WHERE id = ${reminderId}::uuid FOR UPDATE`;
    const r = await tx.invoiceReminder.findUniqueOrThrow({ where: { id: reminderId }, include: { invoice: { include: { party: { select: { name: true, email: true } } } } } });
    if (r.status !== 'scheduled') return 'none';
    const inv = r.invoice;
    const skip = async (reason: string) => {
      await tx.invoiceReminder.update({ where: { id: r.id }, data: { status: 'skipped', reason } });
      return 'skipped' as const;
    };
    if (inv.status === 'cancelled') return skip('Invoice cancelled');
    if (inv.status !== 'issued') return skip('The invoice is not issued');
    // An invoice with its own ledger entry waits for that entry; one without (the manual workflow) stands by itself.
    const entry = inv.journalEntryId ? await tx.journalEntry.findUnique({ where: { id: inv.journalEntryId }, select: { status: true } }) : null;
    if (inv.journalEntryId && (!entry || entry.status === 'rejected')) return skip('The ledger entry of the invoice was rejected');
    const totals = (await this.ledger.allocationTotals('invoice', [inv.id], tx)).get(inv.id) ?? { paid: ZERO, committed: ZERO };
    const total = dec(inv.total);
    if (totals.paid.gte(total)) return skip(ALREADY_PAID);
    if (totals.committed.gte(total)) return skip(PAYMENT_WAITS);
    const late = daysDiff(dayOf(r.scheduledFor), day);
    if (late > LATE_GRACE_DAYS) return skip(`Missed: the reminder day was ${late} days ago`);

    const due = dayOf(inv.dueDate);
    const balance = `${inv.currency} ${money(total.minus(totals.paid))}`;
    if (r.audience === 'staff') {
      const to = inv.assignedToId ?? inv.issuedBy ?? inv.createdBy;
      if (!to) return skip('Nobody is assigned to this invoice');
      const overdue = r.offsetDays > 0;
      const created = await this.notifications.create(tx, {
        recipientId: to,
        type: overdue ? 'invoice_overdue' : 'invoice_due',
        title: overdue ? `Invoice ${inv.number} is ${r.offsetDays} days overdue` : r.offsetDays === 0 ? `Invoice ${inv.number} is due today` : `Invoice ${inv.number} is due in ${-r.offsetDays} days`,
        body: `${inv.party.name}: ${balance} still open (due ${due}).`,
        link: `/billing/invoices/${inv.id}`,
        dedupeKey: `reminder:${r.id}`,
      });
      const n = await tx.notification.findUnique({ where: { recipientId_dedupeKey: { recipientId: to, dedupeKey: `reminder:${r.id}` } }, select: { id: true } });
      if (!created && !n) return skip('The assigned person has left');
      await tx.invoiceReminder.update({ where: { id: r.id }, data: { status: 'sent', sentAt: this.clock.now(), notificationId: n?.id ?? null } });
      return 'sent';
    }
    // The client hears nothing about an invoice whose ledger entry is not approved yet (review decision 1).
    if (inv.journalEntryId && entry?.status !== 'posted') return skip('The ledger entry of the invoice is not approved yet');
    const s = await this.billing.settingsValue(tx);
    if (!s.customerEmails.enabled || !s.customerEmails.fromAddress) return skip('Customer emails are switched off in the billing settings');
    if (!inv.party.email) return skip('The client has no email address');
    const email = await tx.billingCustomerEmail.upsert({
      where: { dedupeKey: `reminder:${r.id}` },
      create: { invoiceId: inv.id, kind: 'reminder', reminderOffset: r.offsetDays, toAddress: inv.party.email, dedupeKey: `reminder:${r.id}`, nextAttemptAt: this.clock.now() },
      update: {},
    });
    await tx.invoiceReminder.update({ where: { id: r.id }, data: { status: 'sent', sentAt: this.clock.now(), customerEmailId: email.id } });
    return 'sent';
  }

  /** The "invoice overdue" event, once per invoice, the first day an issued invoice is past its due date and still open. */
  async runOverdue(day: string, failures: DailyFailure[] = []): Promise<number> {
    const candidates = await this.prisma.invoice.findMany({ where: { status: 'issued', overdueEventAt: null, dueDate: { lt: dbDate(day) } }, select: { id: true, number: true, dueDate: true } });
    let count = 0;
    for (const { id, number, dueDate } of candidates) {
      try {
        const done = await this.prisma.$transaction(async (tx) => {
          const inv = await tx.invoice.findUniqueOrThrow({ where: { id } });
          const entry = inv.journalEntryId ? await tx.journalEntry.findUnique({ where: { id: inv.journalEntryId }, select: { status: true } }) : null;
          if (inv.journalEntryId && (!entry || entry.status === 'rejected')) return false;
          const paid = (await this.ledger.allocationTotals('invoice', [id], tx)).get(id)?.paid ?? ZERO;
          if (paid.gte(inv.total)) return false;
          const { count: claimed } = await tx.invoice.updateMany({ where: { id, overdueEventAt: null }, data: { overdueEventAt: this.clock.now() } });
          if (!claimed) return false;
          await this.outbox.emit({ type: 'billing.invoice.overdue', actor: 'system', payload: { invoiceNumber: inv.number, dueDate: dayOf(inv.dueDate), daysOverdue: daysDiff(dayOf(inv.dueDate), day) } }, tx);
          return true;
        });
        if (done) count++;
      } catch (error) {
        failures.push({ step: 'overdue', targetType: 'invoice', targetId: number, key: dayOf(dueDate), what: `the overdue invoice ${number}`, error });
      }
    }
    return count;
  }
}
