import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import type { AuditIntegrityView, AuditRecordView } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { AuditService } from '../access/audit.service';
import type { RequestInfo } from '../access/decorators';
import { PermissionService } from '../access/permission.service';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditChainService } from './audit-chain.service';
import { AUDIT_LOG_COLUMNS, type AuditLogSqlRow } from './audit-sql';
import { displayDetails, instantOfEpoch } from './rules/audit-hashable';
import { presentAuditRow, type PresentedAuditRow, type RawAuditRow } from './rules/audit-present';
import { rightsFromPermissions } from './rules/audit-redact';
import { categoryMatch, hiddenMatchesFor, moduleMatch, parseAuditSearch, type ActionMatch, type AuditSearchPlan } from './rules/audit-search';
import { auditRecordViewOf } from './rules/audit-view';

/** A page of the log, as `GET /audit` answers it (the contract `AuditPageView`). */
export interface AuditPage {
  items: AuditRecordView[];
  total: number;
  page: number;
  pageSize: number;
}

interface SearchSqlRow extends AuditLogSqlRow {
  actor_emp_id: string | null;
  chain_seq: number | null;
  chain_hash: string | null;
  chain_prev_hash: string | null;
}

/** The permissions that let a person read the status of the chain: the rows need `audit.view`, the status alone also `activity.security` (the CTO). */
const INTEGRITY_PERMISSIONS = ['audit.view', 'activity.security'] as const;

/**
 * Module 12, the audit log search (design 5.1): `GET /audit` and `GET /audit/integrity`. Read only: no route and no method of this module
 * writes, edits or deletes an audit row (the table also refuses it by trigger).
 *
 *   - The filters are validated by the pure `parseAuditSearch` (every bad value is a 400 with the list of problems, never a 500). Text the
 *     person typed is matched with `ILIKE` on a pattern whose `%`, `_` and `\` were escaped, so it is matched literally.
 *   - A row the viewer may not see at all (finance and pay rows for someone without those rights) is removed by the query, so the page
 *     and the total do not leak it. Owner and Director hold every right today, so this filters nothing yet.
 *   - Every row goes through `presentAuditRow`: details and reason are redacted first (secrets, tokens, bank and ID numbers always;
 *     pay and finance figures unless the viewer has the right), then the row is classified and summarised from the redacted values.
 *     Nothing reaches the answer that did not pass through it.
 *   - Newest first (`occurred_at`, then `id`). A row written less than a minute ago is not chained yet and shows no seq or hash.
 */
@Injectable()
export class AuditQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    private readonly chain: AuditChainService,
  ) {}

  /** The validated plan of a request, or the 400 that says what is wrong. */
  plan(query: Record<string, unknown>, options: { paging: boolean }): AuditSearchPlan {
    const parsed = parseAuditSearch(query ?? {}, { paging: options.paging });
    if (!parsed.ok) {
      throw new BadRequestException({
        statusCode: 400,
        error: 'Bad Request',
        message: 'Validation failed',
        issues: parsed.issues.map((i) => ({ path: i.field, message: i.message })),
      });
    }
    return parsed.plan;
  }

  /** `GET /audit`. */
  async search(actor: Actor, query: Record<string, unknown>): Promise<AuditPage> {
    const plan = this.plan(query, { paging: true });
    const { permissions } = await this.permissions.getEffectiveAccess(actor.id);
    const where = whereOf(plan, permissions);
    const [{ total }] = await this.prisma.$queryRaw<Array<{ total: number }>>`
      SELECT count(*)::int AS total FROM audit_log l LEFT JOIN employees e ON e.id = l.actor_id WHERE ${where}`;
    const raw = await this.rows(where, plan.paging.take, plan.paging.skip);
    const rights = rightsFromPermissions(permissions);
    return { items: raw.map((r) => auditRecordViewOf(presentAuditRow(r, rights))), total, page: plan.paging.page, pageSize: plan.paging.pageSize };
  }

  /**
   * The rows a search or an export presents, newest first, for a validated plan. `limit` and `offset` are chosen by the caller (a page, or
   * the export's cap plus one). Returns presented rows (already redacted for this viewer).
   */
  async presentedRows(actor: Actor, plan: AuditSearchPlan, limit: number, offset = 0): Promise<PresentedAuditRow[]> {
    const { permissions } = await this.permissions.getEffectiveAccess(actor.id);
    const rights = rightsFromPermissions(permissions);
    const raw = await this.rows(whereOf(plan, permissions), limit, offset);
    return raw.map((r) => presentAuditRow(r, rights));
  }

  /**
   * `GET /audit/integrity`: the status of the chain from the newest check. The Owner and the Director (`audit.view`) and the CTO
   * (`activity.security`) may read it. It is a status only: no audit row ever comes with it.
   */
  async integrity(actor: Actor, client: RequestInfo, route = 'GET /api/v1/audit/integrity'): Promise<AuditIntegrityView> {
    const { permissions } = await this.permissions.getEffectiveAccess(actor.id);
    if (!INTEGRITY_PERMISSIONS.some((p) => permissions.has(p))) {
      await this.audit.record({
        actorId: actor.id,
        action: 'access.denied',
        targetType: 'route',
        targetId: route,
        outcome: 'denied',
        reason: 'missing_permission',
        details: { missing: INTEGRITY_PERMISSIONS.join(',') },
        ...client,
      });
      throw new ForbiddenException({ statusCode: 403, code: 'forbidden', message: 'You do not have access to this' });
    }
    return this.chain.status();
  }

  private async rows(where: Prisma.Sql, limit: number, offset: number): Promise<RawAuditRow[]> {
    const rows = await this.prisma.$queryRaw<SearchSqlRow[]>`
      SELECT ${AUDIT_LOG_COLUMNS}, e.emp_id AS actor_emp_id, c.seq AS chain_seq, c.hash AS chain_hash, c.prev_hash AS chain_prev_hash
      FROM audit_log l
      LEFT JOIN employees e ON e.id = l.actor_id
      LEFT JOIN audit_chain c ON c.audit_id = l.id
      WHERE ${where}
      ORDER BY l.occurred_at DESC, l.id DESC
      LIMIT ${limit}::int OFFSET ${offset}::int`;
    return rows.map(rawOf);
  }
}

