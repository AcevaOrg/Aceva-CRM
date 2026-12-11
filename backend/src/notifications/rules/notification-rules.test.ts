import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ESSENTIAL_NOTIFICATION_TYPES, isEssentialNotificationType, notificationTypeSchema } from '@aceva/contracts';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  HELD_FOR_SUMMARY_NOTE,
  NOTIFICATION_TYPES,
  NOTIFICATION_TYPE_LABELS,
  TURNED_OFF_NOTE,
  emailDecision,
  isAppLink,
  isNotificationType,
  sentByNote,
  type EmailDecisionInput,
  type SentElsewhere,
} from './notification-rules';

/** The screens' own list (frontend/src/features/system/types.ts), compiled in memory like the permission sync test does. */
function loadFrontendTypes(): { ESSENTIAL_TYPES: string[] } {
  const file = resolve(process.cwd(), '../frontend/src/features/system/types.ts');
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const module = { exports: {} as Record<string, unknown> };
  const noImports = (name: string): never => {
    throw new Error(`frontend/src/features/system/types.ts must not import runtime code (it imports ${name})`);
  };
  new Function('module', 'exports', 'require', outputText)(module, module.exports, noImports);
  return module.exports as unknown as { ESSENTIAL_TYPES: string[] };
}

const frontend = loadFrontendTypes();

// The screen's full type list and its filter groups are compared with the contract in packages/contracts/src/notifications.test.ts.
describe('the notification types', () => {
  it('are the types of the contract: no second list, none twice', () => {
    expect([...NOTIFICATION_TYPES]).toEqual([...notificationTypeSchema.options]);
    expect(new Set(NOTIFICATION_TYPES).size).toBe(NOTIFICATION_TYPES.length);
  });

  it('have exactly the essential types of the screens: the approvals and the security alerts', () => {
    expect([...ESSENTIAL_NOTIFICATION_TYPES].sort()).toEqual([...frontend.ESSENTIAL_TYPES].sort());
    expect([...ESSENTIAL_NOTIFICATION_TYPES].sort()).toEqual(['approval_waiting', 'extension_requested', 'leave_requested', 'payroll_ready', 'security_alert']);
    expect(isEssentialNotificationType('payslip_available')).toBe(false);
    expect(isEssentialNotificationType('task_assigned')).toBe(false);
    expect(isEssentialNotificationType('daily_summary')).toBe(false);
    expect(isEssentialNotificationType('security_alert')).toBe(true);
  });

  it('each have a label, and there is no label without a type', () => {
    expect(Object.keys(NOTIFICATION_TYPE_LABELS).sort()).toEqual([...NOTIFICATION_TYPES].sort());
    for (const type of NOTIFICATION_TYPES) expect(NOTIFICATION_TYPE_LABELS[type].length, type).toBeGreaterThan(0);
  });

  it('are recognised by isNotificationType', () => {
    expect(isNotificationType('task_assigned')).toBe(true);
    expect(isNotificationType('daily_summary')).toBe(true);
    expect(isNotificationType('task_assigned ')).toBe(false);
    expect(isNotificationType('nope')).toBe(false);
    expect(isNotificationType(42)).toBe(false);
    expect(isNotificationType(null)).toBe(false);
  });
});

