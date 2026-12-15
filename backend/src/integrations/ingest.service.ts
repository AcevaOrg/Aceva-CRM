import { Injectable } from '@nestjs/common';
import type { IntegrationItemKind, IntegrationTool } from '@aceva/contracts';
import { ActivityRecorder } from '../activity/activity-recorder.service';
import { Clock } from '../common/clock';
import type { Prisma } from '../generated/prisma/client';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';
import { ActivitiesService } from '../sales/activities.service';
import { DncService } from '../sales/dnc.service';
import { SalesAccessService } from '../sales/sales-access.service';
import { ToolError } from './connectors/tool-error';
import { callPartners, holderAt, pickSameCall, pickSameEmail, SAME_CALL_WINDOW_MS, SAME_EMAIL_WINDOW_MS, type LinkPeriod } from './rules/item-rules';
import { APOLLO_TOOLS_WHERE, sourceOf, toolName } from './rules/tool-names';

type Tx = Prisma.TransactionClient;

/** An item as a connector hands it over. */
export interface IncomingItem {
  externalId: string;
  kind: Exclude<IntegrationItemKind, 'email_check'>;
  occurredAt: Date;
  externalUserId: string;
  contactEmail: string | null;
  mailboxAddress: string | null;
  /** Keep it only when the other side is one of Aceva's leads (an inbound email that does not say it is a reply). */
  onlyIfLead?: boolean;
  /** Logged in the tool long after it happened (HubSpot, plan Q6): recorded for the person, left out of the counts. */
  backdated?: boolean;
}

export interface IngestCounts {
  /** New items (the tool's id was not seen before). */
  items: number;
  /** Of those, the same email already received from the other tool. */
  duplicates: number;
  /** Of those, waiting for their tool user to be linked. */
  unmatched: number;
}

const KIND_TEXT: Record<IntegrationItemKind, string> = {
  email_sent: 'Email sent',
  reply: 'Reply received',
  bounce: 'Email bounced',
  call: 'Call made',
  email_check: 'Email address checked',
  meeting: 'Meeting',
};
const KIND_DONE: Record<IntegrationItemKind, string> = {
  email_sent: 'Sent an email',
  reply: 'Received a reply',
  bounce: 'Had an email bounce',
  call: 'Made a call',
  email_check: 'Checked an email address',
  meeting: 'Had a meeting',
};

/** As for a contact logged by hand: nothing may be dated more than a little ahead of the server's clock. */
const FUTURE_SLACK_MS = 5 * 60_000;

/** A reply older than this (arriving late, after an outage) is put on the timeline without a notification. */
const FRESH_REPLY_MS = 48 * 3_600_000;

interface StoredItem {
  id: string;
  tool: string;
  externalId: string;
  kind: string;
  occurredAt: Date;
  contactEmail: string | null;
  excludedAt?: Date | null;
}

/**
 * Module 16: every item a tool reports becomes one standard record (plan section 21: "who (Emp-ID), what, when, which
 * lead, and which tool"). The tool's own id is unique per tool, so nothing is counted twice, even if a sync runs again;
 * the same email seen by Apollo and by the mailbox counts once. An item of an unlinked tool user waits. An assigned item
 * matched to a lead goes on the lead's timeline (Module 15) and always into activity tracking (Module 4), marked with the
 * tool's name. No subject or message text ever reaches this service.
 */
