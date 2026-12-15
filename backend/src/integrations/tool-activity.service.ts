import { Injectable } from '@nestjs/common';
import {
  type HubspotDealsQuery,
  type HubspotDealsView,
  INTEGRATION_ITEM_KINDS,
  type IntegrationItemKind,
  type IntegrationTool,
  isApolloTool,
  type ResolveToolActivityFlagRequest,
  type SalesToolStatusView,
  type ToolActivityFlagsQuery,
  type ToolActivityFlagView,
  type ToolActivityItemView,
  type ToolActivityQuery,
  type ToolActivityView,
} from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { AuditService } from '../access/audit.service';
import type { RequestInfo } from '../access/decorators';
import { ScopeService } from '../access/scope.service';
import { Clock } from '../common/clock';
import { companyDay } from '../common/pakistan-time';
import type { Prisma } from '../generated/prisma/client';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';
import { type SalesAccess, SalesAccessService } from '../sales/sales-access.service';
import { conflict, forbidden, notFound } from '../sales/sales-errors';
import { dayRange } from '../sales/sales-metrics.service';
import { person } from '../sales/sales-views';
import { ConnectionsService } from './connections.service';
import { IntegrationAlertsService } from './integration-alerts.service';

const LIST_LIMIT = 500;

const flagInclude = {
  item: { select: { id: true, tool: true, kind: true, occurredAt: true } },
  flaggedBy: { select: { id: true, empId: true, fullName: true } },
  resolvedBy: { select: { empId: true, fullName: true } },
} satisfies Prisma.IntegrationCountFlagInclude;
type FlagRow = Prisma.IntegrationCountFlagGetPayload<{ include: typeof flagInclude }>;

/**
 * Module 16, fair use (plan section 21): "Each salesperson sees their own synced activity and can flag a wrong count to
 * the sales manager." The manager (never the person who flagged it) keeps the count or leaves the item out of it; the
 * record itself is never changed or removed. Also: how fresh each tool's figures are, so nobody reads old numbers as
 * today's.
 */
