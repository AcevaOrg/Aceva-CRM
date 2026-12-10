/**
 * The decision of `PATCH /settings/:section`, in one pure function (Module 12, design 5.5; RECONCILIATION A.8). The service reads the
 * stored row (inside the transaction, `FOR UPDATE`), calls `planSettingsPatch`, and either throws the error it returns or writes the plan:
 * the new values with `version + 1`, then the audit row `plan.audit` in the same transaction.
 *
 * The order of the checks is part of the contract (a test pins it):
 *   1. may the caller even see this section?        no: 404 (no `settings.view`, unknown section, finance or sales section for the CTO)
 *   2. may the caller change settings?              no: 403 `view_only` ("View only. The Director changes settings.")
 *   3. is it a stored section?                      linked or deferred: 409 `edit_in_module`; the security view: 409 `read_only_section`
 *   4. is the body right?                           reason 5 to 500 characters, version, a non-empty `value`: 400 `validation_failed`
 *   5. is the version the one stored?               no: 409 `version_conflict` with the stored version and values
 *   6. do the merged values pass the section schema, the retention floors, and no unknown key? no: 400 `validation_failed`
 *      (a field below a plan floor carries the code `below_policy_floor`)
 *   7. did anything change?                         no: 400 `nothing_changed` (no write, no audit row, no new version)
 * `requiresStepUp` is true for a starred stored section; the service asks for "confirm again" before it writes (today: the alert rules).
 *
 * Signatures chosen where the design left them open: the body is `{ reason, version, value }`; the audit row is `settings.<section with
 * underscores>.changed`, target type `settings`, target id the section key, `details { before, after, version }` where `version` is the NEW
 * version and `before` and `after` hold only the changed fields without secrets.
 */
import { SETTINGS_AUDIT_TARGET_TYPE, decideEdit, settingsAuditAction, type SettingsLinkedTo, type SettingsSectionKey } from './settings-registry';
import { checkVersion } from './settings-concurrency';
import { diffSettings, hasChanges, settingsAuditDetails, type SettingsDiff } from './settings-diff';
import { effectiveValues, isStoredSectionKey, mergeSection, settingsPatchBodySchema, type SettingsIssue, type SettingsValues, type StoredSectionKey } from './settings-schemas';

type Permissions = ReadonlySet<string> | readonly string[];

/** What the service read: the stored row of the section, or null when none exists yet (version 0). */
export interface StoredSettingsRow {
  values: SettingsValues;
  version: number;
}

export interface PatchAudit {
  action: string;
  targetType: typeof SETTINGS_AUDIT_TARGET_TYPE;
  targetId: SettingsSectionKey;
  reason: string;
  details: { before: SettingsValues; after: SettingsValues; version: number; hiddenFields?: string[] };
}

export interface PatchPlan {
  ok: true;
  section: StoredSectionKey;
  /** The values the person saw (defaults under the stored values). */
  before: SettingsValues;
  /** The complete values to store. */
  after: SettingsValues;
  diff: SettingsDiff;
  fromVersion: number;
  nextVersion: number;
  requiresStepUp: boolean;
  audit: PatchAudit;
}

export type PatchRefusal =
  | { ok: false; status: 404; code: 'not_found'; message: string }
  | { ok: false; status: 403; code: 'view_only'; message: string }
  | { ok: false; status: 409; code: 'edit_in_module'; message: string; linkedTo: SettingsLinkedTo }
  | { ok: false; status: 409; code: 'read_only_section'; message: string }
  | { ok: false; status: 409; code: 'version_conflict'; message: string; currentVersion: number; currentValues: SettingsValues }
  | { ok: false; status: 400; code: 'validation_failed'; message: string; issues: SettingsIssue[] }
  | { ok: false; status: 400; code: 'nothing_changed'; message: string };

export type PatchDecision = PatchPlan | PatchRefusal;

export function planSettingsPatch(input: { permissions: Permissions; section: string; body: unknown; stored: StoredSettingsRow | null }): PatchDecision {
  const edit = decideEdit(input.permissions, input.section);
  if (!edit.ok) {
    if (edit.status === 404) return { ok: false, status: 404, code: 'not_found', message: 'Settings section not found' };
    return edit;
  }
  const key = edit.section.key;
  if (!isStoredSectionKey(key)) return { ok: false, status: 409, code: 'read_only_section', message: 'This section cannot be changed here.' };

  const body = settingsPatchBodySchema.safeParse(input.body);
  if (!body.success) {
    const issues: SettingsIssue[] = body.error.issues.flatMap((i): SettingsIssue[] => {
      if (i.code === 'unrecognized_keys') return i.keys.map((k) => ({ path: k, code: 'unknown_key' as const, message: 'This property does not exist' }));
      return [{ path: i.path.map(String).join('.'), code: 'invalid' as const, message: i.message }];
    });
    return { ok: false, status: 400, code: 'validation_failed', message: 'The request is not valid', issues };
  }

  const storedVersion = input.stored?.version ?? 0;
  const before = effectiveValues(key, input.stored?.values);
  const version = checkVersion(body.data.version, storedVersion);
  if (!version.ok) return { ok: false, status: 409, code: 'version_conflict', message: version.message, currentVersion: version.currentVersion, currentValues: before };

  const merged = mergeSection(key, before, body.data.value);
  if (!merged.ok) return { ok: false, status: 400, code: 'validation_failed', message: 'The request is not valid', issues: merged.issues };

  const diff = diffSettings(before, merged.values);
  if (!hasChanges(diff)) return { ok: false, status: 400, code: 'nothing_changed', message: 'Nothing was changed' };

  return {
    ok: true,
    section: key,
    before,
    after: merged.values,
    diff,
    fromVersion: storedVersion,
    nextVersion: version.next,
    requiresStepUp: edit.requiresStepUp,
    audit: {
      action: settingsAuditAction(key),
      targetType: SETTINGS_AUDIT_TARGET_TYPE,
      targetId: key,
      reason: body.data.reason,
      details: settingsAuditDetails(diff, version.next),
    },
  };
}
