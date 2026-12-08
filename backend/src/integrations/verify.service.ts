import { Injectable } from '@nestjs/common';
import {
  INTEGRATION_SETTINGS,
  type IntegrationSettings,
  type SalesEmailCheck,
  VERIFY_LEADS_LIMIT,
  type VerifyLeadsPreviewView,
  type VerifyLeadsRequest,
  type VerifyLeadsResultView,
} from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { AuditService } from '../access/audit.service';
import type { RequestInfo } from '../access/decorators';
import { CryptoService } from '../auth/crypto.service';
import { Clock } from '../common/clock';
import { noteActivity } from '../common/request-context';
import { PrismaService } from '../prisma/prisma.service';
import { type SalesAccess, SalesAccessService } from '../sales/sales-access.service';
import { conflict } from '../sales/sales-errors';
import { ModuleSettingsService } from '../settings/module-settings.service';
import { type CheckResult, MillionVerifierClient } from './connectors/millionverifier.client';
import { ToolError } from './connectors/tool-error';
import { IngestService } from './ingest.service';
import { IntegrationAlertsService } from './integration-alerts.service';
import { SyncService } from './sync.service';

interface Candidate {
  id: string;
  email: string;
  hash: string;
}

interface Plan {
  toCheck: Candidate[];
  /** Checked recently: the saved result is used, and no credit is spent. */
  recent: Array<{ leadId: string; email: string; result: CheckResult; checkedAt: Date; stored: boolean }>;
  noEmail: number;
  notAllowed: number;
  recheckDays: number;
}

/** An address being checked is held this long at most (a server that stopped in the middle lets go by itself). */
const CHECK_CLAIM_MS = 2 * 60_000;

/** After this many failures in a row the run stops: the tool is not working, and the rest stay unchecked. */
const GIVE_UP_AFTER = 3;

/**
 * Module 16: "Lists are checked through the Aceva system (Module 15), which sends them to MillionVerifier's API and saves
 * the results ... Each check uses 1 credit. MillionVerifier cannot tell who checked a list, which is why lists go through
 * the Aceva system. An email checked in the last 90 days is not checked again, to save credits." The caller may check
 * the leads they may change. Each check is saved with who asked for it, counted in their day, and put on the lead's
 * timeline. The only thing sent out is the email address.
 */
@Injectable()
export class VerifyService {
  /** One run per person at a time on this server. The claim on each address (in the database) protects the credits. */
  private readonly running = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: SalesAccessService,
    private readonly millionVerifier: MillionVerifierClient,
    private readonly ingest: IngestService,
    private readonly sync: SyncService,
    private readonly alerts: IntegrationAlertsService,
    private readonly settings: ModuleSettingsService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  /** POST /sales/leads/verify/preview: what it would cost. Nothing is sent. */
  async preview(actor: Actor, dto: VerifyLeadsRequest): Promise<VerifyLeadsPreviewView> {
    const plan = await this.plan(await this.access.of(actor), dto);
    const c = await this.prisma.integrationConnection.findUniqueOrThrow({ where: { tool: 'millionverifier' } });
    return {
      connected: c.enabled && !c.paused && c.secretEnc !== null,
      toCheck: plan.toCheck.length,
      skippedRecent: plan.recent.length,
      noEmail: plan.noEmail,
      notAllowed: plan.notAllowed,
      creditsNeeded: plan.toCheck.length,
      creditsLeft: c.creditsLeft,
      recheckDays: plan.recheckDays,
    };
  }

  /** POST /sales/leads/verify */
  async verify(actor: Actor, dto: VerifyLeadsRequest, client: RequestInfo): Promise<VerifyLeadsResultView> {
    const c = await this.prisma.integrationConnection.findUniqueOrThrow({ where: { tool: 'millionverifier' } });
    if (!c.enabled || c.paused || !c.secretEnc) conflict('tool_not_connected', 'MillionVerifier is not connected. The CTO or the Director connects it under Integrations');
    if (this.running.has(actor.id)) conflict('already_running', 'Your last check is still running');
    this.running.add(actor.id);
    try {
      return await this.run(actor, dto, this.crypto.decrypt(c.secretEnc), c.creditsLeft, client);
    } finally {
      this.running.delete(actor.id);
    }
  }

