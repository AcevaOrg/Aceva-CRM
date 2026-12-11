import { vi } from 'vitest';
import { OutboxConsumerRunner } from '../../src/events/outbox-consumer-runner.service';
import { OutboxDispatcher } from '../../src/events/outbox-dispatcher.service';
import { M12_NOTIFICATIONS_CONSUMER } from '../../src/notifications/notification-consumers.service';
import { NotificationDeliveryService } from '../../src/notifications/notification-delivery.service';
import { NOTIFICATIONS_CONSUMER } from '../../src/notifications/notification-events.consumer';
import { NotificationPrefsService } from '../../src/notifications/notification-prefs.service';
import type { TestApp } from './app';

/**
 * Lets every kind of email through to everybody, for tests about how an email is made, sent and retried. Which kinds an
 * employee is really emailed is tested in employee-emails.test.ts.
 */
export function mailEveryKind(t: TestApp): void {
  vi.spyOn(t.app.get(NotificationPrefsService), 'staysInApp').mockResolvedValue(false);
}

/**
 * Background work is off in tests, so this runs by hand what the server runs on timers, in the order a notice travels: the older
 * mailers (the outbox dispatcher), the two readers that make notices (Module 14's and Module 12's), then the delivery worker that
 * sends the queued emails. Draining the readers once before a test starts them: a reader never replays what was written before it.
 */
export async function makeNotices(t: TestApp): Promise<void> {
  const runner = t.app.get(OutboxConsumerRunner);
  await runner.drain(NOTIFICATIONS_CONSUMER);
  await runner.drain(M12_NOTIFICATIONS_CONSUMER);
}

export async function deliverAll(t: TestApp): Promise<void> {
  await t.app.get(OutboxDispatcher).tick();
  await makeNotices(t);
  await t.app.get(NotificationDeliveryService).drain();
}