@Injectable()
export class ToolActivityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: SalesAccessService,
    private readonly scope: ScopeService,
    private readonly connections: ConnectionsService,
    private readonly alerts: IntegrationAlertsService,
    private readonly notifications: NotificationService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  /** GET /sales/tool-status */
  async status(): Promise<SalesToolStatusView> {
    const connected = (s: string) => s === 'working' || s === 'failing';
    const tools = await this.connections.tools();
    const apolloTools = tools.filter((t) => isApolloTool(t));
    const [apollos, mailboxes, millionVerifier, hubspot] = await Promise.all([
      Promise.all(apolloTools.map((t) => this.connections.view(t))),
      this.connections.view('mailboxes'),
      this.connections.view('millionverifier'),
      tools.includes('hubspot') ? this.connections.view('hubspot') : null,
    ]);
    // One combined Apollo status: on when any account is on, failing when any account that is on fails, and only as
    // fresh as the stalest account that is on.
    // With none on, the accounts as they are (with one account this is exactly what it showed before).
    const on = apollos.filter((a) => connected(a.status));
    const pool = on.length ? on : apollos;
    const stalest = pool.some((a) => a.lastSuccessAt === null) ? null : (pool.map((a) => a.lastSuccessAt!).sort()[0] ?? null);
    return {
      apollo: { connected: on.length > 0, failing: on.some((a) => a.status === 'failing'), lastSuccessAt: stalest },
      mailboxes: { connected: connected(mailboxes.status), failing: mailboxes.status === 'failing', lastSuccessAt: mailboxes.lastSuccessAt },
      millionverifier: { connected: connected(millionVerifier.status), failing: millionVerifier.status === 'failing', creditsLeft: millionVerifier.creditsLeft },
      // Only once HubSpot has a key, so the answer is exactly what it was for a company that does not use HubSpot.
      ...(hubspot && hubspot.status !== 'not_connected'
        ? { hubspot: { connected: connected(hubspot.status), failing: hubspot.status === 'failing', lastSuccessAt: hubspot.lastSuccessAt } }
        : {}),
    };
  }

  /**
   * GET /sales/hubspot-deals: one person's HubSpot deals, shown read-only (plan Q11: the person, their sales manager, and
   * the CEO/Owner, Director and CTO, by the same rules as synced activity). Never part of the Pipeline or any target.
   */
  async hubspotDeals(actor: Actor, query: HubspotDealsQuery): Promise<HubspotDealsView> {
    const a = await this.access.of(actor);
    const who = query.empId && query.empId !== actor.empId ? await this.teamMember(a, query.empId) : { id: actor.id, empId: actor.empId, fullName: actor.fullName };
    const [rows, connection] = await Promise.all([
      this.prisma.integrationHubspotDeal.findMany({ where: { employeeId: who.id }, orderBy: [{ isClosed: 'asc' }, { closeDate: 'asc' }, { name: 'asc' }], take: LIST_LIMIT + 1 }),
      this.prisma.integrationConnection.findUnique({ where: { tool: 'hubspot' }, select: { lastSuccessAt: true, enabled: true } }),
    ]);
    // Shown only while HubSpot is on (the screen hides the card too).
    if (!connection?.enabled) rows.length = 0;
    return {
      person: person(who),
      lastSuccessAt: connection?.lastSuccessAt?.toISOString() ?? null,
      truncated: rows.length > LIST_LIMIT,
      deals: rows.slice(0, LIST_LIMIT).map((d) => ({
        id: d.id,
        name: d.name,
        pipeline: d.pipelineLabel,
        stage: d.stageLabel,
        amount: d.amount === null ? null : d.amount.toFixed(2),
        currencyCode: d.currencyCode,
        closeDate: d.closeDate?.toISOString() ?? null,
        closed: d.isClosed,
        won: d.isWon,
        updatedAt: d.hubspotUpdatedAt?.toISOString() ?? null,
      })),
    };
  }

  /** GET /sales/tool-activity */
  async activity(actor: Actor, query: ToolActivityQuery): Promise<ToolActivityView> {
    const a = await this.access.of(actor);
    const who = query.empId && query.empId !== actor.empId ? await this.teamMember(a, query.empId) : { id: actor.id, empId: actor.empId, fullName: actor.fullName };
    const day = query.day ?? companyDay(this.clock.now());
    const rows = await this.prisma.integrationItem.findMany({
      where: { employeeId: who.id, occurredAt: dayRange(day), duplicateOfId: null, kind: { not: 'new_contact' } },
      include: { lead: { select: { id: true, fullName: true, ownerId: true } }, flags: { orderBy: { flaggedAt: 'desc' }, take: 1 } },
      orderBy: [{ occurredAt: 'desc' }, { id: 'asc' }],
      take: LIST_LIMIT,
    });
    const counts = Object.fromEntries(INTEGRATION_ITEM_KINDS.map((k) => [k, 0])) as Record<IntegrationItemKind, number>;
    const items: ToolActivityItemView[] = [];
    for (const r of rows) {
      const kind = r.kind as IntegrationItemKind;
      if (!r.excludedAt) counts[kind]++;
      const flag = r.flags[0];
      items.push({
        id: r.id,
        tool: r.tool as IntegrationTool,
        kind,
        at: r.occurredAt.toISOString(),
        lead: r.lead && (await this.access.seesFull(a, r.lead.ownerId)) ? { id: r.lead.id, fullName: r.lead.fullName } : null,
        excluded: r.excludedAt !== null,
        flag: flag ? { id: flag.id, status: flag.resolvedAt ? 'resolved' : 'open', resolution: flag.resolution as 'kept' | 'excluded' | null } : null,
      });
    }
    return { person: person(who), day, counts, items, status: await this.status() };
  }

  /** POST /sales/tool-activity/:id/flag: only the person the item is counted for. */
  async flag(actor: Actor, itemId: string, reason: string, client: RequestInfo): Promise<ToolActivityFlagView> {
    const item = await this.prisma.integrationItem.findUnique({ where: { id: itemId }, select: { id: true, employeeId: true, duplicateOfId: true, excludedAt: true, kind: true, tool: true } });
    if (!item || item.employeeId !== actor.id || item.duplicateOfId || item.kind === 'new_contact') notFound('That is not one of your counted items');
    if (item.excludedAt) conflict('already_excluded', 'This item is already left out of your counts');
    const now = this.clock.now();
    const id = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`integration_flag:${itemId}`}, 0))`;
      if (await tx.integrationCountFlag.findFirst({ where: { itemId, resolvedAt: null }, select: { id: true } })) conflict('already_flagged', 'This item is already waiting for the sales manager');
      const flag = await tx.integrationCountFlag.create({ data: { itemId, flaggedById: actor.id, reason, flaggedAt: now }, select: { id: true } });
      await this.audit.record({ actorId: actor.id, action: 'integrations.count.flagged', targetType: 'integration_item', targetId: itemId, reason, ...client }, tx);
      for (const managerId of await this.managersOf(tx, actor.id)) {
        await this.notifications.create(tx, {
          recipientId: managerId,
          type: 'approval_waiting',
          title: `${actor.fullName} says a synced sales count is wrong`,
          body: reason,
          link: '/sales/reports',
          dedupeKey: `integration_flag:${flag.id}:${managerId}`,
        });
      }
      return flag.id;
    });
    return this.flagView(this.decider(await this.access.of(actor)), await this.prisma.integrationCountFlag.findUniqueOrThrow({ where: { id }, include: flagInclude }));
  }

  /** GET /sales/tool-activity/flags: the sales manager's team (the CEO / Owner sees all); everyone else their own. */
  async flags(actor: Actor, query: ToolActivityFlagsQuery): Promise<ToolActivityFlagView[]> {
    const access = await this.access.of(actor);
    const whose: Prisma.IntegrationCountFlagWhereInput = access.all ? {} : access.manage ? { OR: [{ flaggedById: actor.id }, { flaggedBy: this.scope.employeeWhere(actor.id) }] } : { flaggedById: actor.id };
    const status: Prisma.IntegrationCountFlagWhereInput = query.status === 'open' ? { resolvedAt: null } : query.status === 'resolved' ? { resolvedAt: { not: null } } : {};
    const rows = await this.prisma.integrationCountFlag.findMany({ where: { AND: [whose, status] }, include: flagInclude, orderBy: [{ flaggedAt: 'desc' }, { id: 'asc' }], take: LIST_LIMIT });
    const out: ToolActivityFlagView[] = [];
    const mayDecide = this.decider(access);
    for (const r of rows) out.push(await this.flagView(mayDecide, r));
    return out;
  }

  /** POST /sales/tool-activity/flags/:id/resolve */
  async resolve(actor: Actor, flagId: string, dto: ResolveToolActivityFlagRequest, client: RequestInfo): Promise<ToolActivityFlagView> {
    const access = await this.access.of(actor);
    const flag = await this.prisma.integrationCountFlag.findUnique({ where: { id: flagId }, include: flagInclude });
    if (!flag) notFound('Flag not found');
    if (flag.flaggedById === actor.id) forbidden('own_flag', 'Someone else decides your own flag');
    if (!(await this.access.canManage(access, flag.flaggedById))) forbidden('not_allowed', 'Only the sales manager of this person decides it');
    const now = this.clock.now();
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.integrationCountFlag.updateMany({ where: { id: flagId, resolvedAt: null }, data: { resolution: dto.resolution, resolvedById: actor.id, resolvedAt: now, note: dto.note } });
      if (!count) conflict('already_decided', 'This flag was already decided');
      if (dto.resolution === 'excluded') await tx.integrationItem.update({ where: { id: flag.itemId }, data: { excludedAt: now } });
      await this.audit.record({ actorId: actor.id, action: 'integrations.count.decided', targetType: 'integration_item', targetId: flag.itemId, reason: dto.note, details: { resolution: dto.resolution }, ...client }, tx);
      await this.notifications.create(tx, {
        recipientId: flag.flaggedById,
        type: 'sales_tool_problem',
        title: dto.resolution === 'excluded' ? 'Your flagged item was left out of your counts' : 'Your flagged item stays counted',
        body: dto.note,
        link: '/sales',
        dedupeKey: `integration_flag_decided:${flagId}`,
      });
    });
    return this.flagView(this.decider(access), await this.prisma.integrationCountFlag.findUniqueOrThrow({ where: { id: flagId }, include: flagInclude }));
  }

  /** Whether the caller may decide a flag of this person: their sales manager, never their own. */
  private decider(access: SalesAccess): (flaggerId: string) => Promise<boolean> {
    return async (flaggerId) => flaggerId !== access.actor.id && (await this.access.canManage(access, flaggerId));
  }

  private async teamMember(a: SalesAccess, empId: string): Promise<{ id: string; empId: string; fullName: string }> {
    const e = await this.prisma.employee.findUnique({ where: { empId }, select: { id: true, empId: true, fullName: true } });
    if (!e || !(a.all || (a.team && (await this.access.seesFull(a, e.id))))) forbidden('not_allowed', "You can only see your own or your sales team's synced activity");
    return e;
  }

  /** The sales managers whose line the person is in. */
  private async managersOf(tx: Prisma.TransactionClient, employeeId: string): Promise<string[]> {
    const out: string[] = [];
    for (const managerId of await this.alerts.salesManagers(tx)) if (managerId !== employeeId && (await this.scope.canAccess(managerId, employeeId))) out.push(managerId);
    return out;
  }

  private async flagView(mayDecide: (flaggerId: string) => Promise<boolean>, r: FlagRow): Promise<ToolActivityFlagView> {
    return {
      id: r.id,
      person: person(r.flaggedBy),
      item: { id: r.item.id, tool: r.item.tool as IntegrationTool, kind: r.item.kind as IntegrationItemKind, at: r.item.occurredAt.toISOString() },
      reason: r.reason,
      flaggedAt: r.flaggedAt.toISOString(),
      resolution: r.resolution as 'kept' | 'excluded' | null,
      note: r.note,
      resolvedBy: r.resolvedBy ? person(r.resolvedBy) : null,
      resolvedAt: r.resolvedAt?.toISOString() ?? null,
      canResolve: !r.resolvedAt && (await mayDecide(r.flaggedBy.id)),
    };
  }
}
