import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as everything from './index';
import * as notifications from './notifications';
import {
  ESSENTIAL_NOTIFICATION_TYPES,
  NOTIFICATION_LINK_MAX,
  isEssentialNotificationType,
  markNotificationsReadSchema,
  notificationLinkSchema,
  notificationPrefsSchema,
  notificationTypeSchema,
  notificationUnreadCountViewSchema,
} from './notifications';

const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) => expect(schema.safeParse(value).success).toBe(true);
const bad = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) => expect(schema.safeParse(value).success).toBe(false);

const ID = '3f2b8c1e-5d4a-4b6f-9a0e-1c2d3e4f5a6b';
const ID2 = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const FIVE_LOCKED = ['approval_waiting', 'payroll_ready', 'leave_requested', 'extension_requested', 'security_alert'];

describe('notification types', () => {
  it('has each type once, and the daily summary type of Module 12 can be switched off', () => {
    const types = notificationTypeSchema.options;
    expect(new Set(types).size).toBe(types.length);
    ok(notificationTypeSchema, 'daily_summary');
    expect(isEssentialNotificationType('daily_summary')).toBe(false);
  });
  it('locks exactly the five essential types', () => {
    expect([...ESSENTIAL_NOTIFICATION_TYPES]).toEqual(FIVE_LOCKED);
    for (const t of notificationTypeSchema.options) expect(isEssentialNotificationType(t), t).toBe(FIVE_LOCKED.includes(t));
  });
  it('accepts only members of the list', () => {
    for (const t of notificationTypeSchema.options) ok(notificationTypeSchema, t);
    for (const v of ['task_created', 'Approval_waiting', '', 'approval-waiting', 'sms']) bad(notificationTypeSchema, v);
  });
});

describe('the mock the screens use (frontend/src/features/system/types.ts)', () => {
  const file = join(__dirname, '../../../frontend/src/features/system/types.ts');
  const run = existsSync(file) ? it : it.skip;
  const read = () => {
    const text = readFileSync(file, 'utf8');
    const union = /export type NotificationType =([^;]+);/.exec(text)?.[1] ?? '';
    const essential = /ESSENTIAL_TYPES: NotificationType\[\] = \[([^\]]+)\]/.exec(text)?.[1] ?? '';
    const groupBlock = /NOTIFICATION_GROUP[^=]*=\s*\{([^}]+)\}/.exec(text)?.[1] ?? '';
    return {
      types: [...union.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]!),
      essential: [...essential.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]!),
      groups: Object.fromEntries([...groupBlock.matchAll(/([a-z_]+):\s*"([a-z]+)"/g)].map((m) => [m[1]!, m[2]!])),
    };
  };
  run('lists the same types as the contract', () => {
    expect([...read().types].sort()).toEqual([...notificationTypeSchema.options].sort());
  });
  run('lists the same essential types', () => {
    expect(read().essential).toEqual([...ESSENTIAL_NOTIFICATION_TYPES]);
  });
  run('groups every type of the screen; approvals are four, mentions the two chat ones, the rest other', () => {
    const { types, groups } = read();
    expect(types.length).toBeGreaterThan(20);
    expect(Object.keys(groups).sort()).toEqual([...types].sort());
    const byGroup = (g: string) => Object.entries(groups).filter(([, v]) => v === g).map(([k]) => k).sort();
    expect(byGroup('approvals')).toEqual(['approval_waiting', 'extension_requested', 'leave_requested', 'payroll_ready']);
    expect(byGroup('mentions')).toEqual(['message_mention', 'message_reply']);
    expect(byGroup('other')).toHaveLength(types.length - 6);
  });
});

describe('notification link', () => {
  it('accepts a path inside the app', () => {
    for (const l of ['/approvals', '/tasks/3f2b8c1e', '/tasks/abc?tab=1', '/activity?tab=alerts', '/finance/ledger/JE-2026-0309', '/payroll/runs/x#top', '/a_b.c-d%20e&f=g', '/']) ok(notificationLinkSchema, l);
  });
  it('refuses another site, a scheme, a double slash, a backslash and anything outside the allowed characters', () => {
    for (const l of ['//evil.example', '//evil.example/x', 'https://x', 'http://localhost/a', 'javascript:alert(1)', 'data:text/html,x', '/\\evil.example', 'approvals', '', ' /approvals', '/a b', '/a<b', '/a"b', "/a'b", '/a\nb', '/a;b', '/a(b)', `/${'a'.repeat(NOTIFICATION_LINK_MAX)}`]) bad(notificationLinkSchema, l);
    ok(notificationLinkSchema, `/${'a'.repeat(NOTIFICATION_LINK_MAX - 1)}`);
    expect(NOTIFICATION_LINK_MAX).toBe(300);
  });
});

describe('notification unread count', () => {
  it('accepts the count and refuses bad numbers and extra fields', () => {
    ok(notificationUnreadCountViewSchema, { count: 0 });
    ok(notificationUnreadCountViewSchema, { count: 12 });
    bad(notificationUnreadCountViewSchema, { count: -1 });
    bad(notificationUnreadCountViewSchema, { count: 1.5 });
    bad(notificationUnreadCountViewSchema, { count: '1' });
    bad(notificationUnreadCountViewSchema, {});
    bad(notificationUnreadCountViewSchema, { count: 0, items: [] });
  });
});

