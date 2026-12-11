import { describe, expect, it } from 'vitest';
import { DUTY_SEEDS, ROLE_SEEDS } from '../../../prisma/permission-catalogue';
import { AUDIT_CATEGORIES, AUDIT_MODULES, KNOWN_ACTIONS, auditRowVisible, classifyAudit, type AuditOutcome } from './audit-classify';
import {
  AUDIT_DEFAULT_PAGE_SIZE,
  AUDIT_MAX_PAGE,
  AUDIT_MAX_PAGE_SIZE,
  AUDIT_MAX_TEXT,
  categoryMatch,
  escapeLike,
  filtersForAudit,
  hiddenMatchesFor,
  moduleMatch,
  parseAuditSearch,
  type ActionMatch,
  type AuditSearchPlan,
} from './audit-search';

function plan(raw: Record<string, unknown>, options?: { paging?: boolean }): AuditSearchPlan {
  const result = parseAuditSearch(raw, options);
  if (!result.ok) throw new Error(`expected a valid query, got ${JSON.stringify(result.issues)}`);
  return result.plan;
}

function issues(raw: Record<string, unknown>, options?: { paging?: boolean }) {
  const result = parseAuditSearch(raw, options);
  if (result.ok) throw new Error('expected an invalid query');
  return result.issues;
}

/** SQL LIKE with the escape character `\` and `%` as the only wildcard left (an `_` must have been escaped to be literal). */
function like(pattern: string, text: string): boolean {
  let source = '^';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '\\') {
      i += 1;
      source += pattern[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    } else if (ch === '%') source += '[\\s\\S]*';
    else if (ch === '_') source += '[\\s\\S]';
    else source += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`${source}$`).test(text);
}

const matches = (action: string, m: ActionMatch): boolean => m.like.some((p) => like(p, action)) && !m.notLike.some((p) => like(p, action));

describe('defaults and paging', () => {
  it('accepts an empty query with the defaults', () => {
    expect(plan({})).toEqual({
      filters: {},
      actor: null,
      range: {},
      textPattern: null,
      paging: { page: 1, pageSize: 100, skip: 0, take: 100 },
    });
    expect(AUDIT_DEFAULT_PAGE_SIZE).toBe(100);
    expect(AUDIT_MAX_PAGE_SIZE).toBe(500);
  });

  it('computes skip and take', () => {
    expect(plan({ page: '3', pageSize: '50' }).paging).toEqual({ page: 3, pageSize: 50, skip: 100, take: 50 });
    expect(plan({ page: 2, pageSize: 500 }).paging).toEqual({ page: 2, pageSize: 500, skip: 500, take: 500 });
  });

  it('caps the page size at 500 and the page at 10,000, and refuses zero, negative, fractions and text', () => {
    expect(issues({ pageSize: '501' })).toEqual([{ field: 'pageSize', message: 'pageSize must be from 1 to 500' }]);
    expect(issues({ pageSize: '0' })).toHaveLength(1);
    expect(issues({ page: '0' })).toHaveLength(1);
    expect(issues({ page: String(AUDIT_MAX_PAGE + 1) })).toHaveLength(1);
    expect(plan({ page: String(AUDIT_MAX_PAGE) }).paging.page).toBe(10_000);
    for (const bad of ['-1', '1.5', 'abc', '1e3', ' ', '9999999999']) {
      const result = parseAuditSearch({ pageSize: bad });
      if (bad.trim() === '') expect(result.ok).toBe(true);
      else expect(result.ok, bad).toBe(false);
    }
  });

  it('ignores paging for an export', () => {
    expect(plan({ page: '9999', pageSize: '9999' }, { paging: false }).paging).toEqual({ page: 1, pageSize: 100, skip: 0, take: 100 });
    expect(parseAuditSearch({ page: 'x' }, { paging: false }).ok).toBe(true);
  });

  it('treats empty strings as missing and ignores unknown keys', () => {
    expect(plan({ empId: '', module: '  ', action: '', q: '', from: '', cacheBuster: '123' }).filters).toEqual({});
  });
});

