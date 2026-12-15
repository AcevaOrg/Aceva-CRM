import { Injectable } from '@nestjs/common';
import {
  INTEGRATION_SETTINGS,
  isApolloTool,
  type IntegrationAlertKind,
  type IntegrationAlertView,
  type IntegrationSettings,
  type IntegrationTool,
} from '@aceva/contracts';
import { Clock } from '../common/clock';
import { companyDay } from '../common/pakistan-time';
import type { Prisma } from '../generated/prisma/client';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';
import { SALES_MANAGE } from '../sales/sales-access.service';
import { ModuleSettingsService } from '../settings/module-settings.service';
import { domainViews, mailboxCounts } from './mail-stats';
import { bounceRatePct, overBounceLimit } from './rules/health-rules';
import { keyRotationDueAt, rotatesKey } from './rules/sync-rules';
import { toolLabel } from './rules/tool-names';

type Tx = Prisma.TransactionClient;

export type AlertAudience = 'cto' | 'sales_managers' | 'sales_managers_and_director';

export interface NewIntegrationAlert {
  tool: IntegrationTool;
  kind: IntegrationAlertKind;
  /** The mailbox, domain or tool user; empty for the whole tool. */
  subject?: string;
  severity: 'warning' | 'danger';
  title: string;
  detail: string;
  audience: AlertAudience;
}


/**
 * Module 16: the alerts of plan section 21. A connection failing (to the CTO), MillionVerifier credits below the set
 * level (to the sales manager and the Director), a mailbox or domain bouncing over the limit (to the sales manager), a
 * new tool user nobody is linked to (to the CTO), and the 3-monthly key change. One open alert per tool, kind and
 * subject: people are told once, and the alert closes by itself when the cause is gone. Each Apollo account has its own
 * alerts, named with its team ("Apollo (Team Sara) has been failing ...").
 */
