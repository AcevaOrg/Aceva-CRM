import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as audit from './audit';
import * as everything from './index';
import {
  AUDIT_CATEGORIES,
  AUDIT_CHANGE_VALUE_MAX,
  AUDIT_CHECK_TRIGGERS,
  AUDIT_DETAILS_MAX_BYTES,
  AUDIT_DETAILS_MAX_DEPTH,
  AUDIT_ERROR_CODES,
  AUDIT_EXPORT_MAX_ROWS,
  AUDIT_INTEGRITY_STATUSES,
  AUDIT_MAX_CHANGES,
  AUDIT_MODULES,
  AUDIT_OUTCOMES,
  AUDIT_PAGE_SIZE_DEFAULT,
  AUDIT_PAGE_SIZE_MAX,
  AUDIT_SECRET_KEY_PATTERN,
  AUDIT_SEARCH_MAX,
  AUDIT_SUMMARY_MAX,
  AUDIT_SYSTEM_ACTOR,
  auditActorSchema,
  auditCategorySchema,
  auditChangeViewSchema,
  auditCheckTriggerSchema,
  auditDetailViewSchema,
  auditExportQuerySchema,
  auditExportedDetailsSchema,
  auditFailureReasonSchema,
  auditFindSecretKey,
  auditHashSchema,
  auditIntegrityCheckViewSchema,
  auditIntegrityStatusSchema,
  auditIntegrityViewSchema,
  auditModuleSchema,
  auditOutcomeSchema,
  auditPageViewSchema,
  auditRawActionSchema,
  auditRecordViewSchema,
  auditSearchQuerySchema,
} from './audit';
import { AUDIT_CHAIN_FAILURE_REASONS } from './events';

const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) => expect(schema.safeParse(value).success).toBe(true);
const bad = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) => expect(schema.safeParse(value).success).toBe(false);
/** The paths of the problems a value has with a schema (empty when it is valid). */
function paths(schema: { safeParse: (v: unknown) => { success: boolean; error?: { issues: Array<{ path: PropertyKey[] }> } } }, value: unknown): string[] {
  const r = schema.safeParse(value);
  return r.success ? [] : (r.error?.issues ?? []).map((i) => i.path.join('.'));
}

const ID = '3f2b8c1e-5d4a-4b6f-9a0e-1c2d3e4f5a6b';
const ID2 = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const H1 = 'a1b2c3d4'.repeat(8);
const H2 = '0f1e2d3c'.repeat(8);

const record = {
  id: ID,
  seq: 1204,
  at: '2026-11-20T09:05:00.000Z',
  empId: 'ACV-0003',
  module: 'Ledger',
  action: 'approve',
  rawAction: 'finance.entry.approved',
  outcome: 'success',
  recordType: 'journal_entry',
  recordId: 'JE-2026-0309',
  summary: 'Approved entry JE-2026-0309',
  changes: [{ field: 'status', from: 'pending_approval', to: 'posted' }],
  reason: 'Checked against the bill',
  ip: '39.45.12.20',
  requestId: 'req_01HZ',
  hash: H1,
  prevHash: H2,
};
const minimal = { id: ID, seq: 1, at: '2026-11-20T09:05:00.000Z', empId: 'system', module: 'Other', action: 'edit', rawAction: 'audit.chain.enabled', outcome: 'success', recordType: 'audit', recordId: null, summary: 'Changed audit', hash: H2, prevHash: '0'.repeat(64) };
const unchained = { ...record, seq: null, hash: null, prevHash: null };
const denied = { ...record, empId: 'ACV-0011', module: 'Access', action: 'denied', rawAction: 'access.denied', outcome: 'denied', summary: 'Blocked an attempt', changes: undefined, reason: undefined };

