import { Injectable, OnModuleInit } from '@nestjs/common';
import type { OutboxEvent } from '@aceva/contracts';
import { OutboxDispatcher } from '../events/outbox-dispatcher.service';
import { SNAPSHOT_CONSUMER } from './rules/statement-snapshot-rules';
import { StatementSnapshotService } from './statement-snapshot.service';

/**
 * Module 10's outbox consumer, registered on the ONE shared OutboxDispatcher (contract in events/outbox-dispatcher.service.ts: `handle`
 * MUST be idempotent; throwing means "retry later"). Keep the consumer NAME: deliveries are recorded per consumer name in
 * `outbox_deliveries`, and a renamed consumer would receive old events again:
 *
 *   statements.snapshot   finance.period.closed v1 { month, byEmpId }   ->   StatementSnapshotService.ensure(month, byEmpId, 'close')
 *
 * The month's five statements are stored once per close (design 6.2). Handling is idempotent and safe to retry: a month that is not
 * closed any more (the event was late, the month was reopened) is handled with nothing stored, a snapshot that already exists is left
 * alone, an approver the system does not know is stored as no creator. An event for a month that has been closed twice since stores
 * the second close's version once, and the second event finds it. The consumer never throws for those cases; a real failure (the
 * database is down, a statement cannot be built) throws, and the dispatcher retries it with a growing delay.
 */
@Injectable()
export class StatementSnapshotConsumer implements OnModuleInit {
  constructor(
    private readonly dispatcher: OutboxDispatcher,
    private readonly snapshots: StatementSnapshotService,
  ) {}

  onModuleInit(): void {
    this.dispatcher.register({
      name: SNAPSHOT_CONSUMER,
      handles: [{ type: 'finance.period.closed', version: 1 }],
      handle: (event) => this.handle(event),
    });
  }

  /** One `finance.period.closed` event. Any other event type is ignored (the dispatcher only sends the type registered above). */
  async handle(event: OutboxEvent): Promise<void> {
    if (event.type !== 'finance.period.closed') return;
    await this.snapshots.ensure(event.payload.month, event.payload.byEmpId, 'close');
  }
}