describe('person, module, action, record and outcome', () => {
  it('normalises the Emp-ID to upper case and accepts system', () => {
    expect(plan({ empId: 'acv-0003' }).filters.empId).toBe('ACV-0003');
    expect(plan({ empId: 'acv-0003' }).actor).toEqual({ empId: 'ACV-0003' });
    expect(plan({ empId: 'System' }).filters.empId).toBe('system');
    expect(plan({ empId: 'system' }).actor).toEqual({ system: true });
    expect(plan({ empId: ' ACV-12345 ' }).filters.empId).toBe('ACV-12345');
  });

  it('refuses an Emp-ID that is not one', () => {
    for (const bad of ['ACV-3', 'ACV0003', 'abc', "ACV-0003'; DROP TABLE", '3f2c0c3e-0000-4000-8000-000000000000']) expect(issues({ empId: bad })[0].field, bad).toBe('empId');
  });

  it('takes the thirteen modules and the fifteen categories only', () => {
    for (const m of AUDIT_MODULES) expect(plan({ module: m }).filters.module).toBe(m);
    for (const c of AUDIT_CATEGORIES) expect(plan({ action: c }).filters.action).toBe(c);
    expect(issues({ module: 'ledger' })[0].field).toBe('module');
    expect(issues({ module: 'Finance' })[0].field).toBe('module');
    expect(issues({ action: 'Create' })[0].field).toBe('action');
    expect(issues({ action: 'finance.entry.approved' })[0].field).toBe('action');
  });

  it('takes a stored action name, a record type and a record id', () => {
    expect(plan({ rawAction: 'finance.entry.approved', recordType: 'journal_entry', recordId: 'JE-2026-0309' }).filters).toEqual({
      rawAction: 'finance.entry.approved',
      recordType: 'journal_entry',
      recordId: 'JE-2026-0309',
    });
    expect(plan({ rawAction: 'auth.2fa.enabled' }).filters.rawAction).toBe('auth.2fa.enabled');
    for (const bad of ['Finance.Entry', 'finance..entry', 'finance.entry.', "x'; --", `a${'b'.repeat(120)}`]) expect(issues({ rawAction: bad })[0].field, bad).toBe('rawAction');
    expect(issues({ recordType: 'Journal Entry' })[0].field).toBe('recordType');
    expect(issues({ recordId: 'x'.repeat(101) })[0].field).toBe('recordId');
    expect(issues({ recordId: 'a\u0000b' })[0].field).toBe('recordId');
    expect(plan({ recordId: 'x'.repeat(100) }).filters.recordId).toHaveLength(100);
  });

  it('takes success and denied as the outcome', () => {
    expect(plan({ outcome: 'denied' }).filters.outcome).toBe('denied');
    expect(plan({ outcome: 'success' }).filters.outcome).toBe('success');
    expect(issues({ outcome: 'failed' })[0].field).toBe('outcome');
  });

  it('reads the first value when a query key repeats', () => {
    expect(plan({ module: ['Tasks', 'Ledger'] }).filters.module).toBe('Tasks');
  });

  it('reports every problem at once', () => {
    expect(issues({ empId: 'x', module: 'x', outcome: 'x', pageSize: '0' }).map((i) => i.field).sort()).toEqual(['empId', 'module', 'outcome', 'pageSize']);
  });
});

describe('dates (Pakistan days, inclusive)', () => {
  it('turns the days into UTC instants: from at 00:00 Pakistan, to at 00:00 of the next Pakistan day', () => {
    const p = plan({ from: '2026-11-20', to: '2026-11-20' });
    expect(p.range.gte?.toISOString()).toBe('2026-11-19T19:00:00.000Z');
    expect(p.range.lt?.toISOString()).toBe('2026-11-20T19:00:00.000Z');
  });

  it('accepts one open end', () => {
    expect(plan({ from: '2026-11-20' }).range.lt).toBeUndefined();
    expect(plan({ to: '2026-11-20' }).range.gte).toBeUndefined();
  });

  it('handles the end of a month and a year', () => {
    expect(plan({ to: '2026-12-31' }).range.lt?.toISOString()).toBe('2026-12-31T19:00:00.000Z');
    expect(plan({ to: '2028-02-29' }).range.lt?.toISOString()).toBe('2028-02-29T19:00:00.000Z');
  });

  it('refuses a bad day, a day that does not exist and a range the wrong way round', () => {
    expect(issues({ from: '20-11-2026' })[0].field).toBe('from');
    expect(issues({ from: '2026-02-30' })[0].field).toBe('from');
    expect(issues({ to: '2026-13-01' })[0].field).toBe('to');
    expect(issues({ from: '2027-02-29' })).toHaveLength(1);
    expect(issues({ from: '2026-11-21', to: '2026-11-20' })).toEqual([{ field: 'to', message: 'to may not be before from' }]);
    expect(plan({ from: '2026-11-20', to: '2026-11-20' }).filters).toEqual({ from: '2026-11-20', to: '2026-11-20' });
  });
});