describe('emailDecision: what happens to the email of a new notice', () => {
  const base: EmailDecisionInput = { essential: false, turnedOff: false, mayWait: false, summaryReader: false };
  const SENDERS: SentElsewhere[] = ['tasks.mail', 'performance.mail', 'activity.alert-mail', 'scorecard.monthly'];

  it('waits to be sent when nothing holds it back (every caller that passes neither flag)', () => {
    expect(emailDecision(base)).toEqual({ status: 'pending', note: null });
    expect(emailDecision({ ...base, essential: true })).toEqual({ status: 'pending', note: null });
    // a summary reader's notice that may NOT wait (billing, chat, meetings, announcements, sales, integrations) is mailed at once
    expect(emailDecision({ ...base, summaryReader: true })).toEqual({ status: 'pending', note: null });
  });

  it('is "turned_off" for a non-essential type the person switched off, whatever else is true', () => {
    expect(emailDecision({ ...base, turnedOff: true })).toEqual({ status: 'skipped', note: TURNED_OFF_NOTE });
    expect(emailDecision({ ...base, turnedOff: true, mayWait: true, summaryReader: true, sentElsewhere: 'tasks.mail' })).toEqual({ status: 'skipped', note: 'turned_off' });
  });

  it('waits for the daily summary only when it may wait AND the person reads the summary', () => {
    expect(emailDecision({ ...base, mayWait: true, summaryReader: true })).toEqual({ status: 'skipped', note: HELD_FOR_SUMMARY_NOTE });
    expect(HELD_FOR_SUMMARY_NOTE).toBe('daily_summary');
    expect(emailDecision({ ...base, mayWait: true, summaryReader: false })).toEqual({ status: 'pending', note: null }); // not a manager, or the summary off
    expect(emailDecision({ ...base, mayWait: false, summaryReader: true })).toEqual({ status: 'pending', note: null });
    // the summary comes before "another mailer sends it": the older mailer holds back too, and the summary counts the notice
    expect(emailDecision({ ...base, mayWait: true, summaryReader: true, sentElsewhere: 'performance.mail' })).toEqual({ status: 'skipped', note: 'daily_summary' });
  });

  it('is never sent twice: another mailer\'s notice is skipped and names the sender, essential or not', () => {
    for (const sender of SENDERS) {
      expect(sentByNote(sender)).toBe(`sent_by:${sender}`);
      expect(emailDecision({ ...base, sentElsewhere: sender }), sender).toEqual({ status: 'skipped', note: `sent_by:${sender}` });
      expect(emailDecision({ ...base, essential: true, sentElsewhere: sender }), sender).toEqual({ status: 'skipped', note: `sent_by:${sender}` });
      expect(emailDecision({ ...base, mayWait: true, summaryReader: false, sentElsewhere: sender }), sender).toEqual({ status: 'skipped', note: `sent_by:${sender}` });
    }
  });

  it('never holds back an essential notice for a choice of the person, whatever is stored', () => {
    const hostile: EmailDecisionInput = { essential: true, turnedOff: true, mayWait: true, summaryReader: true };
    expect(emailDecision(hostile)).toEqual({ status: 'pending', note: null });
  });

  it('covers every combination without a surprise', () => {
    const bools = [true, false];
    for (const essential of bools) {
      for (const turnedOff of bools) {
        for (const mayWait of bools) {
          for (const summaryReader of bools) {
            for (const sentElsewhere of [null, 'tasks.mail' as const]) {
              const expected = !essential && turnedOff ? 'turned_off' : !essential && mayWait && summaryReader ? 'daily_summary' : sentElsewhere ? 'sent_by:tasks.mail' : null;
              const decision = emailDecision({ essential, turnedOff, mayWait, summaryReader, sentElsewhere });
              expect(decision, `${essential} ${turnedOff} ${mayWait} ${summaryReader} ${sentElsewhere}`).toEqual({ status: expected === null ? 'pending' : 'skipped', note: expected });
            }
          }
        }
      }
    }
  });
});

describe('isAppLink', () => {
  it('accepts an app path', () => {
    for (const link of ['/', '/approvals', '/tasks/abc?tab=1', '/finance/ledger', '/activity?tab=alerts', '/settings?section=backups', '/a/b_c-d.e#top']) {
      expect(isAppLink(link), link).toBe(true);
    }
  });

  it('refuses anything that could leave the app or run code', () => {
    for (const link of [
      '//evil.example',
      '//evil.example/path',
      'https://evil.example',
      'http://x',
      'javascript:alert(1)',
      'data:text/html,x',
      '/\\evil.example',
      '/a/../b',
      '/..',
      '/a//b',
      '/a b',
      '/a"b',
      '/a<b',
      "/a'b",
      'approvals',
      '',
      ' /approvals',
      '/approvals\n',
      '/' + 'a'.repeat(250),
    ]) {
      expect(isAppLink(link), JSON.stringify(link)).toBe(false);
    }
    expect(isAppLink(null)).toBe(false);
    expect(isAppLink(undefined)).toBe(false);
    expect(isAppLink(42)).toBe(false);
  });
});
