import { Injectable } from '@nestjs/common';
import {
  type AddMailboxData,
  type ChangeMailboxPasswordRequest,
  INTEGRATION_SETTINGS,
  type IntegrationSettings,
  type IntegrationTestResultView,
  type MailboxesView,
  type MailboxView,
  type UpdateMailboxRequest,
} from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { AuditService } from '../access/audit.service';
import type { RequestInfo } from '../access/decorators';
import { CryptoService } from '../auth/crypto.service';
import { StepUpService } from '../auth/step-up.service';
import { Clock } from '../common/clock';
import { companyDay } from '../common/pakistan-time';
import type { IntegrationMailbox } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { conflict, notFound } from '../sales/sales-errors';
import { person } from '../sales/sales-views';
import { ModuleSettingsService } from '../settings/module-settings.service';
import { ConnectionsService } from './connections.service';
import { ImapReader } from './connectors/imap-reader';
import { MailConnector } from './connectors/mail-connector';
import { safeMessage, ToolError } from './connectors/tool-error';
import { IngestService } from './ingest.service';
import { IntegrationAlertsService } from './integration-alerts.service';
import { domainViews, mailboxCounts, NO_MAIL } from './mail-stats';
import { bounceRatePct, overBounceLimit } from './rules/health-rules';
import { domainOfAddress } from './rules/mail-rules';

/**
 * Module 16: the outreach mailboxes (plan section 21): "a read-only mailbox login (IMAP). The system reads only the
 * sender, receiver, date and subject, never the message text." The password is encrypted at once and nothing of it is
 * ever shown again (not even its last characters). Adding a mailbox, changing its login and removing it need "confirm
 * again". Who uses a mailbox is a tool-user link like an Apollo seat, so its history stays.
 */
