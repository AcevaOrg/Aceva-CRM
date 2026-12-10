import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AUDIT_CHANGE_VALUE_MAX, AUDIT_MAX_CHANGES, settingsSectionMeta } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { AuditService } from '../access/audit.service';
import type { RequestInfo } from '../access/decorators';
import { PermissionService } from '../access/permission.service';
import { presentAuditRow } from '../audit/rules/audit-present';
import { rightsFromPermissions } from '../audit/rules/audit-redact';
import { StepUpService } from '../auth/step-up.service';
import { Clock } from '../common/clock';
import { noteActivity } from '../common/request-context';
import { ENV } from '../config/config.module';
import { twoFactorOn, type Env } from '../config/env';
import { Prisma } from '../generated/prisma/client';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';
import { ALERT_RULES_NOTICE_LINK, alertRulesNotice, alertRulesNoticeKey } from './rules/alert-rules-notice';
import { securityPolicyView } from './rules/security-policy';
import { planSettingsPatch, type PatchRefusal } from './rules/settings-patch';
import {
  SETTINGS_AUDIT_TARGET_TYPE,
  STORED_SECTION_KEYS,
  decideEdit,
  getSection,
  resolveSectionAccess,
  settingsHistoryFilter,
  settingsIndexFor,
  type EditDecision,
  type SectionHiddenReason,
  type SettingsLinkedTo,
  type SettingsSection,
  type SettingsSectionKey,
  type SettingsSectionKind,
} from './rules/settings-registry';
import { nextStamp, normalizePatchBody, versionToIso } from './rules/settings-request';
import { effectiveValues, isStoredSectionKey, type SettingsIssue, type SettingsValues, type StoredSectionKey } from './rules/settings-schemas';

/** Where a section that is not edited here is edited: the owning module, its main route (null while deferred) and the screen. */
export interface SettingsLinkedToView {
  module: string;
  endpoint: string | null;
  screen: string | null;
}

/** One row of `GET /settings`. `version` and the stamps are null for a section that is not stored, or stored but never saved. */
export interface SettingsIndexItemView {
  section: SettingsSectionKey;
  kind: SettingsSectionKind;
  starred: boolean;
  canView: true;
  canEdit: boolean;
  version: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  linkedTo: SettingsLinkedToView | null;
}

/**
 * A stored section. `version` is the ISO time of the row's `updated_at` (RECONCILIATION B4: no version column), null while nothing is
 * saved (then `isDefault` is true and the values are the defaults). The same shape is the answer of a successful PATCH.
 */
export interface StoredSettingsView {
  starred: boolean;
  section: StoredSectionKey;
  kind: 'stored';
  values: SettingsValues;
  version: string | null;
  isDefault: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
  canEdit: boolean;
}

/** The password and session rules, from code, never editable here. */
export interface SecuritySettingsView {
  starred: boolean;
  section: 'security';
  kind: 'view';
  values: {
    minLength: number;
    historyCount: number;
    lockoutAttempts: number;
    idleMinutes: number;
    financeIdleMinutes: number;
    maxSessionHours: number;
    resetLinkMinutes: number;
    twoFactor: string;
  };
  canEdit: false;
}

/** A section another module owns (or one that is not built yet): no values, only where to go. */
export interface LinkedSettingsView {
  starred: boolean;
  section: SettingsSectionKey;
  kind: 'linked' | 'deferred';
  linkedTo: SettingsLinkedToView;
  canEdit: false;
}

export type SettingsRecordView = StoredSettingsView | SecuritySettingsView | LinkedSettingsView;

export interface SettingsHistoryItemView {
  at: string;
  empId: string;
  reason: string | null;
  version: string | null;
  changes: Array<{ field: string; from: string; to: string }>;
}

export interface SettingsHistoryView {
  section: SettingsSectionKey;
  items: SettingsHistoryItemView[];
}

const NOT_FOUND = { statusCode: 404, code: 'not_found', message: 'Not found' } as const;

const iso = (date: Date | null | undefined): string | null => (date ? date.toISOString() : null);

function asValues(json: Prisma.JsonValue | null | undefined): SettingsValues | null {
  return json !== null && json !== undefined && typeof json === 'object' && !Array.isArray(json) ? ({ ...(json as Record<string, unknown>) } as SettingsValues) : null;
}