describe('audit constants', () => {
  it('lists the 13 modules (the 12 of the screen plus Other)', () => {
    expect(AUDIT_MODULES).toEqual(['Access', 'People', 'Tasks', 'Performance', 'Attendance', 'Payroll', 'Ledger', 'Statements', 'Billing', 'Sales', 'Integrations', 'Settings', 'Other']);
  });
  it('lists the 14 categories of the screen plus denied', () => {
    expect(AUDIT_CATEGORIES).toHaveLength(15);
    expect(AUDIT_CATEGORIES.slice(0, 14)).toEqual(['create', 'edit', 'delete', 'approve', 'reject', 'post', 'reverse', 'export', 'permission_change', 'lock', 'unlock', 'close', 'reopen', 'reveal']);
    expect(AUDIT_CATEGORIES[14]).toBe('denied');
  });
  it('has the outcomes of the database enum', () => {
    expect(AUDIT_OUTCOMES).toEqual(['success', 'denied']);
  });
  it('uses the five failure reasons of the audit.integrity.checked event, no other', () => {
    expect(auditFailureReasonSchema.options).toEqual([...AUDIT_CHAIN_FAILURE_REASONS]);
    expect(auditFailureReasonSchema.options).toEqual(['hash_mismatch', 'prev_hash_mismatch', 'gap', 'truncated', 'anchor_mismatch']);
    expect(AUDIT_INTEGRITY_STATUSES).toEqual(['ok', 'broken', 'never_checked']);
    expect(AUDIT_CHECK_TRIGGERS).toEqual(['schedule', 'manual']);
  });
  it('holds the limits of the design', () => {
    expect(AUDIT_PAGE_SIZE_DEFAULT).toBe(100);
    expect(AUDIT_PAGE_SIZE_MAX).toBe(500);
    expect(AUDIT_EXPORT_MAX_ROWS).toBe(20_000);
    expect(AUDIT_ERROR_CODES).toEqual(['too_many_rows']);
    expect(AUDIT_SYSTEM_ACTOR).toBe('system');
  });
  it('accepts only members of each list', () => {
    for (const m of AUDIT_MODULES) ok(auditModuleSchema, m);
    for (const c of AUDIT_CATEGORIES) ok(auditCategorySchema, c);
    for (const o of AUDIT_OUTCOMES) ok(auditOutcomeSchema, o);
    for (const s of AUDIT_INTEGRITY_STATUSES) ok(auditIntegrityStatusSchema, s);
    for (const t of AUDIT_CHECK_TRIGGERS) ok(auditCheckTriggerSchema, t);
    for (const bogus of ['access', 'Finance', 'Audit', '', 'denied ']) bad(auditModuleSchema, bogus);
    for (const bogus of ['Create', 'remove', 'permission', '']) bad(auditCategorySchema, bogus);
    bad(auditOutcomeSchema, 'failed');
    bad(auditCheckTriggerSchema, 'cron');
  });
  it('knows who can be the actor of a row', () => {
    ok(auditActorSchema, 'ACV-0003');
    ok(auditActorSchema, 'system');
    for (const v of ['acv-0003', 'ACV-3', ID, 'System', 'root', '']) bad(auditActorSchema, v);
  });
  it('checks a hash is 64 lower-case hex characters', () => {
    ok(auditHashSchema, H1);
    for (const v of [H1.toUpperCase(), H1.slice(1), `${H1}0`, 'g'.repeat(64), '', ' '.concat(H1)]) bad(auditHashSchema, v);
  });
});

