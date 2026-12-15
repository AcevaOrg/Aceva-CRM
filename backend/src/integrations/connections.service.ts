import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
  APOLLO_ACCOUNTS_MAX,
  APOLLO_TOOL_PREFIX,
  type CreateApolloAccountRequest,
  INTEGRATION_SETTINGS,
  isApolloTool,
  type IntegrationConnectionView,
  type IntegrationOverviewView,
  type IntegrationRunResult,
  type IntegrationRunTrigger,
  type IntegrationRunView,
  type IntegrationSettings,
  type IntegrationSyncMinutes,
  type IntegrationTestResultView,
  type IntegrationTool,
  type IntegrationToolDetailView,
  type LinkToolUserRequest,
  type OutboxEvent,
  type ToolUserView,
  type UnmatchedItemView,
  type IntegrationItemKind,
  type UpdateIntegrationRequest,
} from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { AuditService } from '../access/audit.service';
import type { RequestInfo } from '../access/decorators';
import { CryptoService } from '../auth/crypto.service';
import { StepUpService } from '../auth/step-up.service';
import { Clock } from '../common/clock';
import { companyDay, companyDayRange, dbDate } from '../common/pakistan-time';
import { OutboxConsumerRunner } from '../events/outbox-consumer-runner.service';
import type { IntegrationConnection, IntegrationSyncRun, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SalesMetricsService } from '../sales/sales-metrics.service';
import { badRequest, conflict, notFound } from '../sales/sales-errors';
import { person } from '../sales/sales-views';
import { ModuleSettingsService } from '../settings/module-settings.service';
import { ApolloClient } from './connectors/apollo.client';
import { HubspotClient, type HubspotObject } from './connectors/hubspot.client';
import { MillionVerifierClient } from './connectors/millionverifier.client';
import { safeMessage, ToolError } from './connectors/tool-error';
import { IngestService } from './ingest.service';
import { IntegrationAlertsService } from './integration-alerts.service';
import { apolloUser, type ToolAccount } from './rules/apollo-rules';
import { hubspotOwner } from './rules/hubspot-rules';
import { creditRunwayDays, creditsUsedPerDay, CREDIT_BURN_DAYS } from './rules/health-rules';
import { keyRotationDueAt, rotatesKey, statusOf } from './rules/sync-rules';
import { APOLLO_TOOLS_WHERE, toolLabel, toolOrder } from './rules/tool-names';

type Tx = Prisma.TransactionClient;

export const INTEGRATIONS_OFFBOARDING_CONSUMER = 'integrations-offboarding';
const RUNS_SHOWN = 15;
const UNMATCHED_SHOWN = 200;

/** What a HubSpot key is checked for on "Test connection" (owners are required; these are optional, like Apollo's calls). */
const HUBSPOT_LISTS: Array<{ object: HubspotObject; label: string }> = [
  { object: 'calls', label: 'Calls' },
  { object: 'meetings', label: 'Meetings' },
  { object: 'contacts', label: 'New contacts' },
  { object: 'deals', label: 'Deals (shown only, never counted)' },
];

/** A link never ends before it began, even when two servers' clocks differ a little. */
const closingTime = (linkedAt: Date, now: Date): Date => (now.getTime() > linkedAt.getTime() ? now : linkedAt);

/** One Apollo seat per person across every Apollo account: links to any Apollo account take the same lock. */
const linkLockKey = (tool: IntegrationTool): string => `integration_link:${isApolloTool(tool) ? 'apollo' : tool}`;

/** An added Apollo account (not the first one, and not MillionVerifier or the mailboxes). */
const isAddedAccount = (tool: string): boolean => tool.startsWith(APOLLO_TOOL_PREFIX) && isApolloTool(tool);

export function runView(r: IntegrationSyncRun): IntegrationRunView {
  return {
    id: r.id,
    tool: r.tool as IntegrationTool,
    trigger: r.trigger as IntegrationRunTrigger,
    startedAt: r.startedAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
    items: r.items,
    duplicates: r.duplicates,
    unmatched: r.unmatched,
    result: r.result as IntegrationRunResult,
    attempt: r.attempt,
    error: r.error,
  };
}

/**
 * Module 16: the connection hub (plan section 21, "How a tool is connected"). The CTO or the Director pastes a key, which
 * is encrypted at once (AES-256-GCM, with the encryption key kept outside the database) and never sent back: the screens
 * get its last 4 characters. A key is tested before the connection is turned on. Saving or removing a key and turning a
 * connection off need "confirm again"; every step is audited, and a changed key or a connection turned off is also a
 * security event (Module 4 records the request; the CTO and the Director are told). Tool users are linked to Emp-IDs;
 * when a salesperson leaves, their links are closed and their history stays.
 *
 * Option B: there can be several Apollo accounts (one per sales team). The first is "apollo"; each added one is
 * "apollo-<label>" with its own key, users, links, schedule, status, items, runs and alerts. An added account starts with
 * no key and turned off, and is removed as a whole (its key is erased, its history stays, its name is not used again).
 */