  private async run(actor: Actor, dto: VerifyLeadsRequest, key: string, creditsBefore: number | null, client: RequestInfo): Promise<VerifyLeadsResultView> {
    const plan = await this.plan(await this.access.of(actor), dto);
    const out: VerifyLeadsResultView = {
      checked: 0,
      skippedRecent: 0,
      noEmail: plan.noEmail,
      notAllowed: plan.notAllowed,
      failed: 0,
      results: { valid: 0, invalid: 0, disposable: 0, catch_all: 0, unknown: 0 },
      creditsUsed: 0,
      creditsLeft: creditsBefore,
      leads: [],
      stopped: null,
    };
    for (const r of plan.recent) {
      if (!r.stored) await this.storeResult(this.prisma, r.leadId, r.email, r.result, r.checkedAt);
      out.skippedRecent++;
      out.leads.push({ leadId: r.leadId, result: r.result, from: 'recent' });
    }

    let failuresInARow = 0;
    for (const candidate of plan.toCheck) {
      if (!(await this.claim(candidate.hash))) {
        out.failed++; // someone is checking this address right now
        continue;
      }
      try {
        const again = await this.lastCheck(candidate.hash, plan.recheckDays); // someone else may just have checked it
        if (again) {
          await this.storeResult(this.prisma, candidate.id, candidate.email, again.result as CheckResult, again.checkedAt);
          out.skippedRecent++;
          out.leads.push({ leadId: candidate.id, result: again.result, from: 'recent' });
          continue;
        }
        const answer = await this.millionVerifier.check(key, candidate.email);
        const at = this.clock.now();
        await this.prisma.$transaction(async (tx) => {
          const check = await tx.integrationEmailCheck.create({ data: { emailHash: candidate.hash, result: answer.result, checkedAt: at, requestedById: actor.id, leadId: candidate.id }, select: { id: true } });
          await this.storeResult(tx, candidate.id, candidate.email, answer.result, at);
          await this.ingest.recordCheck(tx, { id: check.id, employeeId: actor.id, leadId: candidate.id, at });
        });
        failuresInARow = 0;
        out.checked++;
        out.creditsUsed++;
        out.results[answer.result]++;
        out.creditsLeft = answer.creditsLeft ?? (out.creditsLeft === null ? null : Math.max(0, out.creditsLeft - 1));
        out.leads.push({ leadId: candidate.id, result: answer.result, from: 'checked' });
      } catch (error) {
        if (!(error instanceof ToolError)) throw error;
        out.failed++;
        failuresInARow++;
        if (error.code === 'no_credits') out.stopped = 'no_credits';
        else if (error.code === 'bad_key') out.stopped = 'bad_key';
        else if (error.code === 'rate_limited' || failuresInARow >= GIVE_UP_AFTER) out.stopped = 'tool_unavailable';
        if (error.code === 'no_credits') out.creditsLeft = 0;
        if (out.stopped) break;
      } finally {
        await this.prisma.integrationCheckClaim.deleteMany({ where: { emailHash: candidate.hash } });
      }
    }

    if (out.creditsLeft !== null) await this.sync.saveCredits(out.creditsLeft);
    await this.alerts.evaluateCredits();
    await this.audit.record({
      actorId: actor.id,
      action: 'integrations.emails.verified',
      targetType: 'integration',
      targetId: 'millionverifier',
      details: { checked: out.checked, skippedRecent: out.skippedRecent, failed: out.failed, results: out.results, stopped: out.stopped },
      ...client,
    });
    noteActivity({ target: 'MillionVerifier', description: `Checked ${out.checked} lead email${out.checked === 1 ? '' : 's'} with MillionVerifier` });
    return out;
  }

  private async plan(a: SalesAccess, dto: VerifyLeadsRequest): Promise<Plan> {
    const { recheckDays } = await this.settings.value<IntegrationSettings>(INTEGRATION_SETTINGS);
    const ids = dto.leadIds ? [...new Set(dto.leadIds)] : null;
    const rows = await this.prisma.salesLead.findMany({
      where: ids ? { id: { in: ids } } : { ownerId: a.actor.id, archivedAt: null, emailNormalized: { not: null }, emailCheck: 'unchecked' },
      select: { id: true, ownerId: true, emailNormalized: true, archivedAt: true, emailCheck: true, emailCheckedAt: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: VERIFY_LEADS_LIMIT,
    });
    const plan: Plan = { toCheck: [], recent: [], noEmail: 0, notAllowed: ids ? ids.length - rows.length : 0, recheckDays };
    const cutoff = this.cutoff(recheckDays);
    for (const lead of rows) {
      if (lead.archivedAt || !(await this.access.canEdit(a, lead.ownerId))) {
        plan.notAllowed++;
        continue;
      }
      if (!lead.emailNormalized) {
        plan.noEmail++;
        continue;
      }
      const hash = this.crypto.keyedHash('email-check', lead.emailNormalized);
      if (lead.emailCheck !== 'unchecked' && lead.emailCheckedAt && lead.emailCheckedAt >= cutoff) {
        plan.recent.push({ leadId: lead.id, email: lead.emailNormalized, result: lead.emailCheck, checkedAt: lead.emailCheckedAt, stored: true });
        continue;
      }
      const last = await this.lastCheck(hash, recheckDays);
      if (last) plan.recent.push({ leadId: lead.id, email: lead.emailNormalized, result: last.result as CheckResult, checkedAt: last.checkedAt, stored: false });
      else plan.toCheck.push({ id: lead.id, email: lead.emailNormalized, hash });
    }
    return plan;
  }

  /** True when this request now holds the address: no two servers pay to check it at the same moment. */
  private async claim(emailHash: string): Promise<boolean> {
    const now = this.clock.now();
    const rows = await this.prisma.$queryRaw<Array<{ email_hash: string }>>`
      INSERT INTO integration_check_claims (email_hash, claimed_until) VALUES (${emailHash}, ${new Date(now.getTime() + CHECK_CLAIM_MS)})
      ON CONFLICT (email_hash) DO UPDATE SET claimed_until = EXCLUDED.claimed_until WHERE integration_check_claims.claimed_until < ${now}
      RETURNING email_hash`;
    return rows.length === 1;
  }

  private cutoff(recheckDays: number): Date {
    return new Date(this.clock.now().getTime() - recheckDays * 86_400_000);
  }

  private lastCheck(emailHash: string, recheckDays: number): Promise<{ result: SalesEmailCheck; checkedAt: Date } | null> {
    return this.prisma.integrationEmailCheck.findFirst({ where: { emailHash, checkedAt: { gte: this.cutoff(recheckDays) } }, orderBy: { checkedAt: 'desc' }, select: { result: true, checkedAt: true } });
  }

  /** The result on the lead, only while the lead still has that address. */
  private async storeResult(db: Pick<PrismaService, 'salesLead'>, leadId: string, email: string, result: CheckResult, checkedAt: Date): Promise<void> {
    await db.salesLead.updateMany({ where: { id: leadId, emailNormalized: email, archivedAt: null }, data: { emailCheck: result, emailCheckedAt: checkedAt } });
  }
}