describe('GET /audit query', () => {
  it('has the design defaults: page 1, 100 rows', () => {
    const q = auditSearchQuerySchema.parse({});
    expect(q.page).toBe(1);
    expect(q.pageSize).toBe(100);
    expect(q.empId).toBeUndefined();
  });
  it('accepts every filter', () => {
    const q = auditSearchQuerySchema.parse({
      empId: 'ACV-0010',
      module: 'Ledger',
      action: 'approve',
      rawAction: 'finance.entry.approved',
      recordType: 'journal_entry',
      recordId: 'JE-2026-0309',
      outcome: 'success',
      from: '2026-11-01',
      to: '2026-11-20',
      q: 'rent',
      page: '2',
      pageSize: '50',
    });
    expect(q).toMatchObject({ empId: 'ACV-0010', module: 'Ledger', action: 'approve', from: '2026-11-01', to: '2026-11-20', q: 'rent', page: 2, pageSize: 50 });
  });
  it('treats blank and null values as not given', () => {
    const q = auditSearchQuerySchema.parse({ empId: '', module: '  ', action: '', outcome: '', from: '', to: '', q: '   ', recordId: '' });
    expect(q.empId).toBeUndefined();
    expect(q.module).toBeUndefined();
    expect(q.q).toBeUndefined();
    expect(q.from).toBeUndefined();
  });
  it('lets the actor be "system"', () => {
    expect(auditSearchQuerySchema.parse({ empId: 'system' }).empId).toBe('system');
  });
  it('refuses unknown modules, categories and outcomes (the "denied" category is allowed)', () => {
    bad(auditSearchQuerySchema, { module: 'Finance' });
    bad(auditSearchQuerySchema, { action: 'delete_all' });
    ok(auditSearchQuerySchema, { action: 'denied' });
    bad(auditSearchQuerySchema, { outcome: 'maybe' });
    bad(auditSearchQuerySchema, { empId: 'ACV-3' });
    bad(auditSearchQuerySchema, { empId: ID });
  });
  it('refuses bad days, and a range that ends before it starts', () => {
    bad(auditSearchQuerySchema, { from: '2026-13-01' });
    bad(auditSearchQuerySchema, { from: '2026-02-30' });
    bad(auditSearchQuerySchema, { to: '20-11-2026' });
    ok(auditSearchQuerySchema, { from: '2026-11-20', to: '2026-11-20' });
    expect(paths(auditSearchQuerySchema, { from: '2026-11-21', to: '2026-11-20' })).toEqual(['to']);
    ok(auditSearchQuerySchema, { from: '2026-11-21' });
    ok(auditSearchQuerySchema, { to: '2026-11-20' });
  });
  it('limits the page and the page size', () => {
    for (const page of [0, -1, 1.5, 'x']) bad(auditSearchQuerySchema, { page });
    ok(auditSearchQuerySchema, { pageSize: 500 });
    for (const pageSize of [0, 501, 1000, -5, 'many']) bad(auditSearchQuerySchema, { pageSize });
  });
  it('refuses a search text with markup, a path, a control character, or over 100 characters', () => {
    for (const q of ['<script>alert(1)</script>', 'a<b', 'a>b', '..', '../etc/passwd', 'a\\b', 'line\nbreak', 'nul\u0000', 'tab\tx', 'flip‮x', 'zero​width', 'x'.repeat(AUDIT_SEARCH_MAX + 1)]) bad(auditSearchQuerySchema, { q });
    ok(auditSearchQuerySchema, { q: 'x'.repeat(AUDIT_SEARCH_MAX) });
  });
  it('trims the search text and accepts quotes and SQL-looking text as plain text (it is only ever a bound parameter)', () => {
    expect(auditSearchQuerySchema.parse({ q: '  rent  ' }).q).toBe('rent');
    expect(auditSearchQuerySchema.parse({ q: "x' OR 1=1 --" }).q).toBe("x' OR 1=1 --");
    expect(auditSearchQuerySchema.parse({ q: '100%_done' }).q).toBe('100%_done');
  });
  it('checks the exact action and record fields', () => {
    for (const rawAction of ['Finance.Entry', 'finance entry', 'finance.entry;drop', '.x', 'a', 'x'.repeat(101), '<b>']) bad(auditSearchQuerySchema, { rawAction });
    ok(auditRawActionSchema, 'settings.alert_rules.changed');
    for (const recordType of ['journal/entry', 'a b', 'x'.repeat(61), '<x>']) bad(auditSearchQuerySchema, { recordType });
    for (const recordId of ['x'.repeat(121), '<b>', '..', 'a\nb']) bad(auditSearchQuerySchema, { recordId });
    ok(auditSearchQuerySchema, { recordId: 'Income statement · Oct 2026' });
  });
  it('strips unknown query keys', () => {
    expect(auditSearchQuerySchema.parse({ _t: '1' })).not.toHaveProperty('_t');
  });
});

describe('GET /audit/export query', () => {
  it('takes the same filters and no paging', () => {
    const q = auditExportQuerySchema.parse({ module: 'Payroll', from: '2026-11-01', to: '2026-11-30', q: 'run', page: '3', pageSize: '10' });
    expect(q).toMatchObject({ module: 'Payroll', from: '2026-11-01', to: '2026-11-30', q: 'run' });
    expect(q).not.toHaveProperty('page');
    expect(q).not.toHaveProperty('pageSize');
  });
  it('is CSV only', () => {
    ok(auditExportQuerySchema, {});
    ok(auditExportQuerySchema, { format: 'csv' });
    for (const format of ['xlsx', 'pdf', 'CSV', 'json']) bad(auditExportQuerySchema, { format });
  });
  it('refuses the same bad filters as the search', () => {
    bad(auditExportQuerySchema, { module: 'Finance' });
    bad(auditExportQuerySchema, { q: '<b>' });
    bad(auditExportQuerySchema, { from: '2026-11-21', to: '2026-11-20' });
  });
});