/** The linked-to block as the contracts list it (module name, one route, the screen); falls back to the registry's own text. */
function linkedToView(section: SettingsSection): SettingsLinkedToView | null {
  const fromContract = settingsSectionMeta(section.key)?.linkedTo;
  if (fromContract) return { module: fromContract.module, endpoint: fromContract.endpoint, screen: fromContract.screen };
  const own: SettingsLinkedTo | undefined = section.linkedTo;
  return own ? { module: own.module, endpoint: own.endpoints[0] ?? null, screen: own.screen } : null;
}

/** The numbers of the read-only `security` section, from the constants the login code really uses and this server's TWO_FACTOR. */
function securityValues(codesOn: boolean): SecuritySettingsView['values'] {
  const view = securityPolicyView(codesOn);
  return {
    minLength: view.minLength,
    historyCount: view.historyCount,
    lockoutAttempts: view.lockoutAttempts,
    idleMinutes: view.idleMinutes,
    financeIdleMinutes: view.financeIdleMinutes,
    maxSessionHours: view.maxSessionHours,
    resetLinkMinutes: view.resetLinkMinutes,
    twoFactor: view.twoFactorText,
  };
}

/** The version text a change wrote into its audit row (`details.version`), if it is one. */
function versionOfDetails(details: unknown): string | null {
  if (details === null || typeof details !== 'object' || Array.isArray(details)) return null;
  const version = (details as Record<string, unknown>).version;
  return typeof version === 'string' && versionToIso(Date.parse(version)) === version ? version : null;
}

/**
 * What a refused attempt says it tried (`settings.alert-rules.view`). The text of the request is never copied into an audit row (a
 * name from the URL can hold a NUL or any other character, and a database text field cannot): a name that is not a real section is
 * written as `unknown`.
 */
function attempt(key: string, verb: 'view' | 'change' | 'history'): string {
  return `settings.${getSection(key)?.key ?? 'unknown'}.${verb}`;
}

function clip(text: string): string {
  return text.length > AUDIT_CHANGE_VALUE_MAX ? `${text.slice(0, AUDIT_CHANGE_VALUE_MAX - 1)}…` : text;
}

/**
 * The generic settings screen API (Module 12, design 5.5; RECONCILIATION A.8, B4, B11, B19, B27):
 *   index    every section the caller may open
 *   get      one section: the stored values and their version, the read-only security rules, or where a linked section is edited
 *   patch    change a STORED section (company, alert-rules, retention): the Director only, a reason, the version the person read,
 *            the section's own rules, "confirm again" for a starred section, one audit row with before and after, all in one transaction;
 *            a change of the alert rules also tells the Owner and the CTO (a security alert), in that same transaction
 *   history  the recent changes of a section, from the audit log, for everyone who may open the section (the CTO does not hold `audit.view`)
 *
 * Who sees what is decided by the pure registry (`resolveSectionAccess`): a caller without `settings.view`, an unknown section and a
 * finance or sales section the caller may not view all answer the same 404, and the attempt is audited and recorded as a blocked attempt.
 * The Module 4 readers (`SettingsService.read`) read the same `system_settings` rows on every use, so a saved change is in force at once.
 */