function rawOf(r: SearchSqlRow): RawAuditRow {
  return {
    id: r.id,
    // A time no date can say (only a hand in the database writes one) shows as 1970, so the screen still opens; the chain check names the row.
    occurredAt: instantOfEpoch(r.occurred_epoch) ?? new Date(0),
    actorEmpId: r.actor_emp_id,
    action: r.action,
    targetType: r.target_type,
    targetId: r.target_id,
    outcome: r.outcome,
    reason: r.reason,
    details: displayDetails(r.details_text),
    ip: r.ip,
    requestId: r.request_id,
    seq: r.chain_seq,
    hash: r.chain_hash,
    prevHash: r.chain_prev_hash,
  };
}

/* ------------------------------------------------------------------ the WHERE of a plan */

const inMatch = (m: ActionMatch): Prisma.Sql => Prisma.sql`(l.action LIKE ANY(${m.like}::text[]) AND NOT (l.action LIKE ANY(${m.notLike}::text[])))`;

/**
 * The conditions of a plan as one SQL fragment on the aliases `l` (audit_log) and `e` (the actor's employee row). Every value is a
 * bound parameter; the LIKE patterns were escaped by the pure rules (`\` is PostgreSQL's default escape character).
 */
export function whereOf(plan: AuditSearchPlan, permissions: ReadonlySet<string>): Prisma.Sql {
  const f = plan.filters;
  const conditions: Prisma.Sql[] = [];
  if (plan.actor) conditions.push('system' in plan.actor ? Prisma.sql`l.actor_id IS NULL` : Prisma.sql`e.emp_id = ${plan.actor.empId}`);
  if (f.module) conditions.push(inMatch(moduleMatch(f.module)));
  if (f.action) {
    const c = categoryMatch(f.action);
    if (c.outcome === 'denied_or_names') conditions.push(Prisma.sql`(l.outcome = 'denied' OR l.action = ANY(${c.names}::text[]))`);
    else {
      const parts = [Prisma.sql`l.action = ANY(${c.names}::text[])`];
      if (c.like.length > 0) parts.push(Prisma.sql`l.action LIKE ANY(${c.like}::text[])`);
      conditions.push(Prisma.sql`(l.outcome = 'success' AND (${Prisma.join(parts, ' OR ')}))`);
    }
  }
  if (f.rawAction) conditions.push(Prisma.sql`l.action = ${f.rawAction}`);
  if (f.recordType) conditions.push(Prisma.sql`l.target_type = ${f.recordType}`);
  if (f.recordId) conditions.push(Prisma.sql`l.target_id = ${f.recordId}`);
  if (f.outcome) conditions.push(Prisma.sql`l.outcome = ${f.outcome}::"audit_outcome"`);
  if (plan.range.gte) conditions.push(Prisma.sql`l.occurred_at >= ${plan.range.gte}::timestamptz`);
  if (plan.range.lt) conditions.push(Prisma.sql`l.occurred_at < ${plan.range.lt}::timestamptz`);
  if (plan.textPattern) {
    const p = plan.textPattern;
    conditions.push(Prisma.sql`(l.action ILIKE ${p} OR l.target_id ILIKE ${p} OR l.reason ILIKE ${p} OR e.emp_id ILIKE ${p})`);
  }
  for (const hidden of hiddenMatchesFor(permissions)) conditions.push(Prisma.sql`NOT ${inMatch(hidden)}`);
  return conditions.length === 0 ? Prisma.sql`TRUE` : Prisma.join(conditions, ' AND ');
}