describe('audit record view', () => {
  it('accepts a full row, a minimal row, a system row, a row not chained yet and a refused attempt', () => {
    ok(auditRecordViewSchema, record);
    ok(auditRecordViewSchema, minimal);
    ok(auditRecordViewSchema, unchained);
    ok(auditRecordViewSchema, denied);
  });
  it('lists the first row of the chain (seq 1) and a null record id', () => {
    ok(auditRecordViewSchema, { ...minimal, seq: 1 });
  });
  it('wants seq, hash and prevHash all set or all null', () => {
    expect(paths(auditRecordViewSchema, { ...record, hash: null })).toEqual(['seq']);
    expect(paths(auditRecordViewSchema, { ...record, seq: null })).toEqual(['seq']);
    expect(paths(auditRecordViewSchema, { ...record, prevHash: null })).toEqual(['seq']);
  });
  it('wants a refused attempt to be both the action and the outcome denied', () => {
    expect(paths(auditRecordViewSchema, { ...record, outcome: 'denied' })).toEqual(['outcome']);
    expect(paths(auditRecordViewSchema, { ...denied, outcome: 'success' })).toEqual(['outcome']);
  });
  it('refuses a bad id, time, actor, hash, module or category', () => {
    for (const patch of [{ id: 'x' }, { at: '2026-11-20' }, { at: '2026-11-20 09:05' }, { empId: ID }, { empId: 'admin' }, { hash: H1.toUpperCase() }, { module: 'finance' }, { action: 'approved' }, { outcome: 'ok' }, { seq: 0 }, { seq: 1.5 }]) bad(auditRecordViewSchema, { ...record, ...patch });
  });
  it('never carries an internal id or any field that is not listed', () => {
    for (const extra of [{ actorId: ID }, { userId: ID }, { userAgent: 'Mozilla/5.0' }, { details: { a: 1 } }, { password: 'x' }]) bad(auditRecordViewSchema, { ...record, ...extra });
  });
  it('limits the texts and the number of changes', () => {
    bad(auditRecordViewSchema, { ...record, summary: '' });
    ok(auditRecordViewSchema, { ...record, summary: 'x'.repeat(AUDIT_SUMMARY_MAX) });
    bad(auditRecordViewSchema, { ...record, summary: 'x'.repeat(AUDIT_SUMMARY_MAX + 1) });
    bad(auditRecordViewSchema, { ...record, reason: 'x'.repeat(501) });
    bad(auditRecordViewSchema, { ...record, ip: 'x'.repeat(65) });
    bad(auditRecordViewSchema, { ...record, requestId: 'x'.repeat(101) });
    bad(auditRecordViewSchema, { ...record, recordType: 'journal/entry' });
    const change = { field: 'f', from: 'a', to: 'b' };
    ok(auditRecordViewSchema, { ...record, changes: Array.from({ length: AUDIT_MAX_CHANGES }, () => change) });
    bad(auditRecordViewSchema, { ...record, changes: Array.from({ length: AUDIT_MAX_CHANGES + 1 }, () => change) });
  });
  it('limits one change: a field name and an old and a new value as text', () => {
    ok(auditChangeViewSchema, { field: 'status', from: '', to: 'posted' });
    ok(auditChangeViewSchema, { field: 'x', from: 'a'.repeat(AUDIT_CHANGE_VALUE_MAX), to: 'b' });
    bad(auditChangeViewSchema, { field: 'x', from: 'a'.repeat(AUDIT_CHANGE_VALUE_MAX + 1), to: 'b' });
    bad(auditChangeViewSchema, { field: '', from: 'a', to: 'b' });
    bad(auditChangeViewSchema, { field: 'x', from: 1, to: 'b' });
    bad(auditChangeViewSchema, { field: 'x', from: 'a', to: null });
    bad(auditChangeViewSchema, { field: 'x', from: 'a', to: 'b', secret: 's' });
  });
  it('treats hostile text as text (it is shown escaped, never as markup)', () => {
    ok(auditRecordViewSchema, { ...record, summary: 'Changed <script>alert(1)</script> to "x"; DROP TABLE audit_log;--' });
  });
});

