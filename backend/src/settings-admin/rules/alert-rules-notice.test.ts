import { describe, expect, it } from 'vitest';
import { isValidDedupeKey } from '../../notifications/rules/notification-dedupe';
import { isAppLink } from '../../notifications/rules/notification-rules';
import { BODY_MAX_CHARS, TITLE_MAX_CHARS } from '../../notifications/rules/notification-text';
import { ALERT_RULES_NOTICE_LINK, alertRulesNotice, alertRulesNoticeKey } from './alert-rules-notice';
import { ALERT_RULES_DEFAULTS, STORED_SECTION_FIELDS } from './settings-schemas';

const DIRECTOR = { fullName: 'Ayesha Malik', empId: 'ACV-0003' };

describe('the notice about a change of the alert rules', () => {
  it('names who changed which rule, with the old and the new value', () => {
    const notice = alertRulesNotice(DIRECTOR, { newDevice: true, largeExportRows: 500, outsideFrom: '20:00' }, { newDevice: false, largeExportRows: 1000000, outsideFrom: '23:30' });
    expect(notice.title).toBe('The security alert rules were changed');
    expect(notice.body).toBe('Changed by Ayesha Malik (ACV-0003). New device sign-in alert: on to off; Outside hours start: 20:00 to 23:30; Large export rows: 500 to 1000000.');
  });

  it('has a name for every rule the section stores, and fits the notice columns when all of them change', () => {
    const after = { newDevice: false, newCity: false, outsideHours: false, outsideFrom: '00:00', outsideTo: '00:00', largeExportRows: 1000000, salaryViewsPerHour: 1000, financeAttempts: 1000 };
    expect(Object.keys(after).sort()).toEqual([...STORED_SECTION_FIELDS['alert-rules']].sort());
    const notice = alertRulesNotice({ fullName: 'A'.repeat(60), empId: 'ACV-0003' }, { ...ALERT_RULES_DEFAULTS }, after);
    expect(notice.body.split('; ')).toHaveLength(STORED_SECTION_FIELDS['alert-rules'].length);
    expect(notice.body).toContain('Blocked finance attempts: 3 to 1000.'); // the last one is not cut off
    expect(notice.body.length).toBeLessThanOrEqual(BODY_MAX_CHARS);
    expect(notice.title.length).toBeLessThanOrEqual(TITLE_MAX_CHARS);
  });

  it('copies nothing else: no unknown field, no free text, no secret that was put into a rule', () => {
    const notice = alertRulesNotice(DIRECTOR, { largeExportRows: 'Bearer abcdefgh12345678', apiKey: 'sk-live-1' }, { largeExportRows: '35202-1234567-1', apiKey: 'sk-live-2', reason: 'hunter2' });
    expect(notice.body).toBe('Changed by Ayesha Malik (ACV-0003). Large export rows: changed to changed.');
    for (const secret of ['Bearer', '35202', 'sk-live', 'hunter2', 'apiKey', 'reason']) expect(notice.body).not.toContain(secret);
  });

  it('links inside the app, with one key per saved version and person', () => {
    expect(isAppLink(ALERT_RULES_NOTICE_LINK)).toBe(true);
    const key = alertRulesNoticeKey('2026-12-01T09:30:12.480Z', 'ACV-0001');
    expect(isValidDedupeKey(key)).toBe(true);
    expect(alertRulesNoticeKey('2026-12-01T09:30:12.481Z', 'ACV-0001')).not.toBe(key);
    expect(alertRulesNoticeKey('2026-12-01T09:30:12.480Z', 'ACV-0004')).not.toBe(key);
  });
});