@Injectable()
export class ConnectionsService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly stepUp: StepUpService,
    private readonly audit: AuditService,
    private readonly apollo: ApolloClient,
    private readonly millionVerifier: MillionVerifierClient,
    private readonly hubspot: HubspotClient,
    private readonly ingest: IngestService,
    private readonly alerts: IntegrationAlertsService,
    private readonly metrics: SalesMetricsService,
    private readonly settings: ModuleSettingsService,
    private readonly runner: OutboxConsumerRunner,
    private readonly clock: Clock,
  ) {}

  onModuleInit(): void {
    this.runner.register({ name: INTEGRATIONS_OFFBOARDING_CONSUMER, types: ['employee.offboarded'], handle: (event, tx) => this.onOffboarded(event, tx) });
  }

  // ----------------------------------------------------------------------------------------------------------- reads

  /** The connections that exist and are not removed, in screen order (the first Apollo account first). */
  async tools(db: Tx | PrismaService = this.prisma): Promise<IntegrationTool[]> {
    const rows = await db.integrationConnection.findMany({ where: { removedAt: null }, select: { tool: true } });
    return rows.map((r) => r.tool as IntegrationTool).sort(toolOrder);
  }

  /** Removed Apollo accounts: what waits under them is not shown (nobody can link it any more). */
  private async removedTools(): Promise<string[]> {
    return (await this.prisma.integrationConnection.findMany({ where: { removedAt: { not: null } }, select: { tool: true } })).map((r) => r.tool);
  }

  /** GET /integrations */
  async overview(): Promise<IntegrationOverviewView> {
    const settings = await this.settings.value<IntegrationSettings>(INTEGRATION_SETTINGS);
    const connections: IntegrationConnectionView[] = [];
    for (const tool of await this.tools()) connections.push(await this.view(tool));
    const removed = await this.removedTools();
    const [unmatchedUsers, unmatchedItems] = await Promise.all([
      this.prisma.integrationToolUser.count({ where: { goneAt: null, tool: { notIn: removed }, links: { none: { closedAt: null } } } }),
      this.prisma.integrationItem.count({ where: { employeeId: null, duplicateOfId: null, kind: { not: 'new_contact' }, tool: { notIn: removed } } }),
    ]);
    return { connections, alerts: await this.alerts.open(), unmatchedUsers, unmatchedItems, settings };
  }

  /** One connection as the screens see it. `row` lets a caller show a connection that was just removed. */
  async view(tool: IntegrationTool, row?: IntegrationConnection): Promise<IntegrationConnectionView> {
    const c = row ?? (await this.row(tool));
    const now = this.clock.now();
    const settings = await this.settings.value<IntegrationSettings>(INTEGRATION_SETTINGS);
    const [itemsToday, connectedBy, configured] = await Promise.all([
      this.prisma.integrationItem.count({ where: { tool, createdAt: { gte: companyDayRange(companyDay(now)).start } } }),
      c.connectedById ? this.prisma.employee.findUnique({ where: { id: c.connectedById }, select: { empId: true, fullName: true } }) : null,
      this.configured(c),
    ]);
    let usedPerDay: number | null = null;
    if (tool === 'millionverifier') {
      const readings = await this.prisma.integrationCreditReading.findMany({ where: { at: { gte: new Date(now.getTime() - CREDIT_BURN_DAYS * 86_400_000) } }, select: { at: true, creditsLeft: true }, orderBy: { at: 'asc' } });
      usedPerDay = creditsUsedPerDay(readings, now);
    }
    return {
      tool,
      label: toolLabel(tool, c.displayName),
      displayName: c.displayName,
      removable: isAddedAccount(tool) && c.removedAt === null,
      status: statusOf({ configured, enabled: c.enabled, paused: c.paused, failingSince: c.failingSince }),
      keyLast4: c.keyLast4,
      keySetAt: c.keySetAt?.toISOString() ?? null,
      keyRotationDueAt: rotatesKey(tool) && c.keySetAt ? keyRotationDueAt(c.keySetAt).toISOString() : null,
      testedAt: c.testedAt?.toISOString() ?? null,
      syncEveryMin: c.syncEveryMin as IntegrationSyncMinutes,
      connectedAt: c.connectedAt?.toISOString() ?? null,
      connectedBy: connectedBy ? person(connectedBy) : null,
      lastSuccessAt: c.lastSuccessAt?.toISOString() ?? null,
      failingSince: c.failingSince?.toISOString() ?? null,
      lastError: c.lastError,
      nextSyncAt: c.enabled && !c.paused ? (c.nextSyncAt?.toISOString() ?? null) : null,
      itemsToday,
      callsUsed: c.callsUsed,
      callsLimit: c.callsLimit,
      creditsLeft: c.creditsLeft,
      creditsUsedPerDay: usedPerDay,
      creditsRunwayDays: tool === 'millionverifier' ? creditRunwayDays(c.creditsLeft, usedPerDay) : null,
      creditsAlertBelow: tool === 'millionverifier' ? settings.creditsAlertBelow : null,
    };
  }

  async runs(tool?: IntegrationTool, take = RUNS_SHOWN): Promise<IntegrationRunView[]> {
    const where = tool ? { tool } : { tool: { notIn: await this.removedTools() } };
    const rows = await this.prisma.integrationSyncRun.findMany({ where, orderBy: [{ startedAt: 'desc' }, { id: 'desc' }], take });
    return rows.map(runView);
  }

  /** GET /integrations/:tool */
  async detail(tool: IntegrationTool): Promise<IntegrationToolDetailView> {
    return { connection: await this.view(tool), users: await this.users(tool), runs: await this.runs(tool, 8) };
  }

  /** GET /integrations/:tool/users: only this connection's users (each Apollo account lists its own). */
  async users(tool: IntegrationTool): Promise<ToolUserView[]> {
    if (tool === 'millionverifier') return [];
    await this.row(tool);
    const [users, waiting] = await Promise.all([
      this.prisma.integrationToolUser.findMany({
        where: { tool },
        include: { links: { include: { employee: { select: { empId: true, fullName: true } } }, orderBy: { linkedAt: 'desc' } } },
        orderBy: [{ name: 'asc' }, { externalUserId: 'asc' }],
      }),
      this.prisma.integrationItem.groupBy({ by: ['externalUserId'], where: { tool, employeeId: null, duplicateOfId: null, kind: { not: 'new_contact' } }, _count: { _all: true } }),
    ]);
    const waitingBy = new Map(waiting.map((w) => [w.externalUserId, w._count._all]));
    const suggested = tool === 'hubspot' ? await this.hubspotSuggestions(users) : new Map<string, string>();
    return users.map((u) => {
      const open = u.links.find((l) => !l.closedAt) ?? null;
      const lastClosed = u.links.filter((l) => l.closedAt).sort((a, b) => b.closedAt!.getTime() - a.closedAt!.getTime())[0] ?? null;
      return {
        tool,
        externalUserId: u.externalUserId,
        name: u.name,
        email: u.email,
        linkedTo: open ? person(open.employee) : null,
        linkedAt: open?.linkedAt.toISOString() ?? null,
        closedAt: lastClosed?.closedAt?.toISOString() ?? null,
        gone: u.goneAt !== null,
        waitingItems: waitingBy.get(u.externalUserId) ?? 0,
        suggestedEmpId: open ? null : (suggested.get(u.externalUserId) ?? null),
      };
    });
  }

  /**
   * HubSpot only (plan Q9): for each owner nobody is linked to, the active salesperson whose work email is the owner's
   * email, unless that person already holds a HubSpot seat. Only a suggestion: nothing is linked until someone clicks.
   */
  private async hubspotSuggestions(users: Array<{ externalUserId: string; email: string; goneAt: Date | null; links: Array<{ closedAt: Date | null }> }>): Promise<Map<string, string>> {
    const open = users.filter((u) => !u.goneAt && !u.links.some((l) => !l.closedAt));
    const emails = [...new Set(open.map((u) => u.email.toLowerCase()))];
    if (!emails.length) return new Map();
    const people = await this.metrics.salespeople(this.prisma, { officialEmail: { in: emails, mode: 'insensitive' } });
    if (!people.length) return new Map();
    const seated = new Set((await this.prisma.integrationUserLink.findMany({ where: { tool: 'hubspot', closedAt: null }, select: { employeeId: true } })).map((l) => l.employeeId));
    const withEmail = await this.prisma.employee.findMany({ where: { id: { in: people.filter((p) => !seated.has(p.id)).map((p) => p.id) } }, select: { empId: true, officialEmail: true } });
    const byEmail = new Map(withEmail.filter((e) => e.officialEmail).map((e) => [e.officialEmail!.toLowerCase(), e.empId]));
    return new Map(open.flatMap((u) => (byEmail.has(u.email.toLowerCase()) ? [[u.externalUserId, byEmail.get(u.email.toLowerCase())!] as [string, string]] : [])));
  }

  /** GET /integrations/unmatched: what is waiting for a link. Nothing about the prospect is shown. */
  async unmatched(): Promise<UnmatchedItemView[]> {
    const items = await this.prisma.integrationItem.findMany({
      where: { employeeId: null, duplicateOfId: null, kind: { not: 'new_contact' }, tool: { notIn: await this.removedTools() } },
      orderBy: [{ occurredAt: 'desc' }, { id: 'asc' }],
      take: UNMATCHED_SHOWN,
    });
    const users = await this.prisma.integrationToolUser.findMany({ where: { externalUserId: { in: [...new Set(items.map((i) => i.externalUserId ?? ''))] } } });
    const byKey = new Map(users.map((u) => [`${u.tool}:${u.externalUserId}`, u]));
    return items.map((i) => {
      const u = byKey.get(`${i.tool}:${i.externalUserId}`);
      return {
        id: i.id,
        tool: i.tool as IntegrationTool,
        externalUserId: i.externalUserId ?? '',
        userName: u?.name ?? i.externalUserId ?? 'Unknown user',
        userEmail: u?.email ?? '',
        kind: i.kind as IntegrationItemKind,
        at: i.occurredAt.toISOString(),
      };
    });
  }

  // -------------------------------------------------------------------------------------------------- Apollo accounts

  /**
   * POST /integrations/apollo-accounts (step-up): an empty Apollo account for another sales team. It has no key and is
   * off until the CTO or the Director saves a key, tests it, links its users and turns it on.
   */
  async createAccount(actor: Actor, dto: CreateApolloAccountRequest, sessionId: string | null, client: RequestInfo): Promise<IntegrationConnectionView> {
    const tool = `${APOLLO_TOOL_PREFIX}${dto.label}` as IntegrationTool;
    if (!isApolloTool(tool)) badRequest('bad_name', 'That is not a valid Apollo account name');
    await this.stepUp.require(actor, sessionId, 'integrations.account.create', { type: 'integration', id: tool }, client);
    const now = this.clock.now();
    await this.prisma.$transaction(async (tx) => {
      // Two people adding accounts at the same moment are put in line, so the limit and the names hold.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('integration_apollo_accounts', 0))`;
      const existing = await tx.integrationConnection.findUnique({ where: { tool }, select: { removedAt: true } });
      if (existing) {
        conflict('name_taken', existing.removedAt ? 'That name belonged to a removed Apollo account and is not used again. Choose another' : 'An Apollo account with that name already exists');
      }
      const live = await tx.integrationConnection.findMany({ where: { ...APOLLO_TOOLS_WHERE, removedAt: null }, select: { displayName: true } });
      if (live.length >= APOLLO_ACCOUNTS_MAX) conflict('too_many_accounts', `At most ${APOLLO_ACCOUNTS_MAX} Apollo accounts can be connected`);
      if (live.some((c) => c.displayName?.toLowerCase() === dto.displayName.toLowerCase())) conflict('team_name_taken', 'Another Apollo account already has that team name');
      // Starts with no key, off, not paused: the column defaults.
      await tx.integrationConnection.create({ data: { tool, displayName: dto.displayName } });
      await this.audit.record({ actorId: actor.id, action: 'integrations.account.created', targetType: 'integration', targetId: tool, details: { displayName: dto.displayName }, ...client }, tx);
      await this.alerts.securityNotice(tx, actor.id, `Apollo account "${dto.displayName}" (${tool}) was added by ${actor.fullName} (${actor.empId})`, `account:${tool}:${now.getTime()}`);
    });
    return this.view(tool);
  }

  // ------------------------------------------------------------------------------------------------------------ keys

  /** POST /integrations/:tool/key (step-up). Each Apollo account's key is encrypted on its own. */
  async saveKey(actor: Actor, tool: IntegrationTool, apiKey: string, sessionId: string | null, client: RequestInfo): Promise<IntegrationConnectionView> {
    if (tool === 'mailboxes') badRequest('no_key_for_mailboxes', 'The outreach mailboxes each have their own login. Add a mailbox instead');
    await this.row(tool);
    await this.stepUp.require(actor, sessionId, 'integrations.key.save', { type: 'integration', id: tool }, client);
    const now = this.clock.now();
    const secretEnc = this.crypto.encrypt(apiKey);
    await this.prisma.$transaction(async (tx) => {
      const before = await this.liveRow(tx, tool);
      await tx.integrationConnection.update({
        where: { tool },
        data: {
          secretEnc,
          keyLast4: apiKey.slice(-4),
          keySetAt: now,
          keySetById: actor.id,
          testedAt: null,
          failingSince: null,
          lastError: null,
          attempt: 0,
          nextSyncAt: before.enabled ? now : null,
          ...(tool === 'millionverifier' ? { creditsLeft: null } : {}),
        },
      });
      await this.audit.record({ actorId: actor.id, action: 'integrations.key.saved', targetType: 'integration', targetId: tool, details: { replaced: before.secretEnc !== null }, ...client }, tx);
      await this.alerts.resolve(tool, 'key_rotation', undefined, tx);
      await this.alerts.securityNotice(tx, actor.id, `The ${toolLabel(tool, before.displayName)} key was ${before.secretEnc ? 'changed' : 'added'} by ${actor.fullName} (${actor.empId})`, `key:${tool}:${now.getTime()}`);
    });
    return this.view(tool);
  }

  /**
   * DELETE /integrations/:tool (step-up). The first Apollo account and MillionVerifier: turned off and the key removed.
   * An added Apollo account is removed as a whole: also its open user links are closed (their history stays), and it
   * is no longer shown or synced. Nothing it brought in is deleted.
   */
  async remove(actor: Actor, tool: IntegrationTool, sessionId: string | null, client: RequestInfo): Promise<IntegrationConnectionView> {
    if (tool === 'mailboxes') badRequest('no_key_for_mailboxes', 'Remove the mailboxes one by one, or turn the mailbox sync off');
    await this.row(tool);
    await this.stepUp.require(actor, sessionId, 'integrations.remove', { type: 'integration', id: tool }, client);
    const now = this.clock.now();
    const account = isAddedAccount(tool);
    const after = await this.prisma.$transaction(async (tx) => {
      // The link lock first, then the row (the same order as setLink), so a removal and a new link never deadlock.
      if (account) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${linkLockKey(tool)}, 0))`;
      const before = await this.liveRow(tx, tool);
      const label = toolLabel(tool, before.displayName);
      if (!account && !before.secretEnc) conflict('not_connected', `${label} has no key to remove`);
      const cleared = { secretEnc: null, keyLast4: null, keySetAt: null, keySetById: null, testedAt: null, enabled: false, paused: false, failingSince: null, lastError: null, attempt: 0, nextSyncAt: null, creditsLeft: null, callsUsed: null, callsLimit: null };
      let linksClosed = 0;
      // HubSpot deals are only a copy shown while HubSpot is connected: nobody keeps seeing them after it is removed.
      const dealsRemoved = tool === 'hubspot' ? (await tx.integrationHubspotDeal.deleteMany({})).count : 0;
      if (account) {
        const open = await tx.integrationUserLink.findMany({ where: { tool, closedAt: null }, select: { id: true, linkedAt: true } });
        for (const l of open) await tx.integrationUserLink.update({ where: { id: l.id }, data: { closedAt: closingTime(l.linkedAt, now), closedById: actor.id, closeReason: 'unlinked' } });
        linksClosed = open.length;
      }
      const row = await tx.integrationConnection.update({ where: { tool }, data: { ...cleared, ...(account ? { removedAt: now, removedById: actor.id } : {}) } });
      await this.audit.record(
        { actorId: actor.id, action: account ? 'integrations.account.removed' : 'integrations.removed', targetType: 'integration', targetId: tool, details: { wasOn: before.enabled, hadKey: before.secretEnc !== null, ...(account ? { linksClosed } : {}), ...(tool === 'hubspot' ? { dealsRemoved } : {}) }, ...client },
        tx,
      );
      await this.alerts.resolve(tool, undefined, undefined, tx);
      await this.alerts.securityNotice(tx, actor.id, account ? `Apollo account ${label} was removed by ${actor.fullName} (${actor.empId})` : `The ${label} connection was removed by ${actor.fullName} (${actor.empId})`, `removed:${tool}:${now.getTime()}`);
      return row;
    });
    return this.view(tool, after);
  }

  /** POST /integrations/:tool/test (Apollo accounts, MillionVerifier and HubSpot; each mailbox has its own test). */
  async test(actor: Actor, tool: IntegrationTool, client: RequestInfo): Promise<IntegrationTestResultView> {
    if (tool === 'mailboxes') badRequest('test_each_mailbox', 'Test each mailbox on its own');
    const c = await this.row(tool);
    if (!c.secretEnc) conflict('not_connected', 'Save a key first');
    let result: IntegrationTestResultView;
    try {
      const key = this.crypto.decrypt(c.secretEnc);
      if (isApolloTool(tool)) {
        const session = this.apollo.session(key);
        await this.apollo.health(session);
        const users = await this.apollo.users(session);
        // So they can be linked before the connection is turned on (plan: test, link users, then turn on).
        await this.saveToolUsers(tool, users.map(apolloUser).filter((u) => u !== null && !u.deleted) as ToolAccount[]);
        result = { ok: true, canRead: [`${users.length} Apollo user${users.length === 1 ? '' : 's'}`, 'Emails sent, bounced, unsubscribed and replied to', 'Dialer calls (when the key allows it)', 'New contacts (when the key allows it)'], error: null };
      } else if (tool === 'hubspot') {
        result = await this.testHubspot(key);
      } else {
        const left = await this.millionVerifier.credits(key);
        await this.prisma.integrationConnection.update({ where: { tool }, data: { creditsLeft: left } });
        result = { ok: true, canRead: [`${left} credits on the account`, 'Single email checks (1 credit each)'], error: null };
      }
    } catch (error) {
      if (!(error instanceof ToolError)) throw error;
      result = { ok: false, canRead: [], error: safeMessage(error) };
    }
    await this.prisma.integrationConnection.update({ where: { tool }, data: { testedAt: result.ok ? this.clock.now() : null } });
    await this.audit.record({ actorId: actor.id, action: 'integrations.tested', targetType: 'integration', targetId: tool, details: { ok: result.ok }, ...client });
    return result;
  }

  /** PATCH /integrations/:tool: how often, on, paused or off (off needs step-up), and an Apollo account's team name. */
  async update(actor: Actor, tool: IntegrationTool, dto: UpdateIntegrationRequest, sessionId: string | null, client: RequestInfo): Promise<IntegrationConnectionView> {
    await this.row(tool);
    if (dto.displayName !== undefined && !isApolloTool(tool)) badRequest('no_team_name', 'Only an Apollo account has a team name');
    if (dto.status === 'off') await this.stepUp.require(actor, sessionId, 'integrations.turn_off', { type: 'integration', id: tool }, client);
    const now = this.clock.now();
    await this.prisma.$transaction(async (tx) => {
      const c = await this.liveRow(tx, tool);
      const data: Prisma.IntegrationConnectionUncheckedUpdateInput = {};
      if (dto.syncEveryMin) data.syncEveryMin = dto.syncEveryMin;
      if (dto.displayName !== undefined && dto.displayName !== c.displayName) {
        const taken = await tx.integrationConnection.findFirst({ where: { ...APOLLO_TOOLS_WHERE, removedAt: null, tool: { not: tool }, displayName: { equals: dto.displayName, mode: 'insensitive' } }, select: { tool: true } });
        if (taken) conflict('team_name_taken', 'Another Apollo account already has that team name');
        data.displayName = dto.displayName;
      }
      if (dto.status === 'on') {
        if (!(await this.configured(c, tx))) conflict('not_connected', tool === 'mailboxes' ? 'Add a mailbox first' : 'Save a key first');
        if (!c.testedAt) conflict('test_first', 'Test the connection first');
        Object.assign(data, {
          enabled: true,
          paused: false,
          connectedAt: c.connectedAt ?? now,
          connectedById: c.connectedById ?? actor.id,
          // Nothing from before the day it was first turned on is ever read.
          syncFrom: c.syncFrom ?? dbDate(companyDay(now)), // the company day: at 00:30, that evening's work is read too
          nextSyncAt: now,
          attempt: 0,
          failingSince: null,
          lastError: null,
        });
      }
      if (dto.status === 'paused') {
        if (!c.enabled) conflict('not_on', 'It is not turned on');
        data.paused = true;
      }
      if (dto.status === 'off') {
        if (!c.enabled) conflict('not_on', 'It is not turned on');
        Object.assign(data, { enabled: false, paused: false, nextSyncAt: null, attempt: 0, failingSince: null, lastError: null });
      }
      await tx.integrationConnection.update({ where: { tool }, data });
      await this.audit.record(
        {
          actorId: actor.id,
          action: 'integrations.changed',
          targetType: 'integration',
          targetId: tool,
          details: { before: { enabled: c.enabled, paused: c.paused, syncEveryMin: c.syncEveryMin, ...(dto.displayName !== undefined ? { displayName: c.displayName } : {}) }, after: { ...dto } },
          ...client,
        },
        tx,
      );
      if (dto.status === 'off' || dto.status === 'paused') await this.alerts.resolve(tool, 'failing', undefined, tx);
      if (dto.status === 'off') await this.alerts.securityNotice(tx, actor.id, `The ${toolLabel(tool, c.displayName)} connection was turned off by ${actor.fullName} (${actor.empId})`, `off:${tool}:${now.getTime()}`);
    });
    return this.view(tool);
  }

  /**
   * HubSpot's "Test connection": the key must read owners (a sync cannot do without them). Calls, meetings, contacts and
   * deals are each checked with a one-record search; one the key cannot read is listed with the missing scope, and the
   * sync still runs without it. Emails are not read from HubSpot (plan, Appendix A).
   */
  private async testHubspot(key: string): Promise<IntegrationTestResultView> {
    const session = this.hubspot.session(key);
    await this.hubspot.health(session);
    const owners = (await this.hubspot.owners(session)).map(hubspotOwner).filter((o) => o !== null && !o.archived) as ToolAccount[];
    // So they can be linked before the connection is turned on (plan: test, link users, then turn on).
    await this.saveToolUsers('hubspot', owners);
    const canRead = [`${owners.length} HubSpot owner${owners.length === 1 ? '' : 's'}`];
    const cannotRead: string[] = [];
    for (const { object, label } of HUBSPOT_LISTS) {
      const missing = await this.hubspot.missingScope(session, object);
      if (missing === null) canRead.push(label);
      else cannotRead.push(missing ? `${label}: the key needs the scope ${missing}` : `${label}: this key is not allowed to read them`);
    }
    cannotRead.push('Emails: not read from HubSpot. They are counted from Apollo and the outreach mailboxes');
    return { ok: true, canRead, cannotRead, error: null };
  }

  // ----------------------------------------------------------------------------------------------------------- links

  /** One Apollo account's users, or HubSpot's owners, for linking. A new one nobody is linked to is reported to the CTO. */
  async saveToolUsers(tool: IntegrationTool, users: ToolAccount[]): Promise<void> {
    if (!isApolloTool(tool) && tool !== 'hubspot') throw new Error(`saveToolUsers is for Apollo accounts and HubSpot, not ${tool}`);
    const now = this.clock.now();
    const label = await this.alerts.label(tool);
    const known = new Set((await this.prisma.integrationToolUser.findMany({ where: { tool }, select: { externalUserId: true } })).map((u) => u.externalUserId));
    for (const u of users) {
      await this.prisma.integrationToolUser.upsert({
        where: { tool_externalUserId: { tool, externalUserId: u.externalUserId } },
        create: { tool, externalUserId: u.externalUserId, name: u.name, email: u.email, firstSeenAt: now, lastSeenAt: now },
        update: { name: u.name, email: u.email, lastSeenAt: now, goneAt: null },
      });
      if (!known.has(u.externalUserId)) {
        await this.alerts.raise({
          tool,
          kind: 'unlinked_user',
          subject: u.externalUserId,
          severity: 'warning',
          title: `New ${label} user not linked: ${u.name}`,
          detail: 'Their work waits and is counted for nobody until they are linked to an Emp-ID.',
          audience: 'cto',
        });
      }
    }
    const listed = users.map((u) => u.externalUserId);
    const gone = await this.prisma.integrationToolUser.findMany({ where: { tool, goneAt: null, externalUserId: { notIn: listed } }, select: { externalUserId: true } });
    for (const g of gone) {
      await this.prisma.integrationToolUser.update({ where: { tool_externalUserId: { tool, externalUserId: g.externalUserId } }, data: { goneAt: now } });
      await this.alerts.resolve(tool, 'unlinked_user', g.externalUserId);
    }
  }

  /** PUT /integrations/:tool/users/:externalUserId. null closes the link. */
  async link(actor: Actor, tool: IntegrationTool, externalUserId: string, dto: LinkToolUserRequest, client: RequestInfo): Promise<ToolUserView> {
    if (tool === 'millionverifier') badRequest('no_users', 'MillionVerifier has no users to link: checks are made through Aceva');
    await this.row(tool);
    const user = await this.prisma.integrationToolUser.findUnique({ where: { tool_externalUserId: { tool, externalUserId } } });
    if (!user) notFound('Tool user not found');
    await this.prisma.$transaction((tx) => this.setLink(tx, actor, tool, externalUserId, dto.empId, client));
    if (dto.empId) {
      await this.ingest.assignWaiting(tool, externalUserId);
      await this.alerts.resolve(tool, 'unlinked_user', externalUserId);
    }
    return (await this.users(tool)).find((u) => u.externalUserId === externalUserId)!;
  }

  /** Inside the caller's transaction: closes the open link (if any) and opens the new one. */
  async setLink(tx: Tx, actor: Actor, tool: IntegrationTool, externalUserId: string, empId: string | null, client: RequestInfo): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${linkLockKey(tool)}, 0))`;
    // A removed Apollo account takes no new links (its removal holds the same lock).
    if (isApolloTool(tool)) await this.liveRow(tx, tool);
    const open = await tx.integrationUserLink.findFirst({ where: { tool, externalUserId, closedAt: null }, include: { employee: { select: { empId: true } } } });
    if ((open?.employee.empId ?? null) === empId) return;
    let employeeId: string | null = null;
    if (empId) {
      const e = await tx.employee.findUnique({ where: { empId }, select: { id: true, status: true } });
      if (!e || e.status !== 'active') badRequest('unknown_employee', `${empId} is not an active employee`);
      // "Sales tool accounts only count work for people in Sales."
      if (!(await this.metrics.isSalesperson(e.id, tx))) badRequest('not_sales', 'Tool users are linked to people in Sales only');
      if (isApolloTool(tool)) {
        // One Apollo seat per person, across every Apollo account.
        const seat = await tx.integrationUserLink.findFirst({ where: { ...APOLLO_TOOLS_WHERE, employeeId: e.id, closedAt: null }, select: { tool: true } });
        if (seat) {
          const where = seat.tool === tool ? 'another user of this Apollo account' : `a user of ${await this.alerts.label(seat.tool as IntegrationTool, tx)}`;
          conflict('already_linked', `${empId} is already linked to ${where}. Close that link first`);
        }
      }
      if (tool === 'hubspot') {
        // One HubSpot seat per person (an Apollo seat as well is fine: different tools).
        const seat = await tx.integrationUserLink.findFirst({ where: { tool, employeeId: e.id, closedAt: null, externalUserId: { not: externalUserId } }, select: { id: true } });
        if (seat) conflict('already_linked', `${empId} is already linked to another HubSpot owner. Close that link first`);
      }
      employeeId = e.id;
    }
    const now = this.clock.now();
    if (open) await tx.integrationUserLink.update({ where: { id: open.id }, data: { closedAt: closingTime(open.linkedAt, now), closedById: actor.id, closeReason: employeeId ? 'relinked' : 'unlinked' } });
    // The owner's HubSpot deals stop showing for the person who held the link at once; the next sync stores them for the new one.
    if (open && tool === 'hubspot') await tx.integrationHubspotDeal.deleteMany({ where: { ownerExternalId: externalUserId } });
    if (employeeId) await tx.integrationUserLink.create({ data: { tool, externalUserId, employeeId, linkedAt: now, linkedById: actor.id } });
    await this.audit.record(
      { actorId: actor.id, action: employeeId ? 'integrations.user.linked' : 'integrations.user.unlinked', targetType: 'integration', targetId: tool, details: { externalUserId, before: { empId: open?.employee.empId ?? null }, after: { empId } }, ...client },
      tx,
    );
  }

  /** "When a salesperson leaves ... the link to their Emp-ID is closed; their history stays." */
  async onOffboarded(event: OutboxEvent, tx: Tx): Promise<void> {
    if (event.type !== 'employee.offboarded') return;
    const leaver = await tx.employee.findUnique({ where: { empId: event.payload.empId }, select: { id: true, fullName: true, empId: true, status: true } });
    if (!leaver || leaver.status !== 'left') return;
    const links = await tx.integrationUserLink.findMany({ where: { employeeId: leaver.id, closedAt: null }, include: { toolUser: true } });
    const now = this.clock.now();
    for (const l of links) {
      const tool = l.tool as IntegrationTool;
      await tx.integrationUserLink.update({ where: { id: l.id }, data: { closedAt: closingTime(l.linkedAt, now), closeReason: 'employee_left' } });
      if (tool === 'hubspot') await tx.integrationHubspotDeal.deleteMany({ where: { ownerExternalId: l.externalUserId } });
      await this.audit.record({ actorId: null, action: 'integrations.user.unlinked', targetType: 'integration', targetId: l.tool, details: { externalUserId: l.externalUserId, empId: leaver.empId, reason: 'employee_left' } }, tx);
      await this.alerts.raise(
        {
          tool,
          kind: 'unlinked_user',
          subject: l.externalUserId,
          severity: 'warning',
          title: `${l.toolUser.name} (${await this.alerts.label(tool, tx)}) has nobody linked now`,
          detail: `${leaver.fullName} (${leaver.empId}) left. Give the seat to someone else and link it to their Emp-ID. The history stays with ${leaver.empId}.`,
          audience: 'cto',
        },
        tx,
      );
    }
  }

  // --------------------------------------------------------------------------------------------------------- helpers

  /** The connection, or "not found" when there is none by that name or it was removed. */
  async row(tool: IntegrationTool): Promise<IntegrationConnection> {
    const c = await this.prisma.integrationConnection.findUnique({ where: { tool } });
    if (!c || c.removedAt) notFound('Integration not found');
    return c;
  }

  /** The same inside a transaction, with the row locked (a removal and a change never cross). */
  private async liveRow(tx: Tx, tool: IntegrationTool): Promise<IntegrationConnection> {
    await tx.$queryRaw`SELECT 1 FROM integration_connections WHERE tool = ${tool} FOR UPDATE`;
    const c = await tx.integrationConnection.findUnique({ where: { tool } });
    if (!c || c.removedAt) notFound('Integration not found');
    return c;
  }

  /** A key is saved (mailboxes: at least one mailbox is saved). */
  async configured(c: Pick<IntegrationConnection, 'tool' | 'secretEnc'>, db: Tx | PrismaService = this.prisma): Promise<boolean> {
    if (c.tool !== 'mailboxes') return c.secretEnc !== null;
    return (await db.integrationMailbox.count({ where: { removedAt: null } })) > 0;
  }
}