describe('audit detail view (redaction safe)', () => {
  const detail = { ...record, details: { before: { name: 'a' }, after: { name: 'b' }, version: 2 }, userAgent: 'Mozilla/5.0' };
  it('accepts a row with clean details, with null details and without a user agent', () => {
    ok(auditDetailViewSchema, detail);
    ok(auditDetailViewSchema, { ...record, details: null });
    ok(auditDetailViewSchema, { ...unchained, details: {} });
  });
  it('needs the details field', () => {
    bad(auditDetailViewSchema, record);
  });
  it('refuses a payload that still has a secret-looking key, at any depth', () => {
    for (const key of ['password', 'newPassword', 'secret', 'clientSecret', 'accessToken', 'totpSecret', 'otpCode', 'cnic', 'CNIC', 'iban', 'accountNumber', 'account_number', 'account-number', 'accountnumber', 'apiKey', 'api_key', 'api-key', 'encryptionKey', 'encrypted']) {
      expect(paths(auditDetailViewSchema, { ...record, details: { [key]: 'x' } }), key).toEqual(['details']);
      expect(paths(auditDetailViewSchema, { ...record, details: { before: { deep: { [key]: 'x' } } } }), key).toEqual(['details']);
    }
    expect(paths(auditDetailViewSchema, { ...record, details: { rows: [{ ok: 1 }, { 'IBAN ': 'PK36' }] } })).toEqual(['details']);
    expect(paths(auditDetailViewSchema, { ...record, details: { list: [[{ token: 1 }]] } })).toEqual(['details']);
  });
  it('lets ordinary keys through', () => {
    ok(auditDetailViewSchema, { ...record, details: { before: { start: '09:00' }, after: { start: '09:30' }, reason: 'why', count: 3, month: '2026-11', ok: true } });
  });
  it('refuses details that are too deep or too large', () => {
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < AUDIT_DETAILS_MAX_DEPTH + 2; i++) deep = { n: deep };
    bad(auditDetailViewSchema, { ...record, details: deep });
    ok(auditDetailViewSchema, { ...record, details: { text: 'x'.repeat(AUDIT_DETAILS_MAX_BYTES - 20) } });
    bad(auditDetailViewSchema, { ...record, details: { text: 'x'.repeat(AUDIT_DETAILS_MAX_BYTES) } });
    const multibyte = { text: 'é'.repeat(AUDIT_DETAILS_MAX_BYTES / 2) };
    bad(auditDetailViewSchema, { ...record, details: multibyte });
  });
  it('keeps the chain and outcome rules of the row', () => {
    bad(auditDetailViewSchema, { ...detail, hash: null });
    bad(auditDetailViewSchema, { ...detail, outcome: 'denied' });
    bad(auditDetailViewSchema, { ...detail, userAgent: 'x'.repeat(301) });
    bad(auditDetailViewSchema, { ...detail, actorId: ID });
  });
});

describe('auditFindSecretKey', () => {
  it('finds the first secret key and says which', () => {
    expect(auditFindSecretKey({ a: 1, b: { apiKey: 'x', password: 'y' } })).toBe('apiKey');
    expect(auditFindSecretKey({ list: [{ ok: 1 }, { Token: 'x' }] })).toBe('Token');
  });
  it('returns null for clean values, primitives and null', () => {
    for (const v of [null, undefined, 1, 'password', true, {}, [], { a: 'password' }, { name: 'x', values: [1, 2, { z: 3 }] }]) expect(auditFindSecretKey(v)).toBeNull();
  });
  it('stops at the depth limit instead of walking a loop', () => {
    const loop: Record<string, unknown> = { a: 1 };
    loop.self = loop;
    expect(auditFindSecretKey(loop)).toBe('(too deep)');
    expect(auditFindSecretKey({ a: { b: { c: 1 } } }, 1)).toBe('(too deep)');
  });
  it('uses the one pattern of the design and holds no regex state between calls', () => {
    expect(AUDIT_SECRET_KEY_PATTERN.flags).toBe('i');
    for (let i = 0; i < 4; i++) expect(AUDIT_SECRET_KEY_PATTERN.test('apiKey')).toBe(true);
    expect(AUDIT_SECRET_KEY_PATTERN.test('before')).toBe(false);
  });
});