@Injectable()
export class MailboxesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly stepUp: StepUpService,
    private readonly audit: AuditService,
    private readonly connections: ConnectionsService,
    private readonly connector: MailConnector,
    private readonly ingest: IngestService,
    private readonly alerts: IntegrationAlertsService,
    private readonly settings: ModuleSettingsService,
    private readonly clock: Clock,
  ) {}

  /** GET /integrations/mailboxes: the mailboxes, their domains and the bounce rates. */
  async overview(): Promise<MailboxesView> {
    const { bounceLimitPct } = await this.settings.value<IntegrationSettings>(INTEGRATION_SETTINGS);
    const counts = await mailboxCounts(this.prisma, companyDay(this.clock.now()));
    const rows = await this.prisma.integrationMailbox.findMany({ where: { removedAt: null }, orderBy: { address: 'asc' } });
    return {
      connection: await this.connections.view('mailboxes'),
      mailboxes: await this.views(rows, bounceLimitPct, counts),
      domains: domainViews(counts, bounceLimitPct),
      runs: await this.connections.runs('mailboxes', 8),
      bounceLimitPct,
    };
  }

  /** POST /integrations/mailboxes (step-up). */
  async add(actor: Actor, dto: AddMailboxData, sessionId: string | null, client: RequestInfo): Promise<MailboxView> {
    await this.stepUp.require(actor, sessionId, 'integrations.mailbox.add', { type: 'integration', id: 'mailboxes' }, client);
    const secretEnc = this.crypto.encrypt(dto.password);
    const now = this.clock.now();
    const id = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`integration_mailbox:${dto.address}`}, 0))`;
      if (await tx.integrationMailbox.findFirst({ where: { address: dto.address, removedAt: null }, select: { id: true } })) conflict('mailbox_exists', 'This mailbox is already added');
      await tx.integrationToolUser.upsert({
        where: { tool_externalUserId: { tool: 'mailboxes', externalUserId: dto.address } },
        create: { tool: 'mailboxes', externalUserId: dto.address, name: dto.address, email: dto.address, firstSeenAt: now, lastSeenAt: now },
        update: { goneAt: null, lastSeenAt: now },
      });
      const row = await tx.integrationMailbox.create({
        data: { address: dto.address, domain: domainOfAddress(dto.address), imapHost: dto.imapHost, secretEnc, createdById: actor.id },
        select: { id: true },
      });
      if (dto.ownerEmpId) await this.connections.setLink(tx, actor, 'mailboxes', dto.address, dto.ownerEmpId, client);
      await this.audit.record({ actorId: actor.id, action: 'integrations.mailbox.added', targetType: 'integration_mailbox', targetId: row.id, details: { address: dto.address, host: dto.imapHost }, ...client }, tx);
      await this.alerts.securityNotice(tx, actor.id, `An outreach mailbox was added by ${actor.fullName} (${actor.empId})`, `mailbox_added:${row.id}`);
      return row.id;
    });
    if (dto.ownerEmpId) await this.ingest.assignWaiting('mailboxes', dto.address);
    return this.viewOf(id);
  }

  /** PATCH /integrations/mailboxes/:id: pause or resume, or who uses it. */
  async update(actor: Actor, id: string, dto: UpdateMailboxRequest, client: RequestInfo): Promise<MailboxView> {
    const box = await this.live(id);
    await this.prisma.$transaction(async (tx) => {
      if (dto.paused !== undefined && dto.paused !== box.paused) {
        await tx.integrationMailbox.update({ where: { id }, data: { paused: dto.paused, ...(dto.paused ? { failingSince: null, lastError: null } : {}) } });
        await this.audit.record({ actorId: actor.id, action: dto.paused ? 'integrations.mailbox.paused' : 'integrations.mailbox.resumed', targetType: 'integration_mailbox', targetId: id, details: { address: box.address }, ...client }, tx);
        if (dto.paused) await this.alerts.resolve('mailboxes', 'bounce_rate', box.address, tx);
      }
      if (dto.ownerEmpId !== undefined) await this.connections.setLink(tx, actor, 'mailboxes', box.address, dto.ownerEmpId, client);
    });
    if (dto.ownerEmpId) await this.ingest.assignWaiting('mailboxes', box.address);
    return this.viewOf(id);
  }

  /** PUT /integrations/mailboxes/:id/password (step-up). */
  async changePassword(actor: Actor, id: string, dto: ChangeMailboxPasswordRequest, sessionId: string | null, client: RequestInfo): Promise<MailboxView> {
    const box = await this.live(id);
    await this.stepUp.require(actor, sessionId, 'integrations.mailbox.password', { type: 'integration_mailbox', id }, client);
    const secretEnc = this.crypto.encrypt(dto.password);
    const now = this.clock.now();
    await this.prisma.$transaction(async (tx) => {
      await tx.integrationMailbox.update({ where: { id }, data: { secretEnc, ...(dto.imapHost ? { imapHost: dto.imapHost } : {}), failingSince: null, lastError: null } });
      await this.audit.record({ actorId: actor.id, action: 'integrations.mailbox.login_changed', targetType: 'integration_mailbox', targetId: id, details: { address: box.address, host: dto.imapHost ?? box.imapHost }, ...client }, tx);
      await this.alerts.securityNotice(tx, actor.id, `The login of an outreach mailbox was changed by ${actor.fullName} (${actor.empId})`, `mailbox_login:${id}:${now.getTime()}`);
    });
    return this.viewOf(id);
  }

  /** DELETE /integrations/mailboxes/:id (step-up): the password is erased; what was counted stays. */
  async remove(actor: Actor, id: string, sessionId: string | null, client: RequestInfo): Promise<{ removed: true }> {
    const box = await this.live(id);
    await this.stepUp.require(actor, sessionId, 'integrations.mailbox.remove', { type: 'integration_mailbox', id }, client);
    const now = this.clock.now();
    await this.prisma.$transaction(async (tx) => {
      await this.connections.setLink(tx, actor, 'mailboxes', box.address, null, client);
      await tx.integrationToolUser.update({ where: { tool_externalUserId: { tool: 'mailboxes', externalUserId: box.address } }, data: { goneAt: now } });
      await tx.integrationMailbox.update({ where: { id }, data: { secretEnc: null, removedAt: now, failingSince: null, lastError: null } });
      if (!(await tx.integrationMailbox.count({ where: { removedAt: null } }))) {
        await tx.integrationConnection.update({ where: { tool: 'mailboxes' }, data: { enabled: false, paused: false, testedAt: null, nextSyncAt: null, attempt: 0, failingSince: null, lastError: null } });
        await this.alerts.resolve('mailboxes', undefined, undefined, tx);
      }
      await this.alerts.resolve('mailboxes', 'bounce_rate', box.address, tx);
      await this.audit.record({ actorId: actor.id, action: 'integrations.mailbox.removed', targetType: 'integration_mailbox', targetId: id, details: { address: box.address }, ...client }, tx);
      await this.alerts.securityNotice(tx, actor.id, `An outreach mailbox was removed by ${actor.fullName} (${actor.empId})`, `mailbox_removed:${id}`);
    });
    return { removed: true };
  }

  /** POST /integrations/mailboxes/:id/test: logs in and opens the inbox read-only. Nothing is read. */
  async test(actor: Actor, id: string, client: RequestInfo): Promise<IntegrationTestResultView> {
    const box = await this.live(id);
    let result: IntegrationTestResultView;
    let reader: ImapReader | null = null;
    try {
      reader = await ImapReader.over(await this.connector.open(box.imapHost));
      await reader.login(box.address, this.crypto.decrypt(box.secretEnc!));
      const folders = await reader.folders();
      await reader.examine(folders.inbox!);
      if (folders.sent) await reader.examine(folders.sent);
      result = {
        ok: true,
        canRead: ['Inbox (read only)', ...(folders.sent ? ['Sent mail (read only)'] : ['No sent folder was found: only replies and bounces can be counted']), 'Sender, receiver, date and subject only; never the message text'],
        error: null,
      };
      await reader.logout();
    } catch (error) {
      if (!(error instanceof ToolError)) throw error;
      result = { ok: false, canRead: [], error: safeMessage(error) };
    } finally {
      reader?.close();
    }
    const now = this.clock.now();
    if (result.ok) {
      await this.prisma.integrationMailbox.update({ where: { id }, data: { failingSince: null, lastError: null } });
      // A tested mailbox is enough to turn the mailbox sync on.
      await this.prisma.integrationConnection.update({ where: { tool: 'mailboxes' }, data: { testedAt: now } });
    }
    await this.audit.record({ actorId: actor.id, action: 'integrations.tested', targetType: 'integration_mailbox', targetId: id, details: { ok: result.ok }, ...client });
    return result;
  }

  private async live(id: string): Promise<IntegrationMailbox> {
    const box = await this.prisma.integrationMailbox.findUnique({ where: { id } });
    if (!box || box.removedAt) notFound('Mailbox not found');
    return box;
  }

  private async viewOf(id: string): Promise<MailboxView> {
    const { bounceLimitPct } = await this.settings.value<IntegrationSettings>(INTEGRATION_SETTINGS);
    const row = await this.prisma.integrationMailbox.findUniqueOrThrow({ where: { id } });
    return (await this.views([row], bounceLimitPct, await mailboxCounts(this.prisma, companyDay(this.clock.now()))))[0];
  }

  private async views(rows: IntegrationMailbox[], limitPct: number, counts: Awaited<ReturnType<typeof mailboxCounts>>): Promise<MailboxView[]> {
    const links = await this.prisma.integrationUserLink.findMany({
      where: { tool: 'mailboxes', closedAt: null, externalUserId: { in: rows.map((r) => r.address) } },
      include: { employee: { select: { empId: true, fullName: true } } },
    });
    const owners = new Map(links.map((l) => [l.externalUserId, person(l.employee)]));
    return rows.map((r) => {
      const c = counts.get(r.address) ?? NO_MAIL;
      return {
        id: r.id,
        address: r.address,
        domain: r.domain,
        imapHost: r.imapHost,
        owner: owners.get(r.address) ?? null,
        paused: r.paused,
        lastSuccessAt: r.lastSuccessAt?.toISOString() ?? null,
        failingSince: r.failingSince?.toISOString() ?? null,
        lastError: r.lastError,
        sentToday: c.sentToday,
        repliesToday: c.repliesToday,
        bouncesToday: c.bouncesToday,
        sentWeek: c.sentWeek,
        bouncesWeek: c.bouncesWeek,
        bounceRateTodayPct: bounceRatePct(c.sentToday, c.bouncesToday),
        bounceRateWeekPct: bounceRatePct(c.sentWeek, c.bouncesWeek),
        overLimit: overBounceLimit(c.sentToday, c.bouncesToday, limitPct),
      };
    });
  }
}