@Injectable()
export class IngestService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activities: ActivitiesService,
    private readonly dnc: DncService,
    private readonly access: SalesAccessService,
    private readonly notifications: NotificationService,
    private readonly recorder: ActivityRecorder,
    private readonly clock: Clock,
  ) {}

  /** Saves a sync's items, oldest first, each in its own transaction. Running it again with the same items does nothing. */
  async ingest(tool: IntegrationTool, incoming: IncomingItem[]): Promise<IngestCounts> {
    const counts: IngestCounts = { items: 0, duplicates: 0, unmatched: 0 };
    if (!incoming.length) return counts;
    const seen = new Set<string>();
    const ids = incoming.map((i) => i.externalId);
    for (let i = 0; i < ids.length; i += 1000) {
      const rows = await this.prisma.integrationItem.findMany({ where: { tool, externalId: { in: ids.slice(i, i + 1000) } }, select: { externalId: true } });
      for (const r of rows) seen.add(r.externalId);
    }
    // A mail server (or a forged message) chooses its own dates: a date in the future would count on a later day and keep
    // a lead from ever being archived.
    const latest = this.clock.now().getTime() + FUTURE_SLACK_MS;
    const ordered = incoming.filter((i) => i.occurredAt.getTime() <= latest).sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
    // Apollo's calls are compared with HubSpot's only once HubSpot has sent a call (without HubSpot, Apollo works as before).
    const checkCalls = callPartners(tool) !== 'hubspot' || !!(await this.prisma.integrationItem.findFirst({ where: { tool: 'hubspot', kind: 'call' }, select: { id: true } }));
    for (const item of ordered) {
      if (seen.has(item.externalId)) continue;
      seen.add(item.externalId);
      const outcome = await this.prisma.$transaction((tx) => this.ingestOne(tx, tool, item, checkCalls));
      if (outcome === 'skipped') continue;
      counts.items++;
      if (outcome === 'duplicate') counts.duplicates++;
      if (outcome === 'unmatched') counts.unmatched++;
    }
    return counts;
  }

  /** Gives the waiting items of a tool user to whoever held it when they happened (after a link is made). */
  async assignWaiting(tool: IntegrationTool, externalUserId: string): Promise<number> {
    const waiting = await this.prisma.integrationItem.findMany({
      where: { tool, externalUserId, employeeId: null, duplicateOfId: null, kind: { not: 'new_contact' } },
      select: { id: true },
      orderBy: { occurredAt: 'asc' },
    });
    let assigned = 0;
    for (const { id } of waiting) {
      const done = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`integration_assign:${id}`}, 0))`;
        const item = await tx.integrationItem.findUniqueOrThrow({ where: { id } });
        if (item.employeeId) return false;
        const holder = holderAt(await this.links(tx, tool, externalUserId), item.occurredAt);
        if (!holder) return false;
        await this.assign(tx, item, holder);
        return true;
      });
      if (done) assigned++;
    }
    return assigned;
  }

  /** One MillionVerifier check (inside the caller's transaction): who asked for it is known, so nothing waits. */
  async recordCheck(tx: Tx, check: { id: string; employeeId: string; leadId: string; at: Date }): Promise<void> {
    const item = await tx.integrationItem.create({ data: { tool: 'millionverifier', externalId: `check:${check.id}`, kind: 'email_check', occurredAt: check.at, createdAt: this.clock.now() } });
    await this.assign(tx, item, check.employeeId, check.leadId);
  }

  /** Addresses a tool says have unsubscribed go on the do-not-contact list. Returns how many were new. */
  async unsubscribed(emails: string[], source: 'apollo' | 'mailbox'): Promise<number> {
    let added = 0;
    for (const email of [...new Set(emails)]) {
      try {
        if (await this.prisma.$transaction((tx) => this.dnc.addFromTool(tx, email, source))) added++;
      } catch {
        throw new ToolError('unavailable', 'An unsubscribe could not be saved to the do-not-contact list (check its key). It is tried again at the next sync');
      }
    }
    return added;
  }

  links(db: Tx | PrismaService, tool: string, externalUserId: string): Promise<LinkPeriod[]> {
    return db.integrationUserLink.findMany({ where: { tool, externalUserId }, select: { employeeId: true, linkedAt: true, closedAt: true } });
  }

  private async ingestOne(tx: Tx, tool: IntegrationTool, item: IncomingItem, checkCalls: boolean): Promise<'assigned' | 'duplicate' | 'unmatched' | 'skipped'> {
    // Two syncs (an Apollo account and the mailboxes, or two Apollo accounts) must not decide about the same email at once.
    const lock = item.mailboxAddress ?? item.contactEmail ?? item.externalId;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`integration_mail:${lock}`}, 0))`;
    if (await tx.integrationItem.findUnique({ where: { tool_externalId: { tool, externalId: item.externalId } }, select: { id: true } })) return 'skipped';
    if (item.onlyIfLead && !(item.contactEmail && (await this.leadByEmail(tx, item.contactEmail)))) return 'skipped';
    const sameId = (await this.sameEmail(tx, tool, item)) ?? (checkCalls ? await this.sameCall(tx, tool, item) : null);
    const row = await tx.integrationItem.create({
      data: {
        tool,
        externalId: item.externalId,
        kind: item.kind,
        occurredAt: item.occurredAt,
        externalUserId: item.externalUserId,
        mailboxAddress: item.mailboxAddress,
        contactEmail: item.contactEmail,
        duplicateOfId: sameId,
        // Kept, shown as left out, and never counted (the same as an item a flag excluded).
        excludedAt: item.backdated ? this.clock.now() : null,
        createdAt: this.clock.now(),
      },
    });
    const holder = holderAt(await this.links(tx, tool, item.externalUserId), item.occurredAt);
    if (sameId) {
      // The first record of the email stays the one that counts. If it was waiting and this one says who, it is theirs.
      const first = await tx.integrationItem.findUniqueOrThrow({ where: { id: sameId } });
      if (!first.employeeId && holder) await this.assign(tx, { ...first, contactEmail: first.contactEmail ?? item.contactEmail }, holder);
      return 'duplicate';
    }
    if (!holder) return 'unmatched';
    await this.assign(tx, row, holder);
    return 'assigned';
  }

  /** The same call already received from the partner tool (HubSpot and an Apollo account). */
  private async sameCall(tx: Tx, tool: IntegrationTool, item: IncomingItem): Promise<string | null> {
    const partner = callPartners(tool);
    if (item.kind !== 'call' || !item.contactEmail || !partner) return null;
    const candidates = await tx.integrationItem.findMany({
      where: {
        ...(partner === 'hubspot' ? { tool: 'hubspot' } : APOLLO_TOOLS_WHERE),
        kind: 'call',
        contactEmail: item.contactEmail,
        duplicateOfId: null,
        // A call left out (logged long after it happened) never hides the other tool's copy, which then counts.
        excludedAt: null,
        occurredAt: { gte: new Date(item.occurredAt.getTime() - SAME_CALL_WINDOW_MS), lte: new Date(item.occurredAt.getTime() + SAME_CALL_WINDOW_MS) },
        duplicates: { none: { tool } },
      },
      select: { id: true, tool: true, kind: true, occurredAt: true, mailboxAddress: true, contactEmail: true },
    });
    return pickSameCall(
      { tool, kind: item.kind, occurredAt: item.occurredAt, mailboxAddress: null, contactEmail: item.contactEmail },
      candidates.map((c) => ({ ...c, tool: c.tool as IntegrationTool, kind: c.kind as IntegrationItemKind })),
    );
  }

  private async sameEmail(tx: Tx, tool: IntegrationTool, item: IncomingItem): Promise<string | null> {
    const window = SAME_EMAIL_WINDOW_MS[item.kind];
    if (window === undefined || !item.mailboxAddress || tool === 'millionverifier') return null;
    const candidates = await tx.integrationItem.findMany({
      where: {
        // The other connections that see emails: every Apollo account and the mailboxes, except this one.
        OR: [{ tool: 'mailboxes' }, ...APOLLO_TOOLS_WHERE.OR],
        NOT: { tool },
        kind: item.kind,
        mailboxAddress: item.mailboxAddress,
        duplicateOfId: null,
        occurredAt: { gte: new Date(item.occurredAt.getTime() - window), lte: new Date(item.occurredAt.getTime() + window) },
        // each record matches at most one of this tool's
        duplicates: { none: { tool } },
      },
      select: { id: true, tool: true, kind: true, occurredAt: true, mailboxAddress: true, contactEmail: true },
    });
    return pickSameEmail(
      { tool, kind: item.kind, occurredAt: item.occurredAt, mailboxAddress: item.mailboxAddress, contactEmail: item.contactEmail },
      candidates.map((c) => ({ ...c, tool: c.tool as IntegrationTool, kind: c.kind as IntegrationItemKind })),
    );
  }

  private leadByEmail(tx: Tx, email: string) {
    return tx.salesLead.findFirst({ where: { emailNormalized: email, archivedAt: null }, select: { id: true, ownerId: true } });
  }

  /**
   * The lead an item goes to: the one with the other side's address, and only when this person may work on it (Module 15:
   * the lead's owner, or the sales manager for their team). Otherwise the item is counted for the person and touches no
   * lead: no timeline entry, no deal moved, nobody notified, and the lead is not named in the person's activity.
   */
  private async workableLead(tx: Tx, employeeId: string, email: string): Promise<string | undefined> {
    const lead = await this.leadByEmail(tx, email);
    if (!lead) return undefined;
    if (lead.ownerId === employeeId) return lead.id;
    const access = await this.access.of({ id: employeeId, empId: '', fullName: '', levelNumber: 0, roleKey: '' }, tx);
    return (await this.access.canManage(access, lead.ownerId)) ? lead.id : undefined;
  }

  /** Counts an item for a person: the lead's timeline when it matches a lead, activity tracking, and a reply alert. */
  private async assign(tx: Tx, item: StoredItem, employeeId: string, knownLeadId?: string): Promise<void> {
    const tool = item.tool as IntegrationTool;
    const kind = item.kind as IntegrationItemKind;
    // A HubSpot meeting is shown in synced activity only: it goes on no lead's timeline and in no activity log, so it never
    // counts toward "meetings booked" (plan docs/PLAN-HUBSPOT.md, Q5). An item logged long after it happened (plan Q6) is
    // only given to the person, shown as left out.
    if (kind === 'meeting' || (tool === 'hubspot' && item.excludedAt)) {
      await tx.integrationItem.update({ where: { id: item.id }, data: { employeeId, assignedAt: this.clock.now(), leadId: null, activityId: null } });
      return;
    }
    const person = await tx.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { empId: true } });
    const leadId = knownLeadId ?? (item.contactEmail ? await this.workableLead(tx, employeeId, item.contactEmail) : undefined);
    const summary = `${KIND_TEXT[kind]} (${toolName(tool)})`;
    const written = leadId
      ? await this.activities.recordFromTool(tx, { leadId, actorId: employeeId, kind, source: sourceOf(tool), externalId: item.externalId, at: item.occurredAt, summary })
      : null;
    await tx.integrationItem.update({
      where: { id: item.id },
      data: { employeeId, assignedAt: this.clock.now(), leadId: written ? leadId : null, activityId: written?.activityId ?? null },
    });
    await this.recorder.write(tx, [
      {
        employeeId,
        empId: person.empId,
        occurredAt: item.occurredAt,
        action: kind,
        module: 'Sales',
        description: `${KIND_DONE[kind]} (${toolName(tool)})`,
        target: written?.leadName ?? null,
        source: sourceOf(tool),
        dedupeKey: `tool:${tool}:${item.externalId}`.slice(0, 200),
        ip: null,
        city: null,
        device: null,
      },
    ]);
    // "A reply moves the deal to Replied and alerts its owner."
    if (written && kind === 'reply' && this.clock.now().getTime() - item.occurredAt.getTime() <= FRESH_REPLY_MS) {
      await this.notifications.create(tx, {
        recipientId: written.leadOwnerId,
        type: 'sales_reply',
        title: `Reply from ${written.leadName}`,
        body: `${toolName(tool)} reports a reply. Set the next step.`,
        link: `/sales/leads/${leadId}`,
        dedupeKey: `sales_reply:${written.activityId}`,
      });
    }
  }
}