@Injectable()
export class SettingsAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly permissions: PermissionService,
    private readonly stepUp: StepUpService,
    private readonly clock: Clock,
    private readonly notifications: NotificationService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private async permissionsOf(actor: Actor): Promise<ReadonlySet<string>> {
    return (await this.permissions.getEffectiveAccess(actor.id)).permissions;
  }

  /** The section when the caller may open it; otherwise the audited, recorded 404. */
  private async open(actor: Actor, perms: ReadonlySet<string>, key: string, attempted: string, client: RequestInfo): Promise<SettingsSection> {
    const access = resolveSectionAccess(perms, key);
    if (access.ok) return access.section;
    await this.refuseHidden(actor, key, access.reason, attempted, client);
    throw new NotFoundException(NOT_FOUND);
  }

  /** A refused attempt to open a section: an audit row and a blocked-attempt record (not for a name that exists nowhere). */
  private async refuseHidden(actor: Actor, key: string, reason: SectionHiddenReason, attempted: string, client: RequestInfo): Promise<void> {
    if (reason === 'unknown_section') return;
    noteActivity({ blocked: true });
    await this.audit.record({
      actorId: actor.id,
      action: 'access.denied',
      targetType: SETTINGS_AUDIT_TARGET_TYPE,
      targetId: getSection(key)?.key ?? null, // the name is only written when it is a real section
      outcome: 'denied',
      reason,
      details: { attempted },
      ...client,
    });
  }

  /* ------------------------------------------------------------------ GET /settings */

  async index(actor: Actor): Promise<SettingsIndexItemView[]> {
    const perms = await this.permissionsOf(actor);
    const items = settingsIndexFor(perms);
    if (items.length === 0) return [];
    const rows = await this.prisma.systemSetting.findMany({ where: { section: { in: [...STORED_SECTION_KEYS] } }, select: { section: true, updatedAt: true, updatedBy: true } });
    const byKey = new Map(rows.map((r) => [r.section, r]));
    const empIds = await this.empIdsOf(rows.map((r) => r.updatedBy));
    return items.map((item) => {
      const section = getSection(item.section) as SettingsSection;
      const row = section.kind === 'stored' ? byKey.get(section.key) : undefined;
      return {
        section: item.section,
        kind: item.kind,
        starred: item.starred,
        canView: true as const,
        canEdit: item.canEdit,
        version: iso(row?.updatedAt),
        updatedAt: iso(row?.updatedAt),
        updatedBy: row?.updatedBy ? (empIds.get(row.updatedBy) ?? null) : null,
        linkedTo: linkedToView(section),
      };
    });
  }

  /* ------------------------------------------------------------------ GET /settings/:section */

  async get(actor: Actor, key: string, client: RequestInfo): Promise<SettingsRecordView> {
    const perms = await this.permissionsOf(actor);
    const section = await this.open(actor, perms, key, attempt(key, 'view'), client);
    const canEdit = decideEdit(perms, section.key).ok;
    switch (section.kind) {
      case 'stored': {
        if (!isStoredSectionKey(section.key)) throw new NotFoundException(NOT_FOUND);
        return this.storedView(section.key, section.starred, canEdit);
      }
      case 'view':
        return { starred: section.starred, section: 'security', kind: 'view', values: securityValues(twoFactorOn(this.env)), canEdit: false };
      case 'linked':
      case 'deferred':
        return { starred: section.starred, section: section.key, kind: section.kind, linkedTo: linkedToView(section) as SettingsLinkedToView, canEdit: false };
    }
  }

  private async storedView(key: StoredSectionKey, starred: boolean, canEdit: boolean): Promise<StoredSettingsView> {
    const row = await this.prisma.systemSetting.findUnique({ where: { section: key } });
    const empIds = await this.empIdsOf([row?.updatedBy]);
    return {
      starred,
      section: key,
      kind: 'stored',
      values: effectiveValues(key, asValues(row?.values)),
      version: iso(row?.updatedAt),
      isDefault: row === null,
      updatedAt: iso(row?.updatedAt),
      updatedBy: row?.updatedBy ? (empIds.get(row.updatedBy) ?? null) : null,
      canEdit,
    };
  }

  private async empIdsOf(ids: Array<string | null | undefined>): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((id): id is string => typeof id === 'string'))];
    if (unique.length === 0) return new Map();
    const rows = await this.prisma.employee.findMany({ where: { id: { in: unique } }, select: { id: true, empId: true } });
    return new Map(rows.map((r) => [r.id, r.empId]));
  }

  /* ------------------------------------------------------------------ PATCH /settings/:section */

  async patch(actor: Actor, key: string, rawBody: unknown, sessionId: string | null, client: RequestInfo): Promise<StoredSettingsView> {
    const perms = await this.permissionsOf(actor);

    // 1. May this person change this section at all? 404, 403 (view only), 409 (a linked section, the read-only rules).
    const edit = decideEdit(perms, key);
    if (!edit.ok) return this.refuseEdit(actor, key, edit, client);
    const section = edit.section;
    if (!isStoredSectionKey(section.key)) throw this.refusal({ ok: false, status: 409, code: 'read_only_section', message: 'This section cannot be changed here.' });

    // 2. The body: the version text, one-line reason, no markup (the rest of the body is the planner's).
    const body = normalizePatchBody(rawBody);
    if (!body.ok) throw this.validationFailed(body.issues);

    // 3. "Confirm again" for a starred section, before anything is read or written.
    if (edit.requiresStepUp) {
      await this.stepUp.require(actor, sessionId, `settings.${section.key.replace(/-/g, '_')}.change`, { type: SETTINGS_AUDIT_TARGET_TYPE, id: section.key }, client);
    }

    // 4. Read the row under a lock, decide, write the row and the audit row in the same transaction.
    const sectionKey = section.key;
    const saved = await this.prisma.$transaction(async (tx) => {
      // Two people saving at once: the second waits here, then sees the first one's version and gets 409. With no row yet there is
      // nothing to lock; the insert below does the same job (the second insert finds the row and writes nothing).
      await tx.$queryRaw`SELECT section FROM system_settings WHERE section = ${sectionKey} FOR UPDATE`;
      const row = await tx.systemSetting.findUnique({ where: { section: sectionKey } });
      const stored = row ? { values: asValues(row.values) ?? {}, version: row.updatedAt.getTime() } : null;

      const decision = planSettingsPatch({ permissions: perms, section: sectionKey, body: body.body, stored });
      if (!decision.ok) throw this.refusal(decision);

      const at = new Date(nextStamp(this.clock.now().getTime(), stored?.version ?? 0));
      if (row) {
        const updated = await tx.systemSetting.updateMany({
          where: { section: sectionKey, updatedAt: row.updatedAt },
          data: { values: decision.after as Prisma.InputJsonObject, updatedAt: at, updatedBy: actor.id },
        });
        if (updated.count !== 1) throw await this.conflictNow(tx, sectionKey);
      } else {
        const created = await tx.systemSetting.createMany({
          data: [{ section: sectionKey, values: decision.after as Prisma.InputJsonObject, createdAt: at, createdBy: actor.id, updatedAt: at, updatedBy: actor.id }],
          skipDuplicates: true,
        });
        if (created.count !== 1) throw await this.conflictNow(tx, sectionKey);
      }

      // `before` and `after` hold only the changed fields, without secrets (pure `diffSettings`); `version` is the version this change created.
      const details: Record<string, unknown> = { before: decision.audit.details.before, after: decision.audit.details.after, version: at.toISOString() };
      if (decision.audit.details.hiddenFields) details.hiddenFields = decision.audit.details.hiddenFields;
      await this.audit.record(
        { actorId: actor.id, action: decision.audit.action, targetType: decision.audit.targetType, targetId: decision.audit.targetId, reason: decision.audit.reason, details: details as Prisma.InputJsonObject, ...client },
        tx,
      );
      // In the same transaction: a change of the alert rules is never saved without the two overseers being told.
      if (sectionKey === 'alert-rules') await this.tellOverseers(tx, actor, decision.before, decision.after, decision.diff.changed, at);
      return { at, values: decision.after };
    });

    return {
      starred: section.starred,
      section: sectionKey as StoredSectionKey,
      kind: 'stored',
      values: saved.values,
      version: saved.at.toISOString(),
      isDefault: false,
      updatedAt: saved.at.toISOString(),
      updatedBy: actor.empId,
      canEdit: true,
    };
  }

  /**
   * The Owner and the CTO are told who changed which alert rule, through the notification core. It is a security alert, so its email is
   * queued whatever the person chose. The text holds the rules' old and new values only (`alert-rules-notice.ts`).
   */
  private async tellOverseers(tx: Prisma.TransactionClient, actor: Actor, before: SettingsValues, after: SettingsValues, changed: readonly string[], at: Date): Promise<void> {
    const only = (values: SettingsValues): SettingsValues => Object.fromEntries(changed.filter((key) => key in values).map((key) => [key, values[key]]));
    const notice = alertRulesNotice(actor, only(before), only(after));
    const people = await tx.employee.findMany({ where: { role: { key: { in: ['owner', 'cto'] } }, status: { not: 'left' } }, select: { id: true, empId: true }, orderBy: { empId: 'asc' } });
    for (const person of people) {
      await this.notifications.create(tx, {
        recipientId: person.id,
        type: 'security_alert',
        title: notice.title,
        body: notice.body,
        link: ALERT_RULES_NOTICE_LINK,
        dedupeKey: alertRulesNoticeKey(at.toISOString(), person.empId),
      });
    }
  }

  /** Throws the answer for a refused edit (always throws; typed as a return so the caller can `return` it). */
  private async refuseEdit(actor: Actor, key: string, edit: Extract<EditDecision, { ok: false }>, client: RequestInfo): Promise<never> {
    if (edit.status === 404) {
      await this.refuseHidden(actor, key, edit.reason, attempt(key, 'change'), client);
      throw new NotFoundException(NOT_FOUND);
    }
    if (edit.status === 403) {
      noteActivity({ blocked: true });
      await this.audit.record({
        actorId: actor.id,
        action: 'access.denied',
        targetType: SETTINGS_AUDIT_TARGET_TYPE,
        targetId: getSection(key)?.key ?? null,
        outcome: 'denied',
        reason: 'view_only',
        details: { attempted: attempt(key, 'change') },
        ...client,
      });
      throw new ForbiddenException({ statusCode: 403, code: edit.code, message: edit.message });
    }
    if (edit.code === 'edit_in_module') {
      const section = getSection(key) as SettingsSection;
      throw new ConflictException({ statusCode: 409, code: 'edit_in_module', message: edit.message, linkedTo: linkedToView(section) ?? edit.linkedTo });
    }
    throw new ConflictException({ statusCode: 409, code: edit.code, message: edit.message });
  }

  /** The version conflict of a save that lost the race, carrying what is stored now. */
  private async conflictNow(tx: Prisma.TransactionClient, key: StoredSectionKey): Promise<ConflictException> {
    const row = await tx.systemSetting.findUnique({ where: { section: key } });
    return this.refusal({
      ok: false,
      status: 409,
      code: 'version_conflict',
      message: 'Someone else changed this setting. Reload to see the latest values, then make your change again.',
      currentVersion: row ? row.updatedAt.getTime() : 0,
      currentValues: effectiveValues(key, asValues(row?.values)),
    });
  }

  /** The HTTP answer for a refusal of the planner. */
  private refusal(refusal: PatchRefusal): ConflictException | BadRequestException | ForbiddenException | NotFoundException {
    switch (refusal.code) {
      case 'not_found':
        return new NotFoundException(NOT_FOUND);
      case 'view_only':
        return new ForbiddenException({ statusCode: 403, code: refusal.code, message: refusal.message });
      case 'edit_in_module':
        return new ConflictException({ statusCode: 409, code: refusal.code, message: refusal.message, linkedTo: refusal.linkedTo });
      case 'read_only_section':
        return new ConflictException({ statusCode: 409, code: refusal.code, message: refusal.message });
      case 'version_conflict':
        return new ConflictException({ statusCode: 409, code: refusal.code, message: refusal.message, version: versionToIso(refusal.currentVersion), values: refusal.currentValues });
      case 'nothing_changed':
        return new BadRequestException({ statusCode: 400, code: refusal.code, message: refusal.message });
      case 'validation_failed':
        return this.validationFailed(refusal.issues);
    }
  }

  private validationFailed(issues: SettingsIssue[]): BadRequestException {
    const floor = issues.find((i) => i.code === 'below_policy_floor');
    const list = issues.map((i) => ({ path: i.path, code: i.code, message: i.message }));
    if (floor) {
      return new BadRequestException({ statusCode: 400, code: 'below_policy_floor', message: floor.message, field: floor.path, floor: floor.floor, issues: list });
    }
    return new BadRequestException({ statusCode: 400, code: 'validation_failed', message: 'Validation failed', issues: list });
  }

  /* ------------------------------------------------------------------ GET /settings/:section/history */

  async history(actor: Actor, key: string, limit: number, client: RequestInfo): Promise<SettingsHistoryView> {
    const perms = await this.permissionsOf(actor);
    const section = await this.open(actor, perms, key, attempt(key, 'history'), client);
    const filter = settingsHistoryFilter(section.key);
    if (!filter) return { section: section.key, items: [] };

    const rows = await this.prisma.auditLog.findMany({
      where: {
        action: { in: filter.actions },
        outcome: 'success',
        ...(filter.target ? { targetType: filter.target.type, targetId: filter.target.id } : {}),
      },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: limit,
      select: {
        id: true,
        occurredAt: true,
        action: true,
        targetType: true,
        targetId: true,
        outcome: true,
        reason: true,
        details: true,
        actor: { select: { empId: true } },
      },
    });

    // The same redaction the audit screen uses: no secrets, and pay or finance figures only for a viewer who may see them.
    const rights = rightsFromPermissions(perms);
    const items = rows.map((row): SettingsHistoryItemView => {
      const shown = presentAuditRow(
        {
          id: row.id,
          occurredAt: row.occurredAt,
          actorEmpId: row.actor?.empId ?? null,
          action: row.action,
          targetType: row.targetType,
          targetId: row.targetId,
          outcome: row.outcome,
          reason: row.reason,
          details: row.details,
          ip: null,
          requestId: null,
          seq: null,
          hash: null,
          prevHash: null,
        },
        rights,
      );
      return {
        at: shown.at,
        empId: shown.empId,
        reason: shown.reason,
        version: versionOfDetails(row.details),
        changes: shown.changes.slice(0, AUDIT_MAX_CHANGES).map((c) => ({ field: clip(c.field), from: clip(c.from), to: clip(c.to) })),
      };
    });
    return { section: section.key, items };
  }
}
