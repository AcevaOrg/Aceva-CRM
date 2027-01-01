import { createHash } from 'node:crypto';
import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { createSalesLeadSchema, INTEGRATION_RAW_DAYS, toolSalesLeadSchema, isApolloTool, type IntegrationRunTrigger, type IntegrationRunView, type IntegrationTool } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { AuditService } from '../access/audit.service';
import type { RequestInfo } from '../access/decorators';
import { PermissionService } from '../access/permission.service';
import { CryptoService } from '../auth/crypto.service';
import { Clock } from '../common/clock';
import { addDays, companyDay, companyDayRange } from '../common/pakistan-time';
import { ENV } from '../config/config.module';
import { backgroundWorkersOn, type Env } from '../config/env';
import type { IntegrationConnection, IntegrationMailbox, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { LeadsService } from '../sales/leads.service';
import { SALES_OWN } from '../sales/sales-access.service';
import { conflict } from '../sales/sales-errors';
import { ConnectionsService, runView } from './connections.service';
import { ApolloClient, type ApolloSession } from './connectors/apollo.client';
import { HubspotClient, HubspotNotAllowed, type HubspotSession } from './connectors/hubspot.client';
import { ImapReader, readMailbox, type MailboxSyncState } from './connectors/imap-reader';
import { MailConnector } from './connectors/mail-connector';
import { MillionVerifierClient } from './connectors/millionverifier.client';
import { safeMessage, ToolError } from './connectors/tool-error';
import { type IncomingItem, type IngestCounts, IngestService } from './ingest.service';
import { IntegrationAlertsService } from './integration-alerts.service';
import { type ApolloContact, apolloCall, apolloContact, apolloMessage, apolloUser, type ToolItem } from './rules/apollo-rules';
import { type HubspotActivity, hubspotCall, hubspotContact, hubspotContactEmail, hubspotDeal, hubspotMeeting, hubspotOwner, hubspotPipelineLabels, importFileOwner } from './rules/hubspot-rules';
import { holderAt } from './rules/item-rules';
import { type MailHeader, readMailHeader } from './rules/mail-rules';
import { HUBSPOT_KEPT, redactRaw } from './rules/redact';
import { afterRun } from './rules/sync-rules';
import { toolLabel } from './rules/tool-names';

/** A claimed sync is given up on after this long (the server stopped in the middle of it). */
export const SYNC_LOCK_MS = 10 * 60_000;
/** Replies and bounces arrive after the send: every sync looks again at the emails of the last two weeks. */
export const LOOKBACK_DAYS = 14;
const HOUSEKEEPING_EVERY_MS = 3_600_000;
const RAW_PER_RUN = 40;
/**
 * HubSpot may attach a call's contact a little after the call is logged (Apollo's copy of a call, for one). A call newer
 * than this with no contact email yet waits for a later sync (the window is read again each run), so it can still be
 * matched to Apollo's copy and to the lead. Older ones are taken without an email and still count. (A meeting needs no
 * email: it goes on no timeline and is never matched.)
 */
const HUBSPOT_CONTACT_GRACE_MS = 2 * 3_600_000;
const CLIENT: RequestInfo = { ip: null, userAgent: 'sales-tool-sync' };

interface SyncOutcome {
  counts: IngestCounts;
  /** Something worth showing on a run that still worked. */
  note: string | null;
  /** Why the run counts as failed although some of it worked (one mailbox of several, for example). */
  failure: string | null;
}

const none = (): IngestCounts => ({ items: 0, duplicates: 0, unmatched: 0 });
const add = (a: IngestCounts, b: IngestCounts): IngestCounts => ({ items: a.items + b.items, duplicates: a.duplicates + b.duplicates, unmatched: a.unmatched + b.unmatched });

/** An optional HubSpot list: null when the key is not allowed to read it (the sync still runs without it). */
async function optionalRead<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof HubspotNotAllowed) return null;
    throw error;
  }
}

/**
 * The first Pakistan day a sync reads: two weeks back (further when the last good sync was longer ago, so the missing
 * hours are filled in), never before the day the connection was first turned on.
 */
export function windowStart(c: { syncFrom: Date | null; lastSuccessAt: Date | null }, today: string): string {
  const first = c.syncFrom ? c.syncFrom.toISOString().slice(0, 10) : today;
  let from = addDays(today, -LOOKBACK_DAYS);
  if (c.lastSuccessAt) {
    const last = addDays(companyDay(c.lastSuccessAt), -1);
    if (last < from) from = last;
  }
  return from > first ? from : first;
}