@Injectable()
export class IntegrationAlertsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
    private readonly settings: ModuleSettingsService,
    private readonly clock: Clock,
  ) {}

  /** True when this opened a new alert (and so told people). An open one only gets its newest figures. */
  async raise(alert: NewIntegrationAlert, db?: Tx): Promise<boolean> {
    const run = async (tx: Tx) => {
      const subject = alert.subject ?? '';
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO integration_alerts (tool, kind, subject, severity, title, detail, raised_at)
        VALUES (${alert.tool}, ${alert.kind}, ${subject}, ${alert.severity}, ${alert.title}, ${alert.detail}, ${this.clock.now()})
        ON CONFLICT (tool, kind, subject) WHERE resolved_at IS NULL DO NOTHING
        RETURNING id`;
      const id = rows[0]?.id;
      if (!id) {
        await tx.integrationAlert.updateMany({ where: { tool: alert.tool, kind: alert.kind, subject, resolvedAt: null }, data: { severity: alert.severity, title: alert.title, detail: alert.detail } });
        return false;
      }
      for (const recipientId of await this.recipients(alert.audience, tx)) {
        await this.notifications.create(tx, {
          recipientId,
          type: 'sales_tool_problem',
          title: alert.title,
          body: alert.detail,
          link: alert.audience === 'sales_managers' ? '/sales' : '/integrations',
          dedupeKey: `integration_alert:${id}`,
        });
      }
      return true;
    };
    return db ? run(db) : this.prisma.$transaction(run);
  }

  /** A connection's name with its team name, for messages ("Apollo (Team Sara)"). */
  async label(tool: IntegrationTool, db: Tx | PrismaService = this.prisma): Promise<string> {
    const c = isApolloTool(tool) ? await db.integrationConnection.findUnique({ where: { tool }, select: { displayName: true } }) : null;
    return toolLabel(tool, c?.displayName);
  }

  async resolve(tool: IntegrationTool, kind?: IntegrationAlertKind, subject?: string, db: Tx | PrismaService = this.prisma): Promise<void> {
    await db.integrationAlert.updateMany({
      where: { tool, resolvedAt: null, ...(kind ? { kind } : {}), ...(subject === undefined ? {} : { subject }) },
      data: { resolvedAt: this.clock.now() },
    });
  }

  /** "A key is changed or a connection is turned off": the CTO and the Director are told (not about their own action). */
  async securityNotice(tx: Tx, actorId: string, title: string, key: string): Promise<void> {
    const people = await tx.employee.findMany({ where: { status: 'active', role: { key: { in: ['cto', 'director'] } }, id: { not: actorId } }, select: { id: true } });
    for (const p of people) {
      await this.notifications.create(tx, { recipientId: p.id, type: 'security_alert', title, body: 'Sales tool connections can read company sales work. Check that this change was expected.', link: '/integrations', dedupeKey: `integration_security:${key}` });
    }
  }

  async open(): Promise<IntegrationAlertView[]> {
    const rows = await this.prisma.integrationAlert.findMany({ where: { resolvedAt: null }, orderBy: [{ raisedAt: 'desc' }, { id: 'asc' }] });
    return rows
      .map((r) => ({
        id: r.id,
        tool: r.tool as IntegrationTool,
        kind: r.kind as IntegrationAlertKind,
        severity: r.severity as 'warning' | 'danger',
        title: r.title,
        detail: r.detail,
        raisedAt: r.raisedAt.toISOString(),
      }))
      .sort((a, b) => Number(b.severity === 'danger') - Number(a.severity === 'danger'));
  }

  /** The alerts that depend on figures rather than on one event. Safe to run at any time, any number of times. */
  async evaluate(): Promise<void> {
    await this.evaluateConnections();
    await this.evaluateCredits();
    await this.evaluateBounces();
  }

  private async evaluateConnections(): Promise<void> {
    const { failingAlertMinutes } = await this.settings.value<IntegrationSettings>(INTEGRATION_SETTINGS);
    const now = this.clock.now();
    // A removed Apollo account is off and has no key, so nothing is raised for it; it is skipped here as well.
    for (const c of await this.prisma.integrationConnection.findMany({ where: { removedAt: null } })) {
      const tool = c.tool as IntegrationTool;
      const label = toolLabel(tool, c.displayName);
      const running = c.enabled && !c.paused;
      if (running && c.failingSince && now.getTime() - c.failingSince.getTime() >= failingAlertMinutes * 60_000) {
        await this.raise({
          tool,
          kind: 'failing',
          severity: 'danger',
          title: `${label} has been failing for over ${failingAlertMinutes} minutes`,
          detail: `${c.lastError ?? 'Check the key and the tool.'} Last successful sync: ${c.lastSuccessAt ? c.lastSuccessAt.toISOString() : 'never'}.`,
          audience: 'cto',
        });
      } else if (!running || !c.failingSince) {
        await this.resolve(tool, 'failing');
      }
      // Each Apollo account's master key has its own age, and so does the HubSpot Service Key.
      if (rotatesKey(tool) && c.keySetAt && keyRotationDueAt(c.keySetAt).getTime() <= now.getTime()) {
        const what = tool === 'hubspot' ? 'Service Key' : 'master key';
        await this.raise({ tool, kind: 'key_rotation', severity: 'warning', title: `The ${label} ${what} is due to be changed`, detail: 'It is changed every 3 months, and on the same day anyone who could see it leaves.', audience: 'cto' });
      } else if (rotatesKey(tool)) {
        await this.resolve(tool, 'key_rotation');
      }
    }
  }

  async evaluateCredits(): Promise<void> {
    const { creditsAlertBelow } = await this.settings.value<IntegrationSettings>(INTEGRATION_SETTINGS);
    const c = await this.prisma.integrationConnection.findUnique({ where: { tool: 'millionverifier' } });
    if (c?.enabled && c.creditsLeft !== null && c.creditsLeft < creditsAlertBelow) {
      await this.raise({
        tool: 'millionverifier',
        kind: 'low_credits',
        severity: 'danger',
        title: 'MillionVerifier credits are below the alert level',
        detail: `${c.creditsLeft} credits left; the alert level is ${creditsAlertBelow}.`,
        audience: 'sales_managers_and_director',
      });
    } else {
      await this.resolve('millionverifier', 'low_credits');
    }
  }

  async evaluateBounces(): Promise<void> {
    const { bounceLimitPct } = await this.settings.value<IntegrationSettings>(INTEGRATION_SETTINGS);
    const counts = await mailboxCounts(this.prisma, companyDay(this.clock.now()));
    const paused = new Set((await this.prisma.integrationMailbox.findMany({ where: { removedAt: null, paused: true }, select: { address: true } })).map((m) => m.address));
    const over: Array<{ subject: string; sent: number; bounces: number }> = [];
    for (const [address, c] of counts) {
      if (!paused.has(address) && overBounceLimit(c.sentToday, c.bouncesToday, bounceLimitPct)) over.push({ subject: address, sent: c.sentToday, bounces: c.bouncesToday });
    }
    for (const d of domainViews(counts, bounceLimitPct)) {
      // A domain alert only adds something when more than one mailbox sends from it.
      if (d.overLimit && d.mailboxes > 1) over.push({ subject: d.domain, sent: d.sentToday, bounces: d.bouncesToday });
    }
    for (const o of over) {
      await this.raise({
        tool: 'mailboxes',
        kind: 'bounce_rate',
        subject: o.subject,
        severity: 'danger',
        title: `${o.subject} bounced ${bounceRatePct(o.sent, o.bounces)}% today`,
        detail: `${o.bounces} of ${o.sent} emails bounced (the limit is ${bounceLimitPct}%). Pause this mailbox before the domain's reputation is damaged.`,
        audience: 'sales_managers',
      });
    }
    await this.prisma.integrationAlert.updateMany({
      where: { tool: 'mailboxes', kind: 'bounce_rate', resolvedAt: null, subject: { notIn: over.map((o) => o.subject) } },
      data: { resolvedAt: this.clock.now() },
    });
  }

  private async recipients(audience: AlertAudience, tx: Tx): Promise<string[]> {
    if (audience === 'cto') return (await tx.employee.findMany({ where: { status: 'active', role: { key: 'cto' } }, select: { id: true } })).map((e) => e.id);
    const ids = new Set(await this.salesManagers(tx));
    if (audience === 'sales_managers_and_director') {
      for (const d of await tx.employee.findMany({ where: { status: 'active', role: { key: 'director' } }, select: { id: true } })) ids.add(d.id);
    }
    return [...ids];
  }

  /** Active holders of the sales-manager permission (the Director's role, or the sales_manager duty). */
  async salesManagers(db: Tx | PrismaService = this.prisma): Promise<string[]> {
    const managers = await db.$queryRaw<Array<{ id: string }>>`
      SELECT e.id FROM employees e
       WHERE e.status = 'active' AND (
         EXISTS (SELECT 1 FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = e.role_id AND p.key = ${SALES_MANAGE})
         OR EXISTS (SELECT 1 FROM employee_duties ed JOIN duty_permissions dp ON dp.duty_id = ed.duty_id JOIN permissions p ON p.id = dp.permission_id
                     WHERE ed.employee_id = e.id AND ed.ended_at IS NULL AND p.key = ${SALES_MANAGE}))`;
    return managers.map((m) => m.id);
  }
}