describe('GET /audit page view', () => {
  const page = { items: [record, unchained, denied], total: 3, page: 1, pageSize: 100 };
  it('accepts a page and an empty page', () => {
    ok(auditPageViewSchema, page);
    ok(auditPageViewSchema, { items: [], total: 0, page: 1, pageSize: 100 });
  });
  it('refuses more than 500 rows, a bad page size and a bad row', () => {
    ok(auditPageViewSchema, { ...page, items: Array.from({ length: 500 }, () => record), total: 900, pageSize: 500 });
    bad(auditPageViewSchema, { ...page, items: Array.from({ length: 501 }, () => record), total: 900, pageSize: 500 });
    bad(auditPageViewSchema, { ...page, pageSize: 501 });
    bad(auditPageViewSchema, { ...page, page: 0 });
    bad(auditPageViewSchema, { ...page, total: -1 });
    bad(auditPageViewSchema, { ...page, items: [{ ...record, hash: 'bad' }] });
  });
});

describe('GET /audit/integrity view', () => {
  const healthy = { status: 'ok', ok: true, checkedAt: '2026-11-21T20:45:00.000Z', rows: 1204, headSeq: 1204, headHash: H1, checkAgeHours: 11, waitingRows: 3 };
  const never = { status: 'never_checked', ok: true, checkedAt: null, rows: 0, headSeq: null, headHash: null, checkAgeHours: null, waitingRows: 0 };
  const broken = { status: 'broken', ok: false, checkedAt: '2026-11-21T20:45:00.000Z', rows: 1204, headSeq: 1204, headHash: H1, brokenAt: 57, reason: 'hash_mismatch', checkAgeHours: 0, waitingRows: 0 };
  it('says how old the last check is and how many rows wait to be chained: both are required, whole and not negative', () => {
    for (const view of [healthy, never, broken]) {
      for (const key of ['checkAgeHours', 'waitingRows'] as const) {
        const { [key]: _gone, ...rest } = view;
        bad(auditIntegrityViewSchema, rest);
      }
    }
    for (const patch of [{ checkAgeHours: -1 }, { checkAgeHours: 1.5 }, { checkAgeHours: '2' }, { waitingRows: -1 }, { waitingRows: 0.5 }, { waitingRows: null }]) bad(auditIntegrityViewSchema, { ...healthy, ...patch });
    expect(paths(auditIntegrityViewSchema, { ...healthy, checkAgeHours: null })).toEqual(['checkAgeHours']);
    expect(paths(auditIntegrityViewSchema, { ...never, checkAgeHours: 4 })).toEqual(['checkAgeHours']);
    ok(auditIntegrityViewSchema, { ...healthy, checkAgeHours: 900, waitingRows: 120_000 }); // an old check and a long queue are shown, not refused
  });
  it('lets a broken chain say the newest broken row and the count: together, only when broken, never before the first one', () => {
    ok(auditIntegrityViewSchema, { ...broken, newestBrokenAt: 57, brokenRows: 1 });
    ok(auditIntegrityViewSchema, { ...broken, newestBrokenAt: 900, brokenRows: 2 });
    expect(paths(auditIntegrityViewSchema, { ...broken, newestBrokenAt: 900 })).toEqual(['brokenRows']);
    expect(paths(auditIntegrityViewSchema, { ...broken, brokenRows: 2 })).toEqual(['brokenRows']);
    expect(paths(auditIntegrityViewSchema, { ...broken, newestBrokenAt: 56, brokenRows: 2 })).toEqual(['newestBrokenAt']);
    expect(paths(auditIntegrityViewSchema, { ...healthy, newestBrokenAt: 9 })).toEqual(['newestBrokenAt']);
    expect(paths(auditIntegrityViewSchema, { ...healthy, brokenRows: 1 })).toEqual(['brokenRows']);
    for (const patch of [{ newestBrokenAt: -1, brokenRows: 1 }, { newestBrokenAt: 57, brokenRows: 0 }, { newestBrokenAt: 57.5, brokenRows: 1 }]) bad(auditIntegrityViewSchema, { ...broken, ...patch });
  });
  it('accepts a healthy chain, a chain never checked, and a broken chain for each of the five reasons', () => {
    ok(auditIntegrityViewSchema, healthy);
    ok(auditIntegrityViewSchema, never);
    for (const reason of AUDIT_CHAIN_FAILURE_REASONS) ok(auditIntegrityViewSchema, { ...broken, reason });
    ok(auditIntegrityViewSchema, { ...never, rows: 40 }); // rows exist but nobody has checked yet
  });
  it('refuses a reason that is not one of the five', () => {
    for (const reason of ['other', 'tampered', 'hash', '', null]) bad(auditIntegrityViewSchema, { ...broken, reason });
  });
  it('keeps ok in step with the status', () => {
    expect(paths(auditIntegrityViewSchema, { ...healthy, ok: false })).toEqual(['ok']);
    expect(paths(auditIntegrityViewSchema, { ...broken, ok: true })).toEqual(['ok']);
    expect(paths(auditIntegrityViewSchema, { ...never, ok: false })).toEqual(['ok']);
  });
  it('wants a broken chain to say where and why, and only a broken chain to', () => {
    const { brokenAt: _a, ...noWhere } = broken;
    const { reason: _r, ...noWhy } = broken;
    expect(paths(auditIntegrityViewSchema, noWhere)).toEqual(['brokenAt']);
    expect(paths(auditIntegrityViewSchema, noWhy)).toEqual(['reason']);
    expect(paths(auditIntegrityViewSchema, { ...healthy, brokenAt: 3 })).toEqual(['brokenAt']);
    expect(paths(auditIntegrityViewSchema, { ...healthy, reason: 'gap' })).toEqual(['reason']);
  });
  it('wants a checked chain to say when, and a never-checked chain to say nothing', () => {
    expect(paths(auditIntegrityViewSchema, { ...healthy, checkedAt: null })).toEqual(['checkedAt']);
    expect(paths(auditIntegrityViewSchema, { ...never, checkedAt: '2026-11-21T20:45:00.000Z' })).toEqual(['checkedAt']);
    expect(paths(auditIntegrityViewSchema, { ...never, headSeq: 3, headHash: H1 })).toEqual(['headSeq']);
  });
  it('wants the head to have a seq and a hash, or neither', () => {
    expect(paths(auditIntegrityViewSchema, { ...healthy, headHash: null })).toEqual(['headHash']);
    expect(paths(auditIntegrityViewSchema, { ...healthy, headSeq: null })).toEqual(['headHash']);
  });
  it('refuses bad numbers, a bad hash, a bad time and extra fields', () => {
    for (const patch of [{ rows: -1 }, { rows: 1.5 }, { headSeq: -1 }, { headHash: 'abc' }, { checkedAt: 'yesterday' }, { status: 'green' }, { extra: 1 }, { rows: '5' }]) bad(auditIntegrityViewSchema, { ...healthy, ...patch });
  });
});

