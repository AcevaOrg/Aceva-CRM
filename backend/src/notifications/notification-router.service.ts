import { Injectable } from '@nestjs/common';
import type { OutboxEvent } from '@aceva/contracts';
import { Clock } from '../common/clock';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationRecipients, type Recipient } from './notification-recipients.service';
import { mapEvent, type MapperEvent, type MapperFacts, type NoticeDraft, type SkipReason } from './rules/notification-mappers';
import { resolveDedupeKey } from './rules/notification-dedupe';

type Db = PrismaService | Prisma.TransactionClient;

/** One notice for one person: the draft of the mapper, who gets it, and its dedupe key for that person. */
export interface DeliverableNotice {
  draft: NoticeDraft;
  recipient: Recipient;
  dedupeKey: string;
}

export interface RouteResult {
  notices: DeliverableNotice[];
  /** Why nothing was made (`stale`, `not_mapped`, `no_notice`...), or null when there is at least one notice. */
  skipped: SkipReason | null;
}

const EMP_ID = /^ACV-\d{4,}$/;

/** Every Emp-ID that appears in a payload (a few levels deep), for looking names up. */
function empIdsIn(value: unknown, into: Set<string>, depth = 0): void {
  if (typeof value === 'string') {
    if (EMP_ID.test(value)) into.add(value);
  } else if (depth < 3 && Array.isArray(value)) {
    for (const item of value) empIdsIn(item, into, depth + 1);
  } else if (depth < 3 && value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) empIdsIn(item, into, depth + 1);
  }
}

/**
 * The router (Module 12): one outbox event in, the list of "this person gets this notice" out. It is the only place that joins the pure
 * mappers (`rules/notification-mappers.ts`: what is said, and the recipient RULES) with the database (who those rules name today).
 *
 * Nothing is written here and nothing is sent. The same event always gives the same notices and the same dedupe keys, so a replay
 * creates nothing new.
 *
 *  - An event that is older than 48 hours, of a type nobody maps, of another version or with a payload that is not what its contract
 *    says gives no notices (the reader counts it as handled). The 48 hour cut-off keeps a long outage from flooding the bell.
 *  - The facts a text needs and the event does not carry (names, a task title, the details of a security alert) are looked up only
 *    for events that are going to produce a notice.
 *  - Errors of the database are NOT caught: the reader's attempt is rolled back and tried again later with a growing delay.
 */
@Injectable()
export class NotificationRouter {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly recipients: NotificationRecipients,
  ) {}

  /** `db`: the reader's transaction, so the lookups run on its connection (its time limit is short). */
  async route(event: OutboxEvent, db: Db = this.prisma): Promise<RouteResult> {
    const mapperEvent: MapperEvent = { id: event.id, type: event.type, version: event.version, occurredAt: event.occurredAt, actor: event.actor, payload: event.payload as Record<string, unknown> };
    const now = this.clock.now();
    // First pass without facts: cheap, and it answers "stale", "not mapped" or "no payload" before any lookup.
    const first = mapEvent(mapperEvent, { now });
    if (first.skipped) return { notices: [], skipped: first.skipped };

    const facts = await this.facts(mapperEvent, db);
    const mapped = mapEvent(mapperEvent, { now, facts });
    if (mapped.skipped) return { notices: [], skipped: mapped.skipped };

    const notices: DeliverableNotice[] = [];
    const seen = new Set<string>();
    for (const draft of mapped.drafts) {
      for (const recipient of await this.recipients.resolve(draft.recipients, draft.excludeEmpIds, db)) {
        const dedupeKey = resolveDedupeKey(draft.dedupeKey, recipient.empId);
        const once = `${recipient.id}|${dedupeKey}`;
        if (seen.has(once)) continue; // the same person twice for the same notice: the first draft wins
        seen.add(once);
        notices.push({ draft, recipient, dedupeKey });
      }
    }
    return { notices, skipped: notices.length === 0 ? 'no_notice' : null };
  }

  private async facts(event: MapperEvent, db: Db): Promise<MapperFacts> {
    const empIds = new Set<string>();
    empIdsIn(event.payload, empIds);
    if (EMP_ID.test(event.actor)) empIds.add(event.actor);
    const names: Record<string, string> = {};
    if (empIds.size > 0) {
      const people = await db.employee.findMany({ where: { empId: { in: [...empIds] } }, select: { empId: true, fullName: true } });
      for (const p of people) names[p.empId] = p.fullName;
    }

    const taskTitles: Record<string, string> = {};
    const number = event.payload.number;
    if (event.type.startsWith('task.') && typeof number === 'string') {
      const task = await db.task.findUnique({ where: { number }, select: { number: true, title: true } });
      if (task) taskTitles[task.number] = task.title;
    }

    let alertDetails: string | null = null;
    const alertId = event.payload.alertId;
    if (event.type === 'activity.alert.raised' && typeof alertId === 'string') {
      alertDetails = (await db.securityAlert.findUnique({ where: { id: alertId }, select: { details: true } }))?.details ?? null;
    }
    return { names, taskTitles, alertDetails };
  }
}