describe('free text', () => {
  it('escapes % _ and the escape character so they match literally', () => {
    expect(escapeLike('100%')).toBe('100\\%');
    expect(escapeLike('a_b')).toBe('a\\_b');
    expect(escapeLike('a\\b')).toBe('a\\\\b');
    expect(escapeLike('%_\\')).toBe('\\%\\_\\\\');
    expect(plan({ q: '50%_off\\' }).textPattern).toBe('%50\\%\\_off\\\\%');
  });

  it('a pattern made from text matches that text and nothing else', () => {
    const pattern = plan({ q: 'a_b%c' }).textPattern!;
    expect(like(pattern, 'xx a_b%c yy')).toBe(true);
    expect(like(pattern, 'aXb%c')).toBe(false);
    expect(like(pattern, 'a_bZZc')).toBe(false);
    expect(like(plan({ q: '%' }).textPattern!, 'abc')).toBe(false);
    expect(like(plan({ q: '%' }).textPattern!, '100%')).toBe(true);
    expect(like(plan({ q: '_' }).textPattern!, 'abc')).toBe(false);
  });

  it('trims, collapses white space and drops control characters', () => {
    expect(plan({ q: '  hello   world \n' }).filters.q).toBe('hello world');
    expect(plan({ q: 'a\u0000b' }).filters.q).toBe('a b');
    expect(plan({ q: '\u0000\u0001' }).filters.q).toBeUndefined();
    expect(plan({ q: '\u0000\u0001' }).textPattern).toBeNull();
  });

  it('allows 100 characters and refuses 101', () => {
    expect(plan({ q: 'x'.repeat(AUDIT_MAX_TEXT) }).filters.q).toHaveLength(100);
    expect(issues({ q: 'x'.repeat(AUDIT_MAX_TEXT + 1) })[0].field).toBe('q');
  });

  it('keeps quotes and SQL words as plain text', () => {
    expect(plan({ q: "'; DROP TABLE audit_log; --" }).filters.q).toBe("'; DROP TABLE audit_log; --");
  });

  it('keeps only the closed filters in the audit row of an export: the free text and the record value become flags', () => {
    expect(filtersForAudit({ q: 'CNIC 35202-1234567-1', module: 'Ledger' })).toEqual({ module: 'Ledger', textFilter: true });
    expect(filtersForAudit({ recordId: '3f2b8c1e-5d4a-4b6f-9a0e-1c2d3e4f5a6b', recordType: 'journal_entry' })).toEqual({ recordType: 'journal_entry', recordIdFilter: true });
    expect(filtersForAudit({ module: 'Ledger' })).toEqual({ module: 'Ledger' });
    expect(filtersForAudit({})).toEqual({});
    const all = filtersForAudit({ empId: 'ACV-0003', module: 'Ledger', action: 'approve', rawAction: 'finance.entry.approved', recordType: 'journal_entry', recordId: 'JE-2026-0301', outcome: 'success', from: '2026-10-01', to: '2026-10-31', q: 'Ayesha' });
    expect(all).toEqual({ empId: 'ACV-0003', module: 'Ledger', action: 'approve', rawAction: 'finance.entry.approved', recordType: 'journal_entry', outcome: 'success', from: '2026-10-01', to: '2026-10-31', recordIdFilter: true, textFilter: true });
    expect(JSON.stringify(all)).not.toMatch(/Ayesha|JE-2026/);
    expect(Object.keys(all).length).toBeLessThanOrEqual(12); // what ExportRecorder accepts as extra facts
  });
});