describe('audit integrity check row', () => {
  const pass = { id: ID, checkedAt: '2026-11-21T20:45:00.000Z', trigger: 'schedule', ok: true, rows: 1204, headSeq: 1204, headHash: H1, brokenAtSeq: null, reason: null, durationMs: 83 };
  const fail = { ...pass, ok: false, brokenAtSeq: 57, reason: 'hash_mismatch' };
  it('accepts a passed check, a failed check for each reason, a manual check and an empty chain', () => {
    ok(auditIntegrityCheckViewSchema, pass);
    for (const reason of AUDIT_CHAIN_FAILURE_REASONS) ok(auditIntegrityCheckViewSchema, { ...fail, reason });
    ok(auditIntegrityCheckViewSchema, { ...pass, trigger: 'manual' });
    ok(auditIntegrityCheckViewSchema, { ...pass, rows: 0, headSeq: null, headHash: null });
  });
  it('wants a passed check to carry no failure, and a failed check to carry where and why', () => {
    expect(paths(auditIntegrityCheckViewSchema, { ...pass, reason: 'gap' })).toEqual(['reason']);
    expect(paths(auditIntegrityCheckViewSchema, { ...pass, brokenAtSeq: 4 })).toEqual(['reason']);
    expect(paths(auditIntegrityCheckViewSchema, { ...fail, brokenAtSeq: null })).toEqual(['reason']);
    expect(paths(auditIntegrityCheckViewSchema, { ...fail, reason: null })).toEqual(['reason']);
  });
  it('refuses a bad trigger, reason, duration, head or extra field', () => {
    for (const patch of [{ trigger: 'cron' }, { reason: 'other', ok: false, brokenAtSeq: 1 }, { durationMs: -1 }, { durationMs: 1.5 }, { headHash: null }, { id: 'x' }, { note: 'x' }]) bad(auditIntegrityCheckViewSchema, { ...pass, ...patch });
  });
});