describe('POST /notifications/read', () => {
  it('marks the given ids read', () => {
    expect(markNotificationsReadSchema.parse({ ids: [ID, ID2] })).toEqual({ ids: [ID, ID2] });
  });
  it('marks every notice read when no ids are sent', () => {
    expect(markNotificationsReadSchema.parse({})).toEqual({});
  });
  it('refuses an empty list (none or all would be unclear), more than 200 ids, a bad id and any other field', () => {
    bad(markNotificationsReadSchema, { ids: [] });
    bad(markNotificationsReadSchema, { ids: null });
    bad(markNotificationsReadSchema, { ids: ['x'] });
    bad(markNotificationsReadSchema, { ids: [ID, 7] });
    bad(markNotificationsReadSchema, { ids: 'all' });
    bad(markNotificationsReadSchema, { all: true });
    bad(markNotificationsReadSchema, { empId: 'ACV-0003' });
    const many = Array.from({ length: 200 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    ok(markNotificationsReadSchema, { ids: many });
    bad(markNotificationsReadSchema, { ids: [...many, ID] });
  });
});

describe('PATCH /notifications/prefs (replaces the switches: both fields are sent)', () => {
  it('accepts the switches and the daily summary together', () => {
    ok(notificationPrefsSchema, { email: { task_assigned: false }, dailySummary: true });
    ok(notificationPrefsSchema, { email: {}, dailySummary: false });
    ok(notificationPrefsSchema, { email: { task_due_soon: false, announcement: true }, dailySummary: true });
  });
  it('refuses an unknown type, a non-boolean, null, a missing field and any other field', () => {
    bad(notificationPrefsSchema, { email: { sms: false }, dailySummary: true });
    bad(notificationPrefsSchema, { email: { task_assigned: 0 }, dailySummary: true });
    bad(notificationPrefsSchema, { email: null, dailySummary: true });
    bad(notificationPrefsSchema, { email: {}, dailySummary: 'false' });
    bad(notificationPrefsSchema, { email: {} });
    bad(notificationPrefsSchema, { dailySummary: true });
    bad(notificationPrefsSchema, {});
    bad(notificationPrefsSchema, { email: {}, dailySummary: false, essential: [] });
    bad(notificationPrefsSchema, { email: {}, dailySummary: false, empId: 'ACV-0003' });
  });
  it('does not let a prototype key through', () => {
    const parsed = notificationPrefsSchema.parse(JSON.parse('{"email":{"__proto__":false},"dailySummary":true}'));
    expect(Object.getOwnPropertyNames(parsed.email)).toEqual([]);
    expect(Object.getPrototypeOf(parsed.email)).toBe(Object.prototype);
    bad(notificationPrefsSchema, JSON.parse('{"email":{},"dailySummary":true,"__proto__":{"x":1}}'));
  });
});

// ----------------------------------------------------------------------------------------------------------------- no clashes

/** Every name a contracts file exports, types and interfaces included (those do not exist at run time, so the source is read). */
function exportedNames(text: string): string[] {
  const names = new Set<string>();
  for (const m of text.matchAll(/^export\s+(?:declare\s+)?(?:async\s+)?(?:abstract\s+)?(?:const|let|var|function|class|enum|interface|type)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]!);
  for (const m of text.matchAll(/^export\s+(?:type\s+)?\{([^}]*)\}/gm)) {
    for (const part of m[1]!.split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (name) names.add(name);
    }
  }
  return [...names];
}

describe('no name clashes with the other contracts files', () => {
  const dir = __dirname;
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'index.ts');
  const own = exportedNames(readFileSync(join(dir, 'notifications.ts'), 'utf8'));

  it('reads this file and the others', () => {
    expect(files).toEqual(expect.arrayContaining(['notifications.ts', 'audit.ts', 'events.ts', 'approvals.ts', 'shared.ts']));
    expect(own.length).toBeGreaterThan(12);
    expect(own).toContain('NotificationView'); // a type: found only because the source is read
    expect(own).toContain('notificationViewSchema');
  });
  it('notifications.ts exports no name that another contracts file exports', () => {
    const clashes: string[] = [];
    for (const file of files.filter((f) => f !== 'notifications.ts')) {
      const others = new Set(exportedNames(readFileSync(join(dir, file), 'utf8')));
      for (const name of own) if (others.has(name)) clashes.push(`${name} (also in ${file})`);
    }
    expect(clashes).toEqual([]);
  });
  it('reaches the website and the server through index.ts: every run-time name is the same object there', () => {
    const all = everything as Record<string, unknown>;
    const values = Object.keys(notifications);
    expect(values.length).toBeGreaterThan(8);
    for (const name of values) expect(all[name], name).toBe((notifications as Record<string, unknown>)[name]);
  });
  it('index.ts has the one export line for notifications', () => {
    const index = readFileSync(join(dir, 'index.ts'), 'utf8');
    expect(index.match(/export \* from '\.\/notifications';/g)).toHaveLength(1);
  });
});