/**
 * Module 16: "A scheduled job runs for each connected tool every 15 to 30 minutes." A due connection is claimed in the
 * database, so several servers never run the same sync twice. A failed run is tried again after 1, 5 and 15 minutes; then
 * the CTO is alerted and it carries on at the normal interval. Raw answers are kept 30 days (with every text removed),
 * then deleted, and so is the other side's address on each item. Each Apollo account is its own connection with its own
 * claim, key, schedule and retries: one account failing never stops or marks another.
 */
@Injectable()
export class SyncService {
  private readonly logger = new Logger('ToolSync');
  private ticking = false;
  private housekeptAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly connections: ConnectionsService,
    private readonly apollo: ApolloClient,
    private readonly millionVerifier: MillionVerifierClient,
    private readonly hubspot: HubspotClient,
    private readonly connector: MailConnector,
    private readonly ingest: IngestService,
    private readonly alerts: IntegrationAlertsService,
    private readonly crypto: CryptoService,
    private readonly leads: LeadsService,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Interval(60_000)
  async scheduledTick(): Promise<void> {
    if (!backgroundWorkersOn(this.env)) return; // tests run the syncs themselves
    await this.tick().catch((e) => this.logger.error(`Sales tool tick failed: ${(e as Error).message}`));
  }

  async tick(): Promise<number> {
    if (this.ticking) return 0;
    this.ticking = true;
    try {
      const ran = await this.runDue();
      await this.alerts.evaluate();
      if (this.clock.now().getTime() - this.housekeptAt >= HOUSEKEEPING_EVERY_MS) {
        await this.housekeeping();
        this.housekeptAt = this.clock.now().getTime();
      }
      return ran;
    } finally {
      this.ticking = false;
    }
  }

  /** Runs every connection that is due (each Apollo account on its own). Returns how many ran. */
  async runDue(): Promise<number> {
    let ran = 0;
    for (const tool of await this.connections.tools()) {
      try {
        const claimed = await this.claim(tool, true);
        if (!claimed) continue;
        await this.run(claimed, claimed.attempt > 0 ? 'retry' : 'schedule', null);
        ran++;
      } catch (error) {
        // A failure outside the sync itself (the database, for example) stops only this connection's turn; its claim
        // runs out by itself and it is tried again.
        this.logger.error(`${tool} sync could not run: ${(error as Error).stack ?? (error as Error).message}`);
      }
    }
    return ran;
  }

  /** POST /integrations/:tool/sync-now */
  async syncNow(actor: Actor, tool: IntegrationTool, client: RequestInfo): Promise<IntegrationRunView> {
    const c = await this.connections.row(tool);
    const label = toolLabel(tool, c.displayName);
    if (!c.enabled) conflict('not_on', `${label} is not turned on`);
    if (c.paused) conflict('paused', `${label} is paused. Turn it on again first`);
    const claimed = await this.claim(tool, false);
    if (!claimed) conflict('already_running', 'A sync of this tool is running now. Try again in a moment');
    const view = await this.run(claimed, 'manual', actor.id);
    await this.audit.record({ actorId: actor.id, action: 'integrations.sync_now', targetType: 'integration', targetId: tool, details: { result: view.result, items: view.items }, ...client });
    return view;
  }

  /** Deletes raw answers older than 30 days and clears the other side's address from items that old. */
  async housekeeping(): Promise<{ raw: number; addresses: number }> {
    const cutoff = new Date(this.clock.now().getTime() - INTEGRATION_RAW_DAYS * 86_400_000);
    const raw = await this.prisma.integrationRawResponse.deleteMany({ where: { fetchedAt: { lt: cutoff } } });
    const items = await this.prisma.integrationItem.updateMany({ where: { createdAt: { lt: cutoff }, contactEmail: { not: null } }, data: { contactEmail: null } });
    return { raw: raw.count, addresses: items.count };
  }