describe('audit.exported details (what the server stores: flat facts, no free text, no record value)', () => {
  const details = { format: 'csv', rows: 340, module: 'Ledger', from: '2026-11-01', to: '2026-11-20', textFilter: true };
  it('accepts counts and filters, with or without filters', () => {
    ok(auditExportedDetailsSchema, details);
    ok(auditExportedDetailsSchema, { rows: 0, format: 'csv' });
    ok(auditExportedDetailsSchema, { rows: AUDIT_EXPORT_MAX_ROWS, format: 'csv' });
    ok(auditExportedDetailsSchema, { rows: 1, format: 'csv', empId: 'system', action: 'approve', rawAction: 'finance.entry.approved', recordType: 'journal_entry', outcome: 'success', recordIdFilter: true });
  });
  it('refuses more rows than the export allows, another format, an amount or any unlisted field, the free text, a record value, and a hostile filter', () => {
    const patches: Record<string, unknown>[] = [
      { rows: AUDIT_EXPORT_MAX_ROWS + 1 }, { rows: -1 }, { format: 'xlsx' }, { amount: '500.00' }, { q: 'rent' }, { recordId: 'JE-2026-0301' }, { filters: {} },
      { textFilter: false }, { recordIdFilter: 'JE-2026-0301' }, { module: 'Finance' }, { empId: 'Ayesha' }, { rawAction: '<script>' },
    ];
    for (const patch of patches) bad(auditExportedDetailsSchema, { ...details, ...patch });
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
  const own = exportedNames(readFileSync(join(dir, 'audit.ts'), 'utf8'));

  it('reads this file and the others', () => {
    expect(files).toEqual(expect.arrayContaining(['audit.ts', 'events.ts', 'ledger.ts', 'sheet.ts', 'statements.ts', 'shared.ts']));
    expect(own.length).toBeGreaterThan(50);
    expect(own).toContain('AuditRecordView'); // a type: found only because the source is read
    expect(own).toContain('auditRecordViewSchema');
  });
  it('audit.ts exports no name that another contracts file exports', () => {
    const clashes: string[] = [];
    for (const file of files.filter((f) => f !== 'audit.ts')) {
      const others = new Set(exportedNames(readFileSync(join(dir, file), 'utf8')));
      for (const name of own) if (others.has(name)) clashes.push(`${name} (also in ${file})`);
    }
    expect(clashes).toEqual([]);
  });
  it('every name starts with Audit (any case style)', () => {
    expect(own.filter((n) => !/^(?:Audit|audit|AUDIT_)/.test(n))).toEqual([]);
  });
  it('does not define the failure reasons again (events.ts owns them)', () => {
    expect(own).not.toContain('AUDIT_CHAIN_FAILURE_REASONS');
    expect(own).not.toContain('AUDIT_FAILURE_REASONS');
  });
  it('reaches the website and the server through index.ts: every run-time name is the same object there', () => {
    const all = everything as Record<string, unknown>;
    const values = Object.keys(audit);
    expect(values.length).toBeGreaterThan(30);
    for (const name of values) expect(all[name], name).toBe((audit as Record<string, unknown>)[name]);
  });
  it('index.ts has the one export line for audit', () => {
    const index = readFileSync(join(dir, 'index.ts'), 'utf8');
    expect(index.match(/export \* from '\.\/audit';/g)).toHaveLength(1);
  });
});
