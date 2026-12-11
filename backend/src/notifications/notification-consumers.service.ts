import { Injectable, OnModuleInit } from '@nestjs/common';
import type { OutboxEvent, OutboxEventType } from '@aceva/contracts';
import { OutboxConsumerRunner } from '../events/outbox-consumer-runner.service';
import type { Prisma } from '../generated/prisma/client';
import { NotificationRouter } from './notification-router.service';
import { NotificationService } from './notification.service';
import { HANDLED_EVENT_TYPES, sentElsewhereOf } from './rules/notification-mappers';

/** The reader's name in outbox_consumers. Never rename it (a new name would start reading from "now" again). */
export const M12_NOTIFICATIONS_CONSUMER = 'm12-notifications';

/**
 * Module 12's notices, as a second reader of the one outbox runner (the first is Module 14's `notifications`; the two never take the
 * same event type). For each event the router says who is told what (`rules/notification-mappers.ts`), and every notice is written
 * through the Module 14 core in the reader's own transaction: the notice and its email delivery row exist together, once per person
 * and dedupe key, or not at all. Nothing is sent here: the core's delivery worker sends the queued mails later.
 *
 *  - Where an older mailer already mails the event (tasks.mail, performance.mail, activity.alert-mail, the monthly scorecard job), the
 *    delivery row is made as skipped `sent_by:<name>`, so nobody gets two mails.
 *  - A routine notice (not an approval, not a security alert) may wait for a manager's daily summary.
 *  - An event older than 48 hours is handled without a notice.
 */
@Injectable()
export class NotificationConsumers implements OnModuleInit {
  constructor(
    private readonly runner: OutboxConsumerRunner,
    private readonly router: NotificationRouter,
    private readonly notifications: NotificationService,
  ) {}

  onModuleInit(): void {
    // The events of the mappers (version 1); a rule test makes sure each name is a real event type that no other reader of notices takes.
    this.runner.register({
      name: M12_NOTIFICATIONS_CONSUMER,
      types: [...HANDLED_EVENT_TYPES] as OutboxEventType[],
      handle: (event, tx) => this.handle(event, tx),
    });
  }

  async handle(event: OutboxEvent, tx: Prisma.TransactionClient): Promise<void> {
    const { notices } = await this.router.route(event, tx);
    for (const { draft, recipient, dedupeKey } of notices) {
      await this.notifications.create(tx, {
        recipientId: recipient.id,
        type: draft.type,
        title: draft.title,
        body: draft.body,
        link: draft.link || null,
        dedupeKey,
        sourceEventId: event.id,
        sentElsewhere: sentElsewhereOf(draft.emailBy),
        mayWait: !draft.essential,
      });
    }
  }
}
