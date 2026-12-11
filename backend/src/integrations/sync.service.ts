import { createHash } from 'node:crypto';
import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { createSalesLeadSchema, INTEGRATION_RAW_DAYS, isApolloTool, type IntegrationRunTrigger, type IntegrationRunView, type IntegrationTool } from '@aceva/contracts';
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
import { ImapReader, readMailbox, type MailboxSyncState } from './connectors/imap-reader';
import { MailConnector } from './connectors/mail-connector';
import { MillionVerifierClient } from './connectors/millionverifier.client';
import { safeMessage, ToolError } from './connectors/tool-error';
import { type IncomingItem, type IngestCounts, IngestService } from './ingest.service';
import { IntegrationAlertsService } from './integration-alerts.service';
import { type ApolloContact, apolloCall, apolloContact, apolloMessage, apolloUser, type ToolItem } from './rules/apollo-rules';
import { holderAt } from './rules/item-rules';
import { type MailHeader, readMailHeader } from './rules/mail-rules';
import { redactRaw } from './rules/redact';
import { afterRun } from './rules/sync-rules';
import { toolLabel } from './rules/tool-names';

/** A claimed sync is given up on after this long (the server stopped in the middle of it). */
export const SYNC_LOCK_MS = 10 * 60_000;
/** Replies and bounces arrive after the send: every sync looks again at the emails of the last two weeks. */
export const LOOKBACK_DAYS = 14;
const HOUSEKEEPING_EVERY_MS = 3_600_000;
const RAW_PER_RUN = 40;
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
    await this.importContacts(tool, (contacts ?? []).map(apolloContact).filter((x) => x !== null), since);

    return { counts, note: notes.length ? notes.join('. ') : null, failure: null };
  }

  /**
   * "They find new leads in Apollo and bring them into Module 15, through the Apollo sync ... The system removes
   * duplicates." A new contact of a linked salesperson becomes their lead, under Module 15's own rules (one owner, no
   * duplicate, never a do-not-contact email). Contacts of an unlinked user are looked at again while they are in the
   * sync window; nothing about them is stored. The same person saved in two Apollo accounts becomes one lead: the first
   * import wins and the other is skipped as a duplicate (ownership never moves).
   */
  private async importContacts(tool: IntegrationTool, contacts: ApolloContact[], since: Date): Promise<void> {
    for (const contact of contacts.filter((x) => x.createdAt >= since).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
      const externalId = `contact:${contact.id}`.slice(0, 300);
      if (await this.prisma.integrationItem.findUnique({ where: { tool_externalId: { tool, externalId } }, select: { id: true } })) continue;
      const holder = holderAt(await this.ingest.links(this.prisma, tool, contact.ownerId), contact.createdAt);
      if (!holder) continue;
      const e = await this.prisma.employee.findUnique({ where: { id: holder }, include: { level: true, role: true } });
      if (!e || e.status !== 'active' || !(await this.permissions.can(e.id, SALES_OWN))) continue;
      const dto = createSalesLeadSchema.safeParse({
        source: 'apollo',
        fullName: contact.name,
        email: contact.email,
        jobTitle: contact.title ?? undefined,
        company: contact.company ? { name: contact.company } : undefined,
      });
      if (dto.success) {
        try {
          const made = await this.leads.create({ id: e.id, empId: e.empId, fullName: e.fullName, levelNumber: e.level.number, roleKey: e.role.key }, dto.data, CLIENT);
          // Module 15 names the owner on its own entry. Who really did it is this sync, going by the tool's owner field.
          await this.audit.record({ actorId: null, action: 'integrations.lead.imported', targetType: 'sales_lead', targetId: made.id, details: { source: 'apollo', apolloAccount: tool, onBehalfOf: e.empId, apolloContactId: contact.id }, ...CLIENT });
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
      data: answers.map((a) => ({ tool, runId, endpoint: a.endpoint, body: redactRaw(a.body) as Prisma.InputJsonValue, fetchedAt })),
    });
  }
}

/** A mailbox message's id: its Message-ID (hashed) so a renumbered folder is not counted again, else its folder number. */
export function mailItemId(address: string, header: Pick<MailHeader, 'folder' | 'uid' | 'messageId'>, uidValidity: number): string {
  const own = header.messageId ? createHash('sha256').update(header.messageId).digest('hex') : `${uidValidity}:${header.uid}`;
  return `${address}:${header.folder}:${own}`.slice(0, 300);
}
