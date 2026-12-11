/**
 * The notice that tells the Owner and the CTO that the alert rules were changed (security review, 1 December 2026). Pure: no Nest, no
 * Prisma, no database.
 *
 * The alert rules decide what those two are warned about, and the Director who changes them is also watched by them. So the change is not
 * left to the audit log alone: it is a security alert (bell and email, nobody can switch it off) that names who made it and each rule
 * with its old and new value.
 *
 * No secrets: only the eight known rules are written out, and only as "on", "off", a whole number or a clock time. Anything else is
 * written as "changed". The reason the Director typed is free text, so it is NOT copied (it is in the audit log).
 */
import { bodyText, titleText } from '../../notifications/rules/notification-text';
import type { SettingsValues } from './settings-schemas';

const RULE_NAMES: Readonly<Record<string, string>> = {
  newDevice: 'New device sign-in alert',
  newCity: 'New city sign-in alert',
  outsideHours: 'Outside working hours alert',
  outsideFrom: 'Outside hours start',
  outsideTo: 'Outside hours end',
  largeExportRows: 'Large export rows',
  salaryViewsPerHour: 'Salary views in one hour',
  financeAttempts: 'Blocked finance attempts',
};

export const ALERT_RULES_NOTICE_LINK = '/settings?section=alert-rules';

function shown(value: unknown): string {
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  if (typeof value === 'string' && /^\d{2}:\d{2}$/.test(value)) return value;
  return 'changed';
}

/** The title and body for a change; `before` and `after` hold only the changed fields (as the audit row does). */
export function alertRulesNotice(by: { fullName: string; empId: string }, before: SettingsValues, after: SettingsValues): { title: string; body: string } {
  const changes = Object.keys(RULE_NAMES)
    .filter((key) => Object.prototype.hasOwnProperty.call(after, key) || Object.prototype.hasOwnProperty.call(before, key))
    .map((key) => `${RULE_NAMES[key]}: ${shown(before[key])} to ${shown(after[key])}`);
  return {
    title: titleText('The security alert rules were changed'),
    body: bodyText(`Changed by ${by.fullName} (${by.empId}). ${changes.join('; ')}.`) ?? `Changed by ${by.empId}.`,
  };
}

/** One notice per saved version and person. */
export function alertRulesNoticeKey(version: string, empId: string): string {
  return `settings.alert_rules.changed:${version}:${empId}`;
}