  private async claim(tool: IntegrationTool, onlyDue: boolean): Promise<IntegrationConnection | null> {
    const now = this.clock.now();
    const { count } = await this.prisma.integrationConnection.updateMany({
      where: {
        tool,
        enabled: true,
        paused: false,
        removedAt: null,
        AND: [{ OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] }, ...(onlyDue ? [{ OR: [{ nextSyncAt: null }, { nextSyncAt: { lte: now } }] }] : [])],
      },
      data: { lockedUntil: new Date(now.getTime() + SYNC_LOCK_MS) },
    });
    return count ? this.connections.row(tool) : null;
  }

  private async run(c: IntegrationConnection, trigger: IntegrationRunTrigger, requestedById: string | null): Promise<IntegrationRunView> {
    const tool = c.tool as IntegrationTool;
    const started = this.clock.now();
    await this.prisma.integrationSyncRun.updateMany({ where: { tool, result: 'running' }, data: { result: 'failed', finishedAt: started, error: 'The server stopped during this sync' } });
    const run = await this.prisma.integrationSyncRun.create({ data: { tool, trigger, startedAt: started, attempt: c.attempt + 1, requestedById } });
    let outcome: SyncOutcome = { counts: none(), note: null, failure: null };
    try {
      if (isApolloTool(tool)) outcome = await this.syncApollo(c, run.id);
      else if (tool === 'millionverifier') outcome = await this.syncCredits(c, run.id);
      else if (tool === 'hubspot') outcome = await this.syncHubspot(c, run.id);
      else outcome = await this.syncMailboxes(c);
    } catch (error) {
      if (!(error instanceof ToolError)) this.logger.error(`${tool} sync stopped: ${(error as Error).stack ?? (error as Error).message}`);
      outcome = { ...outcome, failure: safeMessage(error) };
    }
    const finished = this.clock.now();
    const next = afterRun(outcome.failure === null, c.attempt, finished, c.syncEveryMin);
    const view = await this.prisma.$transaction(async (tx) => {
      // Only the sync fields: the connection may have been turned off, or given a new key, while this ran.
      await tx.integrationConnection.updateMany({
        where: { tool, enabled: true, keySetAt: c.keySetAt },
        data: {
          attempt: next.attempt,
          nextSyncAt: next.nextSyncAt,
          ...(outcome.failure === null ? { lastSuccessAt: finished, failingSince: null, lastError: null } : { failingSince: c.failingSince ?? started, lastError: outcome.failure }),
        },
      });
      await tx.integrationConnection.update({ where: { tool }, data: { lockedUntil: null } });
      const row = await tx.integrationSyncRun.update({
        where: { id: run.id },
        data: { finishedAt: finished, ...outcome.counts, result: next.result, error: outcome.failure ?? outcome.note },
      });
      return runView(row);
    });
    if (outcome.failure === null) {
      await this.alerts.resolve(tool, 'sync_failed');
    } else if (next.retriesRanOut) {
      await this.alerts.raise({
        tool,
        kind: 'sync_failed',
        severity: 'danger',
        title: `${toolLabel(tool, c.displayName)} could not be synced (after retries at 1, 5 and 15 minutes)`,
        detail: `${outcome.failure}. Last successful sync: ${c.lastSuccessAt ? c.lastSuccessAt.toISOString() : 'never'}. It keeps trying every ${c.syncEveryMin} minutes.`,
        audience: 'cto',
      });
    }
    await this.alerts.evaluate();
    return view;
  }

  // --------------------------------------------------------------------------------------------------------- HubSpot

  /**
   * HubSpot (plan docs/PLAN-HUBSPOT.md): the owners are read every sync (a new one nobody is linked to is reported, one
   * no longer listed or archived is marked gone), and HubSpot's daily call limit is kept.
   */
  private async syncHubspot(c: IntegrationConnection, runId: string): Promise<SyncOutcome> {
    const tool = c.tool as IntegrationTool;
    if (!c.secretEnc) throw new ToolError('bad_key', 'No HubSpot key is saved');
    const raw: Array<{ endpoint: string; body: unknown }> = [];
    const session = this.hubspot.session(this.crypto.decrypt(c.secretEnc), (endpoint, body) => {
      if (raw.length < RAW_PER_RUN) raw.push({ endpoint, body });
    });
    try {
      return await this.readHubspot(c, session);
    } finally {
      await this.saveRaw(tool, runId, raw);
      await this.prisma.integrationConnection.update({ where: { tool }, data: { callsUsed: session.usage.used, callsLimit: session.usage.limit } });
    }
  }

  private async readHubspot(c: IntegrationConnection, s: HubspotSession): Promise<SyncOutcome> {
    const tool: IntegrationTool = 'hubspot';
    const now = this.clock.now();
    const since = companyDayRange(windowStart(c, companyDay(now))).start; // company days: 2:00 AM to 2:00 AM
    const notes: string[] = [];

    // Owners (required): a new one nobody is linked to is reported, one no longer listed or archived is marked gone.
    const owners = (await this.hubspot.owners(s)).map(hubspotOwner).filter((o) => o !== null);
    await this.connections.saveToolUsers(tool, owners.filter((o) => !o.archived));

    // Calls and meetings (optional, like Apollo's calls). Searched by last change, so a call logged or finished late is seen.
    const activities: HubspotActivity[] = [];
    const reads = [
      { object: 'calls' as const, label: 'Calls', parse: hubspotCall, properties: ['hs_timestamp', 'hs_createdate', 'hs_lastmodifieddate', 'hubspot_owner_id', 'hs_call_direction', 'hs_call_status'] },
      { object: 'meetings' as const, label: 'Meetings', parse: hubspotMeeting, properties: ['hs_timestamp', 'hs_meeting_start_time', 'hs_createdate', 'hs_lastmodifieddate', 'hubspot_owner_id', 'hs_meeting_outcome'] },
    ];
    for (const r of reads) {
      const rows = await optionalRead(() => this.hubspot.search(s, { object: r.object, timeProperty: 'hs_lastmodifieddate', since, properties: r.properties }));
      if (rows === null) {
        notes.push(`${r.label} could not be read with this key`);
        continue;
      }
      for (const row of rows) {
        const a = r.parse(row);
        if (a && a.occurredAt >= since) activities.push(a);
      }
    }
    // Only the ones not stored yet need their contacts read (each read spends HubSpot's daily allowance).
    const stored = await this.storedItemIds(tool, activities.map((a) => `${a.kind}:${a.id}`));
    const fresh = activities.filter((a) => !stored.has(`${a.kind}:${a.id}`));
    const emails = await this.hubspotContactEmails(s, fresh);
    if (emails === null) notes.push('The contacts of calls and meetings could not be read with this key');
    const items: IncomingItem[] = [];
    for (const a of fresh) {
      const contactEmail = emails?.get(`${a.kind}:${a.id}`) ?? null;
      if (a.kind === 'call' && !contactEmail && now.getTime() - a.occurredAt.getTime() < HUBSPOT_CONTACT_GRACE_MS) continue;
      items.push({ externalId: `${a.kind}:${a.id}`, kind: a.kind, occurredAt: a.occurredAt, externalUserId: a.ownerId, contactEmail, mailboxAddress: null, ...(a.backdated ? { backdated: true } : {}) });
    }
    const counts = await this.ingest.ingest(tool, items);

    // New contacts of the linked owners become leads (optional), under the same rules as Apollo's. An owner linked later
    // gets their contacts of the window at the next sync.
    const linked = (await this.prisma.integrationUserLink.findMany({ where: { tool, closedAt: null }, select: { externalUserId: true } })).map((l) => l.externalUserId);
    const contacts: Array<Record<string, unknown>> = [];
    for (let i = 0; i < linked.length; i += 100) {
      const ownerFilter = { propertyName: 'hubspot_owner_id', operator: 'IN', values: linked.slice(i, i + 100) };
      const rows = await optionalRead(() =>
        this.hubspot.search(s, { object: 'contacts', timeProperty: 'createdate', since, properties: ['email', 'firstname', 'lastname', 'jobtitle', 'company', 'createdate', 'hubspot_owner_id', 'hs_email_optout', 'added_by', 'hs_object_source_label', 'hs_object_source_detail_1'], filters: [ownerFilter] }),
      );
      if (rows === null) {
        notes.push('New contacts could not be read with this key');
        break;
      }
      contacts.push(...rows);
    }
    await this.importContacts(tool, 'hubspot', contacts.map(hubspotContact).filter((x) => x !== null), since);

    // Deals, shown only (optional).
    const deals = await this.syncHubspotDeals(c, s);
    if (deals === 'not_allowed') notes.push('Deals could not be read with this key');
    if (deals === 'no_labels') notes.push('Deal pipeline and stage names could not be read with this key');

    return { counts, note: notes.length ? notes.join('. ') : null, failure: null };
  }

  /** The key can no longer read deals: the stored copy is dropped, so nobody keeps seeing deals that may have moved on. */
  private async dropHubspotDeals(): Promise<'not_allowed'> {
    await this.prisma.integrationHubspotDeal.deleteMany({});
    return 'not_allowed';
  }

  private async storedItemIds(tool: IntegrationTool, externalIds: string[]): Promise<Set<string>> {
    const out = new Set<string>();
    for (let i = 0; i < externalIds.length; i += 1000) {
      const rows = await this.prisma.integrationItem.findMany({ where: { tool, externalId: { in: externalIds.slice(i, i + 1000) } }, select: { externalId: true } });
      for (const r of rows) out.add(r.externalId);
    }
    return out;
  }

  /**
   * Each call's or meeting's contact's email (`call:<id>` -> email): the lowest contact id, since HubSpot does not promise an
   * order. null: the key cannot read them.
   */
  private async hubspotContactEmails(s: HubspotSession, activities: HubspotActivity[]): Promise<Map<string, string> | null> {
    const out = new Map<string, string>();
    const first = new Map<string, string>();
    for (const object of ['calls', 'meetings'] as const) {
      const kind = object === 'calls' ? 'call' : 'meeting';
      const ids = activities.filter((a) => a.kind === kind).map((a) => a.id);
      if (!ids.length) continue;
      const links = await optionalRead(() => this.hubspot.associations(s, object, 'contacts', ids));
      if (links === null) return null;
      for (const [id, contactIds] of links) {
        const lowest = [...contactIds].sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0))[0];
        if (lowest) first.set(`${kind}:${id}`, lowest);
      }
    }
    if (!first.size) return out;
    const rows = await optionalRead(() => this.hubspot.batchRead(s, 'contacts', [...first.values()], ['email']));
    if (rows === null) return null;
    const emailOf = new Map(rows.map(hubspotContactEmail).filter((x) => x !== null).map((x) => [x.id, x.email]));
    for (const [key, contactId] of first) {
      const address = emailOf.get(contactId);
      if (address) out.set(key, address);
    }
    return out;
  }

  /**
   * HubSpot deals of the linked owners (open ones, and ones closed since the connection was turned on), kept as HubSpot
   * last reported them. Nothing is written into the Pipeline (sales_deals) and nothing counts toward a target (plan Q1, Q2).
   * A stored deal this read no longer returns (deleted in HubSpot, given to an owner nobody is linked to, closed before the
   * start, or its owner's link closed or moved) is removed, so nobody keeps seeing a deal that is not theirs.
   */
  private async syncHubspotDeals(c: IntegrationConnection, s: HubspotSession): Promise<'ok' | 'not_allowed' | 'no_labels'> {
    const links = await this.prisma.integrationUserLink.findMany({ where: { tool: 'hubspot', closedAt: null }, select: { externalUserId: true, employeeId: true } });
    if (!links.length) {
      await this.prisma.integrationHubspotDeal.deleteMany({});
      return 'ok';
    }
    const holder = new Map(links.map((l) => [l.externalUserId, l.employeeId]));
    const now = this.clock.now();
    const fromDay = c.syncFrom ? c.syncFrom.toISOString().slice(0, 10) : companyDay(now);
    const properties = ['dealname', 'pipeline', 'dealstage', 'amount', 'deal_currency_code', 'closedate', 'hs_is_closed', 'hs_is_closed_won', 'hubspot_owner_id', 'hs_lastmodifieddate'];
    const owners = [...holder.keys()];
    const found: Array<Record<string, unknown>> = [];
    for (let i = 0; i < owners.length; i += 100) {
      const ownerFilter = { propertyName: 'hubspot_owner_id', operator: 'IN', values: owners.slice(i, i + 100) };
      const open = await optionalRead(() =>
        this.hubspot.search(s, { object: 'deals', timeProperty: 'hs_lastmodifieddate', since: new Date(0), properties, filters: [{ propertyName: 'hs_is_closed', operator: 'EQ', value: 'false' }, ownerFilter] }),
      );
      if (open === null) return this.dropHubspotDeals();
      const closed = await optionalRead(() =>
        this.hubspot.search(s, { object: 'deals', timeProperty: 'closedate', since: companyDayRange(fromDay).start, properties, filters: [{ propertyName: 'hs_is_closed', operator: 'EQ', value: 'true' }, ownerFilter] }),
      );
      if (closed === null) return this.dropHubspotDeals();
      found.push(...open, ...closed);
    }
    const pipelines = await optionalRead(() => this.hubspot.pipelines(s));
    const labels = hubspotPipelineLabels(pipelines ?? []);
    const deals = found.map(hubspotDeal).filter((x) => x !== null);
    const before = new Map<string, { employeeId: string | null; pipelineLabel: string | null; stageLabel: string | null; hubspotUpdatedAt: Date | null }>();
    const dealIds = deals.map((d) => d.id);
    for (let i = 0; i < dealIds.length; i += 1000) {
      const rows = await this.prisma.integrationHubspotDeal.findMany({
        where: { hubspotDealId: { in: dealIds.slice(i, i + 1000) } },
        select: { hubspotDealId: true, employeeId: true, pipelineLabel: true, stageLabel: true, hubspotUpdatedAt: true },
      });
      for (const r of rows) before.set(r.hubspotDealId, r);
    }
    const kept = new Set<string>();
    for (const deal of deals) {
      const employeeId = deal.ownerId ? (holder.get(deal.ownerId) ?? null) : null;
      if (!employeeId) continue;
      kept.add(deal.id);
      const data = {
        ownerExternalId: deal.ownerId,
        employeeId,
        name: deal.name,
        pipelineId: deal.pipelineId,
        pipelineLabel: deal.pipelineId ? (labels.pipelines.get(deal.pipelineId) ?? null) : null,
        stageId: deal.stageId,
        stageLabel: deal.stageId ? (labels.stages.get(deal.stageId) ?? null) : null,
        amount: deal.amount,
        currencyCode: deal.currencyCode,
        closeDate: deal.closeDate,
        isClosed: deal.closed,
        isWon: deal.won,
        hubspotUpdatedAt: deal.updatedAt,
        updatedAt: now,
      };
      // Unchanged in HubSpot and here: nothing to write.
      const was = before.get(deal.id);
      if (was && was.employeeId === employeeId && was.pipelineLabel === data.pipelineLabel && was.stageLabel === data.stageLabel && deal.updatedAt !== null && was.hubspotUpdatedAt?.getTime() === deal.updatedAt.getTime()) continue;
      await this.prisma.integrationHubspotDeal.upsert({ where: { hubspotDealId: deal.id }, create: { hubspotDealId: deal.id, firstSeenAt: now, ...data }, update: data });
    }
    const stale = (await this.prisma.integrationHubspotDeal.findMany({ select: { id: true, hubspotDealId: true } })).filter((r) => !kept.has(r.hubspotDealId)).map((r) => r.id);
    for (let i = 0; i < stale.length; i += 1000) await this.prisma.integrationHubspotDeal.deleteMany({ where: { id: { in: stale.slice(i, i + 1000) } } });
    return pipelines === null ? 'no_labels' : 'ok';
  }

  // ---------------------------------------------------------------------------------------------------------- Apollo

  private async syncApollo(c: IntegrationConnection, runId: string): Promise<SyncOutcome> {
    const tool = c.tool as IntegrationTool;
    if (!c.secretEnc) throw new ToolError('bad_key', 'No Apollo key is saved');
    const raw: Array<{ endpoint: string; body: unknown }> = [];
    const session = this.apollo.session(this.crypto.decrypt(c.secretEnc), (endpoint, body) => {
      if (raw.length < RAW_PER_RUN) raw.push({ endpoint, body });
    });
    try {
      return await this.readApollo(c, session);
    } finally {
      await this.saveRaw(tool, runId, raw);
      // This account's own call limit (each Apollo account has its own).
      await this.prisma.integrationConnection.update({ where: { tool }, data: { callsUsed: session.usage.used, callsLimit: session.usage.limit } });
    }
  }

  private async readApollo(c: IntegrationConnection, session: ApolloSession): Promise<SyncOutcome> {
    const tool = c.tool as IntegrationTool;
    const now = this.clock.now();
    const today = companyDay(now);
    const day = windowStart(c, today);
    const since = companyDayRange(day).start; // company days: 2:00 AM to 2:00 AM
    const notes: string[] = [];

    const users = (await this.apollo.users(session)).map(apolloUser).filter((u) => u !== null);
    await this.connections.saveToolUsers(tool, users.filter((u) => !u.deleted));

    // Apollo filters by whole dates in its own time zone: ask a day wider on both sides, then filter by the exact time.
    const from = addDays(day, -1);
    const to = addDays(today, 1);
    const messages = new Map<string, { message: Record<string, unknown>; bounced: boolean; unsubscribed: boolean }>();
    for (const filter of ['delivered', 'bounced', 'unsubscribed'] as const) {
      for (const message of await this.apollo.messages(session, filter, from, to)) {
        const id = String(message.id ?? '');
        if (!id) continue;
        const known = messages.get(id) ?? { message, bounced: false, unsubscribed: false };
        if (filter === 'bounced') known.bounced = true;
        if (filter === 'unsubscribed') known.unsubscribed = true;
        messages.set(id, known);
      }
    }
    const items: ToolItem[] = [];
    const unsubscribed: string[] = [];
    for (const m of messages.values()) {
      const facts = apolloMessage(m.message, m, now);
      const sent = facts.items.find((i) => i.kind === 'email_sent');
      if (!sent || sent.occurredAt < since) continue;
      items.push(...facts.items);
      if (facts.unsubscribedEmail) unsubscribed.push(facts.unsubscribedEmail);
    }

    const calls = await this.apollo.calls(session, since);
    if (calls === null) notes.push('Calls could not be read with this key');
    for (const raw of calls ?? []) {
      const call = apolloCall(raw);
      if (call && call.occurredAt >= since) items.push(call);
    }

    const counts = await this.ingest.ingest(tool, items);
    await this.ingest.unsubscribed(unsubscribed, 'apollo');

    const contacts = await this.apollo.contacts(session, since);
    if (contacts === null) notes.push('New contacts could not be read with this key');
    await this.importContacts(tool, 'apollo', (contacts ?? []).map(apolloContact).filter((x) => x !== null), since);

    return { counts, note: notes.length ? notes.join('. ') : null, failure: null };
  }

  /**
   * "They find new leads in Apollo and bring them into Module 15, through the Apollo sync ... The system removes
   * duplicates." A new contact of a linked salesperson becomes their lead, under Module 15's own rules (one owner, no
   * duplicate, never a do-not-contact email). Contacts of an unlinked user are looked at again while they are in the
   * sync window; nothing about them is stored. The same person saved in two Apollo accounts becomes one lead: the first
   * import wins and the other is skipped as a duplicate (ownership never moves).
   */
  private async importContacts(tool: IntegrationTool, source: 'apollo' | 'hubspot', contacts: Array<ApolloContact & { optedOut?: boolean; addedBy?: string | null; importFile?: string | null }>, since: Date): Promise<void> {
    for (const contact of contacts.filter((x) => x.createdAt >= since).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
      const externalId = `contact:${contact.id}`.slice(0, 300);
      if (await this.prisma.integrationItem.findUnique({ where: { tool_externalId: { tool, externalId } }, select: { id: true } })) continue;
      // HubSpot, when several share one login: "added_by" names the person, else the import's file name; else the owner's link.
      const holder = (await this.namedEmployee(contact.addedBy)) ?? (await this.namedEmployee(importFileOwner(contact.importFile))) ?? holderAt(await this.ingest.links(this.prisma, tool, contact.ownerId), contact.createdAt);
      if (!holder) continue;
      const e = await this.prisma.employee.findUnique({ where: { id: holder }, include: { level: true, role: true } });
      if (!e || e.status !== 'active' || !(await this.permissions.can(e.id, SALES_OWN))) continue;
      // HubSpot: someone who opted out of email there is never turned into a lead (plan Q8); it is still marked as seen.
      const fields = {
        fullName: contact.name,
        email: contact.email,
        jobTitle: contact.title ?? undefined,
        company: contact.company ? { name: contact.company } : undefined,
      };
      const dto = contact.optedOut ? null : source === 'apollo' ? createSalesLeadSchema.safeParse({ source: 'apollo', ...fields }) : toolSalesLeadSchema.safeParse({ source: 'hubspot', ...fields });
      if (dto?.success) {
        try {
          const made = await this.leads.create({ id: e.id, empId: e.empId, fullName: e.fullName, levelNumber: e.level.number, roleKey: e.role.key }, dto.data, CLIENT);
          // Module 15 names the owner on its own entry. Who really did it is this sync, going by the tool's owner field.
          const details = source === 'apollo' ? { source: 'apollo', apolloAccount: tool, onBehalfOf: e.empId, apolloContactId: contact.id } : { source: 'hubspot', onBehalfOf: e.empId, hubspotContactId: contact.id };
          await this.audit.record({ actorId: null, action: 'integrations.lead.imported', targetType: 'sales_lead', targetId: made.id, details, ...CLIENT });
        } catch (error) {
          // Already a lead, or on the do-not-contact list: that is the rule working. Anything else is tried again.
          const status = error instanceof HttpException ? error.getStatus() : null;
          if (status === 503) throw new ToolError('unavailable', 'New contacts could not be checked against the do-not-contact list (check its key)');
          if (status !== 409 && status !== 400) throw error;
        }
      }
      await this.prisma.integrationItem.createMany({
        data: [{ tool, externalId, kind: 'new_contact', occurredAt: contact.createdAt, externalUserId: contact.ownerId, employeeId: e.id, createdAt: this.clock.now() }],
        skipDuplicates: true,
      });
    }
  }

  /**
   * The active salesperson an "added_by" value names, or null: never a guess between two. An Emp-ID anywhere in the value
   * decides ("Shahzaman ACV-0011"); without one the whole value must be an Emp-ID or a full name.
   */
  private async namedEmployee(value: string | null | undefined): Promise<string | null> {
    if (!value) return null;
    const named = /\bACV-\d{4}\b/i.exec(value)?.[0] ?? value;
    const found = await this.prisma.employee.findMany({
      where: { status: 'active', OR: [{ empId: { equals: named, mode: 'insensitive' } }, { fullName: { equals: named, mode: 'insensitive' } }] },
      select: { id: true },
      take: 2,
    });
    return found.length === 1 && (await this.permissions.can(found[0].id, SALES_OWN)) ? found[0].id : null;
  }

  // ------------------------------------------------------------------------------------------------- MillionVerifier

  private async syncCredits(c: IntegrationConnection, runId: string): Promise<SyncOutcome> {
    if (!c.secretEnc) throw new ToolError('bad_key', 'No MillionVerifier key is saved');
    const raw: Array<{ endpoint: string; body: unknown }> = [];
    const left = await this.millionVerifier.credits(this.crypto.decrypt(c.secretEnc), (endpoint, body) => raw.push({ endpoint, body }));
    await this.saveCredits(left);
    await this.saveRaw('millionverifier', runId, raw);
    return { counts: none(), note: null, failure: null };
  }

  /** The balance now, and a reading for the burn rate (a new one when it changed, or an hour has passed). */
  async saveCredits(left: number): Promise<void> {
    const now = this.clock.now();
    await this.prisma.integrationConnection.update({ where: { tool: 'millionverifier' }, data: { creditsLeft: left } });
    const last = await this.prisma.integrationCreditReading.findFirst({ orderBy: { at: 'desc' } });
    if (!last || last.creditsLeft !== left || now.getTime() - last.at.getTime() >= 3_600_000) {
      await this.prisma.integrationCreditReading.create({ data: { at: now, creditsLeft: left } });
    }
  }

  // ------------------------------------------------------------------------------------------------------- mailboxes

  private async syncMailboxes(c: IntegrationConnection): Promise<SyncOutcome> {
    const boxes = await this.prisma.integrationMailbox.findMany({ where: { removedAt: null, paused: false }, orderBy: { address: 'asc' } });
    let counts = none();
    const failures: string[] = [];
    const notes: string[] = [];
    for (const box of boxes) {
      try {
        const read = await this.readOne(c, box);
        counts = add(counts, read.counts);
        if (!read.hasSent) notes.push(`${box.address}: no sent folder was found`);
      } catch (error) {
        if (!(error instanceof ToolError)) this.logger.error(`Mailbox ${box.id} was not read: ${(error as Error).stack ?? (error as Error).message}`);
        const message = safeMessage(error);
        failures.push(`${box.address}: ${message}`);
        await this.prisma.integrationMailbox.update({ where: { id: box.id }, data: { failingSince: box.failingSince ?? this.clock.now(), lastError: message } });
      }
    }
    const failure = failures.length ? `${failures.length} of ${boxes.length} mailbox(es) could not be read. ${failures[0]}` : null;
    return { counts, note: notes.length ? notes.join('. ') : null, failure };
  }

  private async readOne(c: IntegrationConnection, box: IntegrationMailbox): Promise<{ counts: IngestCounts; hasSent: boolean }> {
    // Nothing older than the day the sync was turned on, or the day this mailbox was added, is ever read.
    const first = windowStart({ syncFrom: c.syncFrom, lastSuccessAt: box.lastSuccessAt }, companyDay(this.clock.now()));
    const added = companyDay(box.createdAt);
    const since = companyDayRange(first > added ? first : added).start;
    const reader = await ImapReader.over(await this.connector.open(box.imapHost));
    try {
      await reader.login(box.address, this.crypto.decrypt(box.secretEnc!));
      const read = await readMailbox(reader, box.syncState as MailboxSyncState, since);
      await reader.logout(); // everything needed has been read
      const items: IncomingItem[] = [];
      for (const header of read.headers) {
        const meaning = readMailHeader(header, box.address);
        if (!meaning) continue;
        items.push({
          externalId: mailItemId(box.address, header, read.state[header.folder]?.uidValidity ?? 0),
          kind: meaning.kind,
          occurredAt: header.date,
          externalUserId: box.address,
          contactEmail: meaning.contactEmail,
          mailboxAddress: box.address,
          onlyIfLead: meaning.onlyIfLead,
        });
      }
      const counts = await this.ingest.ingest('mailboxes', items);
      // Only after the items are saved: a failure before this reads the same messages again, and nothing counts twice.
      await this.prisma.integrationMailbox.update({
        where: { id: box.id },
        data: { syncState: read.state as Prisma.InputJsonValue, lastSuccessAt: this.clock.now(), failingSince: null, lastError: null },
      });
      return { counts, hasSent: read.folders.sent !== undefined };
    } finally {
      reader.close();
    }
  }

  private async saveRaw(tool: IntegrationTool, runId: string, answers: Array<{ endpoint: string; body: unknown }>): Promise<void> {
    if (!answers.length) return;
    const fetchedAt = this.clock.now();
    await this.prisma.integrationRawResponse.createMany({
      data: answers.map((a) => ({ tool, runId, endpoint: a.endpoint, body: (tool === 'hubspot' ? redactRaw(a.body, 0, HUBSPOT_KEPT) : redactRaw(a.body)) as Prisma.InputJsonValue, fetchedAt })),
    });
  }
}

/** A mailbox message's id: its Message-ID (hashed) so a renumbered folder is not counted again, else its folder number. */
export function mailItemId(address: string, header: Pick<MailHeader, 'folder' | 'uid' | 'messageId'>, uidValidity: number): string {
  const own = header.messageId ? createHash('sha256').update(header.messageId).digest('hex') : `${uidValidity}:${header.uid}`;
  return `${address}:${header.folder}:${own}`.slice(0, 300);
}