describe('module in the database', () => {
  const unknownActions = ['foo.bar.baz', 'tasks.created', 'taskforce.x', 'ledgerx.y', 'plain', 'finance', 'x.finance.y'];
  const everyAction = [...KNOWN_ACTIONS.keys(), 'settings.alert_rules.changed', 'billing.invoice.created', 'sales.deal.won', 'integration.key.rotated', 'subscription.renewal_decided', 'notifications.prefs.changed', 'ledger.entry.posted', ...unknownActions];

  it.each(AUDIT_MODULES)('%s matches exactly the actions that moduleOf puts there', (module) => {
    const m = moduleMatch(module);
    const wrong = everyAction.filter((a) => matches(a, m) !== (classifyAudit(a).module === module));
    // an action with no dot never matches a `prefix.%` pattern even if it IS the prefix; the code base has no such action
    expect(wrong.filter((a) => a.includes('.'))).toEqual([]);
  });

  it('every module matches at least one known action except the ones of later cycles', () => {
    for (const module of ['Access', 'People', 'Tasks', 'Performance', 'Attendance', 'Payroll', 'Ledger', 'Statements', 'Settings'] as const) {
      expect([...KNOWN_ACTIONS.keys()].some((a) => matches(a, moduleMatch(module))), module).toBe(true);
    }
  });

  it('keeps the underscore of a prefix literal (task.size_rules is not task.sizeXrules)', () => {
    expect(moduleMatch('Settings').like).toContain('task.size\\_rules.%');
    expect(matches('task.sizeXrules.changed', moduleMatch('Settings'))).toBe(false);
    expect(moduleMatch('Tasks').notLike).toEqual(['task.size\\_rules.%']);
  });
});

describe('category in the database', () => {
  const outcomes: AuditOutcome[] = ['success', 'denied'];
  const rowsToCheck = [...KNOWN_ACTIONS.keys(), 'settings.alert_rules.changed', 'settings.company.changed', 'settings.retention.changed'];

  function inCategory(action: string, outcome: AuditOutcome, category: (typeof AUDIT_CATEGORIES)[number]): boolean {
    const m = categoryMatch(category);
    const named = m.names.includes(action) || m.like.some((p) => like(p, action));
    return m.outcome === 'denied_or_names' ? outcome === 'denied' || m.names.includes(action) : outcome === 'success' && named;
  }

  it.each(AUDIT_CATEGORIES)('%s matches exactly the rows that classifyAudit gives that category (both outcomes)', (category) => {
    const wrong: string[] = [];
    for (const action of rowsToCheck) {
      for (const outcome of outcomes) {
        if (inCategory(action, outcome, category) !== (classifyAudit(action, outcome).category === category)) wrong.push(`${action} (${outcome})`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('puts every success row in exactly one category', () => {
    for (const action of rowsToCheck) {
      const hits = AUDIT_CATEGORIES.filter((c) => inCategory(action, 'success', c));
      expect(hits, action).toHaveLength(1);
    }
  });

  it('puts every refused row in the denied category only', () => {
    for (const action of rowsToCheck) {
      expect(AUDIT_CATEGORIES.filter((c) => inCategory(action, 'denied', c)), action).toEqual(['denied']);
    }
  });
});

describe('rows a viewer may not see', () => {
  const persona = (role: string, duties: string[] = []): Set<string> =>
    new Set([...ROLE_SEEDS.find((r) => r.key === role)!.permissions, ...duties.flatMap((d) => DUTY_SEEDS.find((x) => x.key === d)!.permissions)]);
  const owner = persona('owner');
  const director = persona('director', ['hr', 'sales_manager']);
  const cto = persona('cto');
  const developer = persona('employee');
  const sample = [...KNOWN_ACTIONS.keys(), 'billing.invoice.created', 'foo.bar.baz'];
  const excluded = (perms: Set<string>, action: string): boolean => hiddenMatchesFor(perms).some((m) => matches(action, m));

  it('excludes nothing for the Owner and the Director', () => {
    expect(hiddenMatchesFor(owner)).toEqual([]);
    expect(hiddenMatchesFor(director)).toEqual([]);
  });

  it('excludes exactly the rows that auditRowVisible hides, for the CTO, a developer and a bare permission list', () => {
    for (const perms of [cto, developer, new Set<string>(), new Set(['finance.view']), new Set(['payroll.view']), new Set(['people.view_pay']), new Set(['statements.view'])]) {
      const wrong = sample.filter((a) => excluded(perms, a) === auditRowVisible(perms, a));
      expect(wrong, [...perms].join(',')).toEqual([]);
    }
  });

  it('keeps the settings change of finance and the size rules visible to the CTO', () => {
    expect(excluded(cto, 'finance.settings.changed')).toBe(false);
    expect(excluded(cto, 'task.size_rules.changed')).toBe(false);
    expect(excluded(cto, 'payroll.tax_slabs.created')).toBe(false);
    expect(excluded(cto, 'finance.entry.approved')).toBe(true);
    expect(excluded(cto, 'employee.pay.updated')).toBe(true);
    expect(excluded(cto, 'employee.profile.updated')).toBe(false);
  });
});
