import { auditExportedDetailsSchema, auditIntegrityViewSchema, auditRecordViewSchema } from '@aceva/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_EMPLOYEES } from '../prisma/seed-data';
import { ActivityRecorder } from '../src/activity/activity-recorder.service';
import { largeExportAlert } from '../src/activity/rules/alert-rules';
import { AuditChainService } from '../src/audit/audit-chain.service';
import { KNOWN_ACTIONS } from '../src/audit/rules/audit-classify';
import { watermarkLine } from '../src/common/export/watermark';
import { OutboxDispatcher } from '../src/events/outbox-dispatcher.service';
import type { Prisma, PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 12, the audit log search, the integrity status and the export, through the real HTTP routes. What this file proves:
 *   - the search filters (person, Pakistan day, module, category, exact action, record, outcome, text with % and _ taken literally),
 *     the paging caps, the order, the summaries (no personal names), and that every row fits the strict contract;
 *   - redaction: no password hash, token, secret, key, CNIC, IBAN or bank number comes out, for any action the code base writes (every
 *     action of the classifier table is planted with hostile details) and for the rows real flows write;
 *   - the export: confirm again first, level check, BOM and the exact HIGHLY CONFIDENTIAL watermark, formulas neutralised (also the
 *     full-width forms), the audit row holds the format and the row count only, the large-export alert fires, the cap is a clear 400;
 *   - who may do what: Owner and Director read and export; the CTO reads the integrity STATUS only; Finance, Sales and developers get a
 *     normal 403 on every route; nobody signed in gets 401; a hostile query value never gives a 500; no route writes.
 */
const API = '/api/v1';
const OWNER = 'ACV-0001';
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const DEV = 'ACV-0006';
const SQA = 'ACV-0011';
const SALES = 'ACV-0009';
const FINANCE = 'ACV-0010';

let t: TestApp;
let prisma: PrismaClient;
let chain: AuditChainService;
let recorder: ActivityRecorder;
let dispatcher: OutboxDispatcher;
let director: string;
let cto: string;

const SECRET = {
  hash: '$argon2id$v=19$m=65536,t=3,p=4$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo',
  token: 'tok_live_9f8e7d6c5b4a39281706f5e4d3c2b1a0',
  totp: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
  apiKey: 'made-up-api-key-for-this-test-51a7c9e2',
  bearer: 'Bearer abcdef0123456789abcdef0123456789',
  jwt: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PKFiHP2RKVo',
  cnic: '35202-1234567-1',
  iban: 'PK36SCBL0000001123456702',
  account: '0011223344556677',
  session: 'b5d1a8e0-9c2f-4f6d-8a31-7e0c9f12ab34',
  password: 'Correct-Horse-Battery-Staple-9',
};
const SECRET_VALUES = Object.values(SECRET);

/** The Pakistan-day boundaries of 11 October 2026 (Pakistan time is UTC+5): 00:30 on the 11th, 23:59:59.999 on the 11th, 00:00 on the 12th. */
const T = {
  r1: '2026-10-10T10:00:00.000Z', // 15:00 on the 10th
  r2: '2026-10-10T19:30:00.000Z', // 00:30 on the 11th
  r3: '2026-10-11T18:59:59.999Z', // 23:59:59.999 on the 11th
  r4: '2026-10-11T19:00:00.000Z', // 00:00 on the 12th
};

const WINDOW_ROWS = 10 + 11; // rows dated 10 to 12 October 2026: the ten planted for the filter tests and the eleven hostile ones (csvInjection)
const csvInjection = ['=HYPERLINK("http://evil.example","click")', '+1+1', '-2+3', '@SUM(1,1)', '＝cmd|\' /C calc\'!A0', '\t=1+1', ' =1+1', '＋1', '＠x', '\u0001=1', '  \t@A1'];

// ----------------------------------------------------------------------------------------------------------------------- helpers

const names = DEMO_EMPLOYEES.map((e) => e.name);
const JSON_BODY = (r: { body: unknown }) => JSON.stringify(r.body);

/** `GET /audit` as somebody, with query pairs. */
const search = (who: string, params: Record<string, string | number> = {}) => t.as(who).get(`${API}/audit?${new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString()}`);
interface Item {
  id: string;
  seq: number | null;
  at: string;
  empId: string;
  module: string;
  action: string;
  rawAction: string;
  outcome: string;
  recordType: string;
  recordId: string | null;
  summary: string;
  changes?: Array<{ field: string; from: string; to: string }>;
  reason?: string;
  hash: string | null;
  prevHash: string | null;
}
const itemsOf = (r: { body: { items: Item[] } }) => r.body.items;
const recordIds = (r: { body: { items: Item[] } }) => itemsOf(r).map((i) => i.recordId).sort();

/** True when a spreadsheet could read the cell as a formula: after any white space or control characters it starts with = + - @ or their full-width forms. */
function startsLikeFormula(cell: string): boolean {
  for (const ch of cell) {
    const code = ch.codePointAt(0)!;
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f) || /\s/.test(ch)) continue;
    return '=+-@＝＋－＠'.includes(ch);
  }
  return false;
}

/** A tiny CSV reader (RFC 4180: quoted cells, doubled quotes, line breaks inside quotes). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else cell += c;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
const COLUMNS = 'seq,at,emp_id,module,action,raw_action,outcome,record_type,record_id,summary,reason,changes,hash,prev_hash';

/** Writes the activity buffer and delivers the outbox events it caused (the alert rules). */
async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await recorder.flush();
    await dispatcher.tick();
  }
}

/** Every value that sits under a key that looks like a secret, anywhere in the stored details of every audit row. */
function secretValuesIn(value: unknown, out: string[] = [], underSecretKey = false): string[] {
  const secretKey = /password|secret|token|totp|otp|cnic|iban|account.?number|api.?key|encrypt|session.?id|authorization|cookie|csrf|credential/i;
  if (typeof value === 'string' || typeof value === 'number') {
    if (underSecretKey && String(value).length >= 8) out.push(String(value));
  } else if (Array.isArray(value)) for (const v of value) secretValuesIn(v, out, underSecretKey);
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) secretValuesIn(v, out, underSecretKey || secretKey.test(k));
  return out;
}

const plant = (rows: Prisma.AuditLogCreateManyInput[]) => prisma.auditLog.createMany({ data: rows });

beforeAll(async () => {
  t = await createTestApp();
  prisma = createTestPrisma();
  await t.signInAll();
  chain = t.app.get(AuditChainService);
  recorder = t.app.get(ActivityRecorder);
  dispatcher = t.app.get(OutboxDispatcher);
  director = (await prisma.employee.findUniqueOrThrow({ where: { empId: DIRECTOR }, select: { id: true } })).id;
  cto = (await prisma.employee.findUniqueOrThrow({ where: { empId: CTO }, select: { id: true } })).id;
  await prisma.systemSetting.upsert({ where: { section: 'alert-rules' }, update: { values: { outsideHours: false, largeExportRows: 100000 } }, create: { section: 'alert-rules', values: { outsideHours: false, largeExportRows: 100000 } } });

  // The rows of the filter tests: 10 to 12 October 2026, so nothing depends on the day the test runs. Real flows only write rows dated today.
  await plant([
    { occurredAt: new Date(T.r1), actorId: director, action: 'finance.entry.approved', targetType: 'journal_entry', targetId: 'JE-2026-0301', reason: 'Checked the invoice', details: { before: { status: 'pending', amount: 1000 }, after: { status: 'posted', amount: 1500 } }, ip: '192.0.2.10', requestId: 'req-r1' },
    { occurredAt: new Date(T.r2), actorId: cto, action: 'org.level.changed', targetType: 'employee', targetId: 'ACV-0013', reason: 'Promoted after review', details: { before: { level: 5 }, after: { level: 4 } } },
    { occurredAt: new Date(T.r3), actorId: director, action: 'employee.profile.updated', targetType: 'employee', targetId: 'ACV-0013', details: { section: 'personal', fields: ['Phone', 'Address'] } },
    { occurredAt: new Date(T.r4), actorId: null, action: 'task.created', targetType: 'task', targetId: 'TSK-0042', reason: 'created by the system' },
    { occurredAt: new Date('2026-10-11T08:00:00.000Z'), actorId: cto, action: 'access.denied', targetType: 'route', targetId: 'GET /audit', outcome: 'denied', reason: 'missing_permission', details: { missing: 'audit.view' } },
    { occurredAt: new Date('2026-10-11T09:00:00.000Z'), actorId: director, action: 'settings.holiday.created', targetType: 'holiday', targetId: 'H-PERCENT', reason: '100% done' },
    { occurredAt: new Date('2026-10-11T09:01:00.000Z'), actorId: director, action: 'settings.holiday.created', targetType: 'holiday', targetId: 'H-UNDER', reason: 'a_b' },
    { occurredAt: new Date('2026-10-11T09:02:00.000Z'), actorId: director, action: 'settings.holiday.created', targetType: 'holiday', targetId: 'H-OTHER', reason: 'aXb' },
    { occurredAt: new Date('2026-10-11T10:00:00.000Z'), actorId: director, action: 'employee.pay.updated', targetType: 'employee', targetId: 'ACV-0006', details: { fields: ['Basic salary'] } },
    { occurredAt: new Date('2026-10-11T10:05:00.000Z'), actorId: director, action: 'payroll.run.approved', targetType: 'payroll_run', targetId: 'PR-2026-09', details: { before: { status: 'reviewed' }, after: { status: 'approved' } } },
  ]);

  // Hostile text in the cells of an export.
  await plant(csvInjection.map((reason, i) => ({ occurredAt: new Date(Date.UTC(2026, 9, 12, 8, i, 0)), actorId: director, action: 'settings.holiday.created', targetType: 'holiday', targetId: `CSV-${i}`, reason })));

  // Every action the classifier knows (the actions the code base writes), each with hostile details and a hostile reason.
  const secretDetails = {
    before: { level: 1, passwordHash: SECRET.hash, token: SECRET.token, nested: { apiKey: SECRET.apiKey } },
    after: { level: 2, totpSecret: SECRET.totp, cnic: SECRET.cnic, iban: SECRET.iban, accountNumber: SECRET.account, 'Bank Account Number': SECRET.account, password: SECRET.password },
    sessionId: SECRET.session,
    note: `${SECRET.bearer} and ${SECRET.jwt}`,
    memo: `CNIC ${SECRET.cnic} IBAN ${SECRET.iban}`,
  };
  await plant(
    [...KNOWN_ACTIONS.keys()].map((action, i) => ({
      occurredAt: new Date(Date.UTC(2026, 8, 1, 8, 0, 0) + i * 1000),
      actorId: director,
      action,
      targetType: 'secret_probe',
      targetId: `SEC-${i}`,
      reason: `Used ${SECRET.bearer} / ${SECRET.jwt} for ${SECRET.cnic} and ${SECRET.iban}`,
      details: secretDetails as Prisma.InputJsonValue,
    })),
  );

  // Real flows: a refusal (the guard writes it), a change through the API, a confirm-again.
  await t.as(DEV).get(`${API}/audit`).expect(403);
  await t.as(DIRECTOR).post(`${API}/holidays`).send({ date: '2029-06-06', name: 'Test Holiday', reason: 'Announced late' }).expect(201);
  await t.stepUp(DIRECTOR);
}, 240000);

afterAll(async () => {
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

// ------------------------------------------------------------------------------------------------------------------------ access

describe('who may read the audit log', () => {
  it('nobody signed in gets 401 on every route', async () => {
    for (const path of ['/audit', '/audit/integrity', '/audit/export']) expect((await t.as(null).get(`${API}${path}`)).status, path).toBe(401);
  });

  it('the Owner and the Director read the log (with the headers of a private answer) and the status', async () => {
    for (const who of [OWNER, DIRECTOR]) {
      const r = await search(who, { from: '2026-10-10', to: '2026-10-12' });
      expect(r.status, who).toBe(200);
      expect(r.headers['cache-control']).toBe('private, no-store');
      expect(r.body.total).toBeGreaterThan(5);
      expect((await t.as(who).get(`${API}/audit/integrity`)).status).toBe(200);
    }
  });

  it('Finance, Sales, developers and SQA get a NORMAL 403 (not a 404: audit is not a finance screen) on the rows, the export and the status', async () => {
    for (const who of [FINANCE, SALES, DEV, SQA]) {
      for (const path of ['/audit', '/audit/export?from=2026-10-10&to=2026-10-12', '/audit/integrity']) {
        const r = await t.as(who).get(`${API}${path}`);
        expect([who, path, r.status, r.body.code]).toEqual([who, path, 403, 'forbidden']);
        expect(JSON.stringify(r.body)).not.toMatch(/items|JE-2026|hash/);
      }
    }
  });

  it('the CTO is refused the rows and the export (403) but reads the integrity STATUS', async () => {
    expect((await search(CTO)).status).toBe(403);
    expect((await t.as(CTO).get(`${API}/audit/export`)).status).toBe(403);
    const r = await t.as(CTO).get(`${API}/audit/integrity`);
    expect(r.status).toBe(200);
    expect(auditIntegrityViewSchema.safeParse(r.body).success).toBe(true);
    for (const rowKey of ['items', 'rows_list', 'details', 'summary', 'empId', 'action']) expect(rowKey in r.body, rowKey).toBe(false);
  });

  it('every refusal is audited with the missing permission, also the one the service itself makes', async () => {
    const denied = await prisma.auditLog.findMany({ where: { action: 'access.denied', actor: { empId: { in: [DEV, SALES, FINANCE, SQA, CTO] } }, targetType: 'route', targetId: { startsWith: 'GET /api/v1/audit' }, occurredAt: { gt: new Date('2026-11-01') } }, include: { actor: { select: { empId: true } } } });
    const key = (who: string, id: string) => denied.find((d) => d.actor?.empId === who && d.targetId === id);
    expect(key(DEV, 'GET /api/v1/audit')).toMatchObject({ outcome: 'denied', reason: 'missing_permission', details: { missing: 'audit.view' } });
    expect(key(DEV, 'GET /api/v1/audit/integrity')).toMatchObject({ outcome: 'denied', reason: 'missing_permission', details: { missing: 'audit.view,activity.security' } }); // written by the service: same words as the guard
    expect(key(FINANCE, 'GET /api/v1/audit/export')).toMatchObject({ details: { missing: 'audit.view,audit.export' } });
    expect(key(CTO, 'GET /api/v1/audit')).toBeDefined();
    expect(key(CTO, 'GET /api/v1/audit/integrity')).toBeUndefined(); // the CTO is allowed to read the status
  });

  it('there is no route that writes, edits or deletes an audit row', async () => {
    const before = await prisma.auditLog.count({ where: { action: { not: 'access.denied' } } });
    const row = (await prisma.auditLog.findFirstOrThrow({ where: { action: 'finance.entry.approved' } })).id;
    for (const who of [DIRECTOR, OWNER]) {
      for (const path of ['/audit', '/audit/export', '/audit/integrity', `/audit/${row}`, '/audit/integrity/check', `/audit/${row}/redact`]) {
        for (const method of ['post', 'put', 'patch', 'delete'] as const) {
          const r = await t.as(who)[method](`${API}${path}`).send({ reason: 'x' });
          expect([method, path, r.status >= 200 && r.status < 300]).toEqual([method, path, false]);
        }
      }
    }
    expect((await t.as(DIRECTOR).get(`${API}/audit/${row}`)).status).toBe(404);
    expect(await prisma.auditLog.count({ where: { action: { not: 'access.denied' } } })).toBe(before);
  });
});

// ----------------------------------------------------------------------------------------------------------------------- filters

describe('search filters', () => {
  const WINDOW = { from: '2026-10-10', to: '2026-10-12' };

  it('by person: an Emp-ID, any case, or "system" (rows nobody did)', async () => {
    expect(recordIds(await search(DIRECTOR, { ...WINDOW, empId: CTO }))).toEqual(['ACV-0013', 'GET /audit']);
    expect(recordIds(await search(DIRECTOR, { ...WINDOW, empId: 'acv-0004' }))).toEqual(['ACV-0013', 'GET /audit']);
    expect(recordIds(await search(DIRECTOR, { ...WINDOW, empId: 'system' }))).toEqual(['TSK-0042']);
    expect((await search(DIRECTOR, { ...WINDOW, empId: 'ACV-0099' })).body.total).toBe(0);
  });

  it('by date: Pakistan days, both ends included (00:30 on the 11th is the 11th, 00:00 on the 12th is the 12th)', async () => {
    const on11 = await search(DIRECTOR, { from: '2026-10-11', to: '2026-10-11', module: 'Access' });
    expect(itemsOf(on11).map((i) => i.at).sort()).toEqual([T.r2, '2026-10-11T08:00:00.000Z']);
    const all11 = await search(DIRECTOR, { from: '2026-10-11', to: '2026-10-11' });
    expect(itemsOf(all11).map((i) => i.at)).toContain(T.r3);
    expect(itemsOf(all11).map((i) => i.at)).not.toContain(T.r4);
    expect(itemsOf(all11).map((i) => i.at)).not.toContain(T.r1);
    expect(itemsOf(await search(DIRECTOR, { from: '2026-10-12', to: '2026-10-12', empId: 'system' })).map((i) => i.at)).toEqual([T.r4]);
    expect(itemsOf(await search(DIRECTOR, { from: '2026-10-10', to: '2026-10-10' })).map((i) => i.at)).toEqual([T.r1]);
    expect(itemsOf(await search(DIRECTOR, { from: '2026-10-10' })).length).toBeGreaterThan(5); // an open end
    expect((await search(DIRECTOR, { from: '2026-10-12', to: '2026-10-10' })).status).toBe(400);
    expect((await search(DIRECTOR, { from: '2026-02-30' })).status).toBe(400);
  });

  it('by module, by category and by the exact stored action', async () => {
    expect(recordIds(await search(DIRECTOR, { ...WINDOW, module: 'Ledger' }))).toEqual(['JE-2026-0301']);
    expect(recordIds(await search(DIRECTOR, { ...WINDOW, module: 'People' }))).toEqual(['ACV-0013', 'ACV-0006'].sort());
    expect(itemsOf(await search(DIRECTOR, { ...WINDOW, module: 'Payroll' })).map((i) => i.rawAction)).toEqual(['payroll.run.approved']);
    expect(recordIds(await search(DIRECTOR, { ...WINDOW, action: 'approve' }))).toEqual(['JE-2026-0301', 'PR-2026-09'].sort());
    expect(recordIds(await search(DIRECTOR, { ...WINDOW, action: 'permission_change' }))).toEqual(['ACV-0013']);
    expect(recordIds(await search(DIRECTOR, { ...WINDOW, action: 'denied' }))).toEqual(['GET /audit']);
    expect(recordIds(await search(DIRECTOR, { ...WINDOW, rawAction: 'org.level.changed' }))).toEqual(['ACV-0013']);
    expect((await search(DIRECTOR, { module: 'Nowhere' })).status).toBe(400);
    expect((await search(DIRECTOR, { action: 'explode' })).status).toBe(400);
    expect((await search(DIRECTOR, { rawAction: 'Org Level' })).status).toBe(400);
  });

  it('by record (type and id) and by outcome', async () => {
    expect(itemsOf(await search(DIRECTOR, { recordType: 'journal_entry', recordId: 'JE-2026-0301' })).map((i) => i.rawAction)).toEqual(['finance.entry.approved']);
    expect(itemsOf(await search(DIRECTOR, { ...WINDOW, recordType: 'employee', recordId: 'ACV-0013' })).map((i) => i.rawAction).sort()).toEqual(['employee.profile.updated', 'org.level.changed']);
    expect(recordIds(await search(DIRECTOR, { ...WINDOW, outcome: 'denied' }))).toEqual(['GET /audit']);
    expect((await search(DIRECTOR, { ...WINDOW, outcome: 'success' })).body.total).toBeGreaterThan(5);
    expect((await search(DIRECTOR, { outcome: 'maybe' })).status).toBe(400);
  });

  it('by text: the action, the record, the reason and the person; % and _ are matched as themselves', async () => {
    expect(recordIds(await search(DIRECTOR, { ...WINDOW, q: 'JE-2026-0301' }))).toEqual(['JE-2026-0301']);
    expect(recordIds(await search(DIRECTOR, { ...WINDOW, q: 'checked the' }))).toEqual(['JE-2026-0301']); // reason, any case
    expect(recordIds(await search(DIRECTOR, { ...WINDOW, q: 'org.level' }))).toEqual(['ACV-0013']);
    expect(recordIds(await search(DIRECTOR, { ...WINDOW, q: 'acv-0004' }))).toEqual(['ACV-0013', 'GET /audit']); // the person's Emp-ID
    // %: only the row that really has a percent sign
    expect(recordIds(await search(DIRECTOR, { ...WINDOW, q: '%' }))).toEqual(['H-PERCENT']);
    expect(recordIds(await search(DIRECTOR, { ...WINDOW, q: '100%' }))).toEqual(['H-PERCENT']);
    // _: the row with a real underscore, not "aXb" (a LIKE wildcard would match it)
    const under = recordIds(await search(DIRECTOR, { ...WINDOW, q: 'a_b' }));
    expect(under).toEqual(['H-UNDER']);
    const anyUnderscore = recordIds(await search(DIRECTOR, { ...WINDOW, q: '_' }));
    expect(anyUnderscore).toContain('H-UNDER');
    expect(anyUnderscore).not.toContain('H-OTHER');
    expect(anyUnderscore).not.toContain('JE-2026-0301');
    // a backslash and SQL are plain text too
    expect((await search(DIRECTOR, { ...WINDOW, q: "'; DROP TABLE audit_log; --" })).body.total).toBe(0);
    expect((await search(DIRECTOR, { ...WINDOW, q: "' OR '1'='1" })).body.total).toBe(0);
    expect((await search(DIRECTOR, { ...WINDOW, q: '\\' })).body.total).toBe(0);
    expect(await prisma.auditLog.count()).toBeGreaterThan(100);
  });

  it('filters combine (all must hold)', async () => {
    expect(recordIds(await search(DIRECTOR, { ...WINDOW, empId: DIRECTOR, module: 'People' }))).toEqual(['ACV-0006', 'ACV-0013']);
    expect((await search(DIRECTOR, { ...WINDOW, empId: CTO, module: 'Ledger' })).body.total).toBe(0);
  });
});

// ------------------------------------------------------------------------------------------------------------------------ paging

describe('paging and order', () => {
  it('is newest first, with a stable total, and pages that do not overlap', async () => {
    const q = { from: '2026-10-10', to: '2026-10-11' };
    const all = await search(DIRECTOR, { ...q, pageSize: 500 });
    const times = itemsOf(all).map((i) => i.at);
    expect(times).toEqual([...times].sort().reverse());
    const p1 = await search(DIRECTOR, { ...q, pageSize: 3, page: 1 });
    const p2 = await search(DIRECTOR, { ...q, pageSize: 3, page: 2 });
    expect(p1.body).toMatchObject({ page: 1, pageSize: 3, total: all.body.total });
    expect(p2.body).toMatchObject({ page: 2, pageSize: 3, total: all.body.total });
    expect(itemsOf(p1).map((i) => i.id)).toEqual(itemsOf(all).slice(0, 3).map((i) => i.id));
    expect(itemsOf(p2).map((i) => i.id)).toEqual(itemsOf(all).slice(3, 6).map((i) => i.id));
    expect((await search(DIRECTOR, { ...q, pageSize: 3, page: 99 })).body.items).toEqual([]);
  });

  it('the default page is 100 rows and the largest is 500; more, zero, negative, text and huge numbers are refused with 400', async () => {
    expect((await search(DIRECTOR)).body).toMatchObject({ page: 1, pageSize: 100 });
    expect(itemsOf(await search(DIRECTOR)).length).toBe(100);
    const big = await search(DIRECTOR, { pageSize: 500 });
    expect(big.body.pageSize).toBe(500);
    expect(itemsOf(big).length).toBe(Math.min(500, big.body.total));
    const refused: Array<Record<string, string | number>> = [{ pageSize: 501 }, { pageSize: 0 }, { pageSize: -1 }, { pageSize: 'ten' }, { pageSize: 99999999999 }, { page: 0 }, { page: -3 }, { page: 10001 }, { page: 1.5 }, { page: '1e3' }];
    for (const bad of refused) {
      const r = await search(DIRECTOR, bad);
      expect([JSON.stringify(bad), r.status, r.body.message]).toEqual([JSON.stringify(bad), 400, 'Validation failed']);
      expect(Array.isArray(r.body.issues)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------- what a row shows

describe('what a row shows', () => {
  it('is redacted, classified and summarised: module, category, one sentence, the field changes, the person as an Emp-ID', async () => {
    const r = await search(DIRECTOR, { recordType: 'journal_entry', recordId: 'JE-2026-0301' });
    const [row] = itemsOf(r);
    expect(row).toMatchObject({
      at: T.r1,
      empId: DIRECTOR,
      module: 'Ledger',
      action: 'approve',
      rawAction: 'finance.entry.approved',
      outcome: 'success',
      recordType: 'journal_entry',
      recordId: 'JE-2026-0301',
      reason: 'Checked the invoice',
      requestId: 'req-r1',
      ip: '192.0.2.10',
    });
    expect(row.summary).toBe('Approved journal entry JE-2026-0301');
    expect(row.changes).toEqual([
      { field: 'Amount', from: '1000', to: '1500' }, // the Director holds finance.view, so the figures show
      { field: 'Status', from: 'pending', to: 'posted' }, // (json keys come back in the database's order: shorter first)
    ]);
  });

  it('a person who did nothing is "system", and a refused attempt has the action and the outcome denied', async () => {
    const [system] = itemsOf(await search(DIRECTOR, { empId: 'system', from: '2026-10-12', to: '2026-10-12' }));
    expect(system).toMatchObject({ empId: 'system', rawAction: 'task.created', action: 'create', module: 'Tasks' });
    const [denied] = itemsOf(await search(DIRECTOR, { outcome: 'denied', from: '2026-10-11', to: '2026-10-11' }));
    expect(denied).toMatchObject({ action: 'denied', outcome: 'denied', module: 'Access', empId: CTO });
  });

  it('every row of the whole log fits the strict contract, and no summary holds a personal name', async () => {
    let seen = 0;
    for (let page = 1; page <= 20; page++) {
      const r = await search(DIRECTOR, { pageSize: 500, page });
      expect(r.status).toBe(200);
      for (const item of itemsOf(r)) {
        const parsed = auditRecordViewSchema.safeParse(item);
        expect(parsed.success, `${item.rawAction}: ${JSON.stringify(parsed.error?.issues)}`).toBe(true);
        for (const name of names) expect(item.summary, item.rawAction).not.toContain(name);
        seen++;
      }
      if (itemsOf(r).length < 500) break;
    }
    expect(seen).toBeGreaterThan(150);
  });

  it('rows not chained yet have no seq and no hashes; after the chain runs they have all three, and they are valid', async () => {
    const before = itemsOf(await search(DIRECTOR, { from: '2026-10-10', to: '2026-10-12' }));
    expect(before.every((i) => i.seq === null && i.hash === null && i.prevHash === null)).toBe(true);
    await chain.chainPending();
    const after = itemsOf(await search(DIRECTOR, { from: '2026-10-10', to: '2026-10-12' }));
    expect(after.length).toBe(before.length);
    for (const i of after) {
      expect(i.seq).toBeGreaterThanOrEqual(1);
      expect(i.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(i.prevHash).toMatch(/^[0-9a-f]{64}$/);
      expect(auditRecordViewSchema.safeParse(i).success).toBe(true);
    }
    const seqs = after.map((i) => i.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
  });
});

// -------------------------------------------------------------------------------------------------------------------- redaction

describe('redaction: no secret ever leaves the server', () => {
  async function everything(): Promise<string> {
    const pages: string[] = [];
    for (let page = 1; page <= 30; page++) {
      const r = await search(DIRECTOR, { pageSize: 500, page });
      pages.push(JSON_BODY(r));
      if (itemsOf(r).length < 500) break;
    }
    return pages.join('\n');
  }

  it('the 166+ actions of the classifier table are all planted with secrets in the details and the reason: none appears in any answer', async () => {
    expect(await prisma.auditLog.count({ where: { targetType: 'secret_probe' } })).toBe(KNOWN_ACTIONS.size);
    const text = await everything();
    for (const [name, value] of Object.entries(SECRET)) expect(text.includes(value), `the ${name} came out`).toBe(false);
    expect(text).not.toMatch(/\$argon2|Bearer [A-Za-z0-9]|eyJhbGci|BEGIN PRIVATE/);
    // the probe rows themselves are there (the planted rows were not simply missing from the answer)
    const probes = await search(DIRECTOR, { recordType: 'secret_probe', pageSize: 500 });
    expect(probes.body.total).toBe(KNOWN_ACTIONS.size);
    for (const p of itemsOf(probes)) {
      expect(p.reason, p.rawAction).toContain('[hidden]');
      expect(JSON.stringify(p.changes ?? [])).not.toMatch(/password|token|secret|api|cnic|iban|account|session/i);
    }
  });

  it('no value that sits under a secret-looking key anywhere in the stored details of any row (real rows too) appears in the answers', async () => {
    const stored = await prisma.auditLog.findMany({ select: { details: true } });
    const values = new Set(stored.flatMap((r) => secretValuesIn(r.details)));
    expect(values.size).toBeGreaterThanOrEqual(SECRET_VALUES.length - 4); // the planted ones, plus what real flows wrote
    const text = await everything();
    for (const value of values) expect(text.includes(value), `a value under a secret key came out: ${value.slice(0, 12)}…`).toBe(false);
  });

  it('the CSV export is redacted the same way, and holds no internal person id', async () => {
    await t.stepUp(DIRECTOR);
    const r = await t.as(DIRECTOR).get(`${API}/audit/export?from=2026-09-01&to=2026-09-30`).expect(200);
    for (const value of SECRET_VALUES) expect(r.text.includes(value), value.slice(0, 10)).toBe(false);
    expect(r.text).not.toContain(director);
    expect(r.text).not.toContain(cto);
  });

  it('the real rows of real flows are there and carry no secret (the refusal, the holiday, the confirm-again)', async () => {
    const today = await search(DIRECTOR, { rawAction: 'settings.holiday.created', recordType: 'holiday' });
    expect(itemsOf(today).some((i) => i.summary === 'Added a holiday')).toBe(true);
    const step = await search(DIRECTOR, { rawAction: 'auth.step_up', empId: DIRECTOR });
    expect(step.body.total).toBeGreaterThanOrEqual(1);
    const refusal = await search(DIRECTOR, { rawAction: 'access.denied', empId: DEV });
    expect(itemsOf(refusal)[0]).toMatchObject({ action: 'denied', outcome: 'denied', module: 'Access' });
  });
});

// -------------------------------------------------------------------------------------------------------- a viewer with less

describe('a person who is given audit.view but not the finance and pay rights never sees those rows', () => {
  let granted: Array<{ roleId: string; permissionId: string }> = [];

  beforeAll(async () => {
    const role = await prisma.role.findUniqueOrThrow({ where: { key: 'employee' } });
    for (const key of ['audit.view', 'audit.export']) {
      const permission = await prisma.permission.findUniqueOrThrow({ where: { key } });
      await prisma.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
      granted.push({ roleId: role.id, permissionId: permission.id });
    }
  });

  afterAll(async () => {
    for (const g of granted) await prisma.rolePermission.delete({ where: { roleId_permissionId: g } });
    granted = [];
  });

  it('finance, payroll and employee-pay rows are gone from the page AND from the total; ordinary rows stay', async () => {
    const window = { from: '2026-10-10', to: '2026-10-12', pageSize: 500 };
    const asDirector = await search(DIRECTOR, window);
    const asDev = await search(DEV, window);
    expect(asDev.status).toBe(200);
    const devActions = itemsOf(asDev).map((i) => i.rawAction);
    expect(devActions).not.toContain('finance.entry.approved');
    expect(devActions).not.toContain('payroll.run.approved');
    expect(devActions).not.toContain('employee.pay.updated');
    expect(devActions).toContain('org.level.changed');
    expect(asDev.body.total).toBe(asDirector.body.total - 3); // the total does not count what they may not see
    expect((await search(DEV, { ...window, module: 'Ledger' })).body.total).toBe(0);
    expect((await search(DEV, { ...window, rawAction: 'payroll.run.approved' })).body.total).toBe(0);
    expect((await search(DEV, { ...window, q: 'JE-2026-0301' })).body.total).toBe(0); // not even by searching for it
  });

  it('a person at level 5 who somehow holds audit.export is refused 403 export_level_not_allowed, before any confirm-again, and it is audited', async () => {
    await prisma.session.updateMany({ where: { employee: { empId: DEV } }, data: { stepUpAt: null } });
    const before = await prisma.auditLog.count({ where: { action: 'audit.exported', targetType: 'audit' } });
    const r = await t.as(DEV).get(`${API}/audit/export?from=2026-10-10&to=2026-10-12`);
    expect([r.status, r.body.code]).toEqual([403, 'export_level_not_allowed']);
    expect(r.text).not.toContain('JE-2026');
    await t.stepUp(DEV);
    expect((await t.as(DEV).get(`${API}/audit/export?from=2026-10-10&to=2026-10-12`)).body.code).toBe('export_level_not_allowed'); // confirming does not help
    expect(await prisma.auditLog.count({ where: { action: 'audit.exported', targetType: 'audit' } })).toBe(before);
    const denied = await prisma.auditLog.findMany({ where: { action: 'access.denied', reason: 'export_level_not_allowed', actor: { empId: DEV } } });
    expect(denied.length).toBeGreaterThanOrEqual(2);
    expect(denied[0]).toMatchObject({ outcome: 'denied', targetType: 'audit', details: { attempted: 'audit.export', level: 5 } });
  });
});

// ------------------------------------------------------------------------------------------------------------------- integrity

describe('GET /audit/integrity', () => {
  const notChained = async (): Promise<number> => (await prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM audit_log l WHERE NOT EXISTS (SELECT 1 FROM audit_chain c WHERE c.audit_id = l.id)`)[0].n;

  it('says never_checked before any check, with no head, to the Owner, the Director and the CTO', async () => {
    for (const who of [OWNER, DIRECTOR, CTO]) {
      const r = await t.as(who).get(`${API}/audit/integrity`).expect(200);
      expect(r.body).toEqual({ status: 'never_checked', ok: true, checkedAt: null, rows: 0, headSeq: null, headHash: null, checkAgeHours: null, waitingRows: await notChained() });
      expect(r.headers['cache-control']).toBe('private, no-store');
    }
  });

  it('after a check it says ok with the head (the anchor), the same to all three', async () => {
    await chain.chainPending();
    const check = await chain.verify('manual');
    expect(check.ok).toBe(true);
    for (const who of [OWNER, DIRECTOR, CTO]) {
      const r = await t.as(who).get(`${API}/audit/integrity`).expect(200);
      expect(auditIntegrityViewSchema.safeParse(r.body).success).toBe(true);
      expect(r.body).toMatchObject({ status: 'ok', ok: true, rows: check.rows, headSeq: check.headSeq, headHash: check.headHash });
      expect(typeof r.body.checkedAt).toBe('string');
      expect(r.body.checkAgeHours).toBe(0);
      expect(r.body.waitingRows).toBe(await notChained());
      expect(r.body).not.toHaveProperty('newestBrokenAt');
    }
  });

  it('after a failed check it says broken, where and why: the CTO sees that too, and still never a row', async () => {
    await prisma.auditIntegrityCheck.create({ data: { source: 'manual', ok: false, rowsChecked: 900, headSeq: 900, headHash: 'a'.repeat(64), brokenAtSeq: 57, reason: 'hash_mismatch', checkedAt: new Date(Date.now() + 1000) } });
    for (const who of [OWNER, DIRECTOR, CTO]) {
      const r = await t.as(who).get(`${API}/audit/integrity`).expect(200);
      expect(auditIntegrityViewSchema.safeParse(r.body).success).toBe(true);
      expect(r.body).toMatchObject({ status: 'broken', ok: false, brokenAt: 57, reason: 'hash_mismatch', rows: 900 });
      expect(JSON.stringify(r.body)).not.toMatch(/JE-2026|ACV-|summary|action/);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------- the export

describe('GET /audit/export', () => {
  const Q = 'from=2026-10-10&to=2026-10-12';
  const exportUrl = `${API}/audit/export?${Q}`;
  const forgetStepUp = (empId: string) => prisma.session.updateMany({ where: { employee: { empId } }, data: { stepUpAt: null } });
  const exportedRows = () => prisma.auditLog.findMany({ where: { action: 'audit.exported', targetType: 'audit' }, orderBy: { occurredAt: 'asc' }, include: { actor: { select: { empId: true } } } });

  it('without a recent confirm-again: 403 step_up_required, nothing in the answer, the attempt is audited, nothing is exported', async () => {
    await forgetStepUp(DIRECTOR);
    const before = (await exportedRows()).length;
    const r = await t.as(DIRECTOR).get(exportUrl);
    expect([r.status, r.body.code]).toEqual([403, 'step_up_required']);
    expect(r.text).not.toMatch(/JE-2026|HIGHLY|seq,at/);
    expect((await exportedRows()).length).toBe(before);
    const denied = await prisma.auditLog.findMany({ where: { action: 'access.denied', reason: 'step_up_required', targetType: 'audit', actor: { empId: DIRECTOR } } });
    expect(denied).toHaveLength(1);
    expect(denied[0]).toMatchObject({ outcome: 'denied', targetId: '2026-10-10..2026-10-12', details: { attempted: 'audit.export' } });
  });

  it('a request that can never work is a 400 before anybody is asked to confirm again', async () => {
    await forgetStepUp(DIRECTOR);
    for (const q of ['from=2026-13-45', 'from=2026-10-12&to=2026-10-10', 'module=Nowhere', 'format=pdf']) {
      const r = await t.as(DIRECTOR).get(`${API}/audit/export?${q}`);
      expect([q, r.status]).toEqual([q, 400]);
    }
  });

  it('after confirming: a CSV download with the byte-order mark, the exact HIGHLY CONFIDENTIAL watermark as line 1 and the columns as line 2', async () => {
    await t.stepUp(DIRECTOR);
    const before = t.clock.now();
    const r = await t.as(DIRECTOR).get(exportUrl).expect(200);
    const after = t.clock.now();
    expect(r.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(r.headers['content-disposition']).toBe('attachment; filename="audit-2026-10-10-2026-10-12-HIGHLY-CONFIDENTIAL.csv"');
    expect(r.headers['cache-control']).toBe('private, no-store');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.text.charCodeAt(0)).toBe(0xfeff);
    const lines = r.text.slice(1).split('\r\n');
    expect(lines[0]).toMatch(/^"HIGHLY CONFIDENTIAL, exported by ACV-0003 on \d{1,2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2} \(Pakistan time\)"$/);
    expect([watermarkLine(DIRECTOR, before, 'highly_confidential'), watermarkLine(DIRECTOR, after, 'highly_confidential')].map((w) => `"${w}"`)).toContain(lines[0]);
    expect(lines[1]).toBe(COLUMNS);
    const rows = parseCsv(r.text.slice(1));
    expect(rows.length - 2).toBe(WINDOW_ROWS); // the ten rows planted for 10 to 12 October, and the eleven hostile ones of the 12th
  });

  it('holds the rows of the filter, redacted like the search, newest first, with the chain fields', async () => {
    await chain.chainPending();
    await t.stepUp(DIRECTOR);
    const r = await t.as(DIRECTOR).get(`${API}/audit/export?from=2026-10-10&to=2026-10-11`).expect(200);
    const rows = parseCsv(r.text.slice(1)).slice(2);
    const searched = itemsOf(await search(DIRECTOR, { from: '2026-10-10', to: '2026-10-11', pageSize: 500 }));
    expect(rows).toHaveLength(searched.length);
    expect(rows.map((c) => c[8])).toEqual(searched.map((i) => i.recordId ?? ''));
    const approved = rows.find((c) => c[5] === 'finance.entry.approved')!;
    expect(approved.slice(2, 12)).toEqual(['ACV-0003', 'Ledger', 'approve', 'finance.entry.approved', 'success', 'journal_entry', 'JE-2026-0301', 'Approved journal entry JE-2026-0301', 'Checked the invoice', 'Amount: 1000 → 1500; Status: pending → posted']);
    expect(approved[0]).toMatch(/^\d+$/);
    expect(approved[12]).toMatch(/^[0-9a-f]{64}$/);
    expect(approved[13]).toMatch(/^[0-9a-f]{64}$/);
  });

  it('formulas are neutralised in every cell, also the full-width forms and the ones hidden behind spaces and control characters', async () => {
    await t.stepUp(DIRECTOR);
    const r = await t.as(DIRECTOR).get(`${API}/audit/export?from=2026-10-12&to=2026-10-12&module=Settings`).expect(200);
    const rows = parseCsv(r.text.slice(1)).slice(2);
    const probes = rows.filter((c) => /^CSV-\d+$/.test(c[8]));
    expect(probes).toHaveLength(csvInjection.length);
    const plain = (text: string) => [...text].filter((ch) => ch.codePointAt(0)! > 0x20).join('');
    for (const c of probes) {
      const reason = c[10];
      // a cell that a spreadsheet could read as a formula starts with an apostrophe instead
      expect(reason.startsWith("'"), JSON.stringify(reason)).toBe(true);
      expect(plain(reason.slice(1)), JSON.stringify(reason)).toBe(plain(csvInjection[Number(c[8].slice(4))])); // what follows the apostrophe is the original text, unchanged
    }
    for (const c of rows) for (const cell of c) expect(startsLikeFormula(cell), JSON.stringify(cell)).toBe(false);
  });

  it('writes ONE audit row audit.exported per file with the format, the row count and the closed filters (and the days as its target): never the data, never the search text or a record value', async () => {
    const rows = await exportedRows();
    expect(rows.length).toBeGreaterThanOrEqual(3);
    const first = rows.find((r) => r.targetId === '2026-10-10..2026-10-12')!;
    expect(first).toMatchObject({ actor: { empId: DIRECTOR }, targetType: 'audit', outcome: 'success' });
    expect(first.details).toEqual({ format: 'csv', rows: WINDOW_ROWS, from: '2026-10-10', to: '2026-10-12' });
    for (const row of rows) {
      expect(() => auditExportedDetailsSchema.parse(row.details), JSON.stringify(row.details)).not.toThrow();
      expect(JSON.stringify(row)).not.toMatch(/JE-2026|Checked the invoice|HYPERLINK|argon2|Bearer/);
    }
  });

  it('records the export for activity with the row count, and the large-export alert fires at the threshold', async () => {
    const threshold = (largeExportRows: number) => prisma.systemSetting.update({ where: { section: 'alert-rules' }, data: { values: { outsideHours: false, largeExportRows } } });
    const largeExportAlerts = () => prisma.securityAlert.findMany({ where: { employee: { empId: DIRECTOR }, kind: 'large_export' } });
    const url = `${API}/audit/export?from=2026-10-10&to=2026-10-12&module=Settings`;
    /** Exports once and gives the number of data rows in the file. */
    const exportOnce = async () => {
      await t.stepUp(DIRECTOR);
      const r = await t.as(DIRECTOR).get(url).expect(200);
      return parseCsv(r.text.slice(1)).length - 2;
    };
    // The exports of the tests above are still waiting to be delivered: deliver them now, while the threshold is far away.
    await settle();
    expect(await largeExportAlerts()).toHaveLength(0);

    const rows = await exportOnce();
    expect(rows).toBeGreaterThanOrEqual(5);
    await threshold(rows + 1); // one row short of the threshold
    await settle();
    expect(await largeExportAlerts()).toHaveLength(0);

    await threshold(rows); // exactly the threshold
    expect(await exportOnce()).toBe(rows);
    await settle();
    const events = await prisma.activityEvent.findMany({ where: { employee: { empId: DIRECTOR }, action: 'export', module: 'Audit' }, orderBy: { occurredAt: 'asc' } });
    const last = events.at(-1)!;
    expect(last.details).toMatchObject({ rows, format: 'csv', route: 'GET /audit/export' });
    expect(last.description).toBe(`Exported ${rows} rows of audit (CSV)`);
    const alerts = await largeExportAlerts();
    expect(alerts).toHaveLength(1);
    const expected = largeExportAlert({ rows, module: 'Audit', dataKind: 'employee' });
    expect(alerts[0]).toMatchObject({ rule: expected.rule, details: expected.details });
    await threshold(100000);
  });

  it('the Owner may export too (level 1), with their own Emp-ID in the watermark; the CTO and others may not', async () => {
    await t.stepUp(OWNER);
    const r = await t.as(OWNER).get(exportUrl).expect(200);
    expect(parseCsv(r.text.slice(1))[0][0]).toMatch(/^HIGHLY CONFIDENTIAL, exported by ACV-0001 on /);
    for (const who of [CTO, FINANCE, SALES, DEV, SQA]) expect((await t.as(who).get(exportUrl)).status, who).toBe(403);
    expect((await exportedRows()).at(-1)!.actor?.empId).toBe(OWNER);
  });
});

// ----------------------------------------------------------------------------------------------------------- hostile queries

describe('a hostile query value never gives a 500', () => {
  const PARAMS = ['empId', 'module', 'action', 'rawAction', 'recordType', 'recordId', 'outcome', 'from', 'to', 'q', 'page', 'pageSize', 'format', 'id'];
  const VALUES = [
    "'", '"', '\\', '%', '_', '%00', '\u0000', 'a\u0000b', '\u0001\u0002', ' ', '', 'x'.repeat(5000), '../../etc/passwd', '<script>alert(1)</script>', '{"$gt":""}', '[]', '{}',
    'NaN', 'Infinity', '-1', '0', '99999999999999999999', '1e308', '0x10', 'true', 'null', 'undefined', '😀😀😀', String.fromCharCode(0x202e), '％', 'ＡＣＶ－０００３',
    "ACV-0003'; DROP TABLE audit_log; --", '2026-02-30', '0000-00-00', '9999-99-99', '2026-10-1', 'system', 'SYSTEM', '__proto__', 'constructor', '$$', '${7*7}', '%s%s%s', '\r\nSet-Cookie: x=1',
  ];
  const statusOk = (s: number) => s === 200 || s === 400;

  it('GET /audit answers 200 or 400 for every parameter with every nasty value', async () => {
    const bad: string[] = [];
    for (const param of PARAMS) {
      for (const value of VALUES) {
        const r = await t.as(DIRECTOR).get(`${API}/audit?${param}=${encodeURIComponent(value)}`);
        if (!statusOk(r.status)) bad.push(`${param}=${JSON.stringify(value).slice(0, 40)} -> ${r.status}`);
        if (r.status === 400) expect(r.body.message).toBe('Validation failed');
      }
    }
    expect(bad).toEqual([]);
  }, 180000);

  it('repeated and nested forms of a parameter are 200 or 400 too', async () => {
    for (const qs of ['empId=ACV-0003&empId=ACV-0004', 'q=a&q=b&q=c', 'page=1&page=2', 'q[]=x', 'q[a]=1', 'empId[$ne]=1', 'pageSize=5&pageSize=1000', '__proto__[x]=1', 'q=%E0%A4%A', 'q=%ED%A0%80']) {
      const r = await t.as(DIRECTOR).get(`${API}/audit?${qs}`);
      expect([qs, statusOk(r.status)]).toEqual([qs, true]);
    }
  });

  it('GET /audit/export answers 200, 400 or 403 for every parameter with the nastiest values (never a 500, never a stack trace)', async () => {
    const bad: string[] = [];
    await t.stepUp(DIRECTOR);
    for (const param of PARAMS) {
      for (const value of ["'", '%', '\u0000', 'x'.repeat(300), '../x', '<b>', '2026-02-30', '99999999999999999999', '😀', '\\', 'NaN', '-1']) {
        const r = await t.as(DIRECTOR).get(`${API}/audit/export?${param}=${encodeURIComponent(value)}`);
        if (![200, 400, 403].includes(r.status)) bad.push(`${param}=${JSON.stringify(value).slice(0, 30)} -> ${r.status}`);
        expect(r.text).not.toMatch(/at .*\.ts:\d+|node_modules|PrismaClient/);
      }
    }
    expect(bad).toEqual([]);
  }, 300000);
});

// ------------------------------------------------------------------------------------------------------------------ the cap

describe('the export cap', () => {
  it('exactly 20,000 rows are allowed and the file says so; 20,001 are a clear 400 too_many_rows with nothing exported and nothing written', async () => {
    await prisma.$executeRawUnsafe(`INSERT INTO audit_log (occurred_at, action, target_type, target_id) SELECT '2026-08-01T00:00:00Z'::timestamptz + g * interval '1 second', 'test.edge.created', 'edge_probe', 'E-' || g FROM generate_series(1, 20000) g`);
    await prisma.$executeRawUnsafe(`INSERT INTO audit_log (occurred_at, action, target_type, target_id) SELECT '2026-07-01T00:00:00Z'::timestamptz + g * interval '1 second', 'test.bulk.created', 'bulk_probe', 'B-' || g FROM generate_series(1, 20001) g`);
    const before = (await prisma.auditLog.findMany({ where: { action: 'audit.exported', targetType: 'audit' } })).length;

    await t.stepUp(DIRECTOR);
    const ok = await t.as(DIRECTOR).get(`${API}/audit/export?rawAction=test.edge.created`).expect(200);
    const rows = parseCsv(ok.text.slice(1));
    expect(rows.length - 2).toBe(20000);
    const written = await prisma.auditLog.findMany({ where: { action: 'audit.exported', targetType: 'audit' }, orderBy: { occurredAt: 'asc' } });
    expect(written).toHaveLength(before + 1);
    expect(written.at(-1)!.details).toEqual({ format: 'csv', rows: 20000, rawAction: 'test.edge.created' });

    await t.stepUp(DIRECTOR);
    const tooMany = await t.as(DIRECTOR).get(`${API}/audit/export?rawAction=test.bulk.created`);
    expect([tooMany.status, tooMany.body.code]).toEqual([400, 'too_many_rows']);
    expect(tooMany.body.message).toMatch(/Narrow the dates/);
    expect(tooMany.text).not.toMatch(/B-\d+|HIGHLY|seq,at/);
    expect(await prisma.auditLog.count({ where: { action: 'audit.exported', targetType: 'audit' } })).toBe(before + 1);

    // narrowing the filter brings it under the cap again
    await t.stepUp(DIRECTOR);
    const narrowed = await t.as(DIRECTOR).get(`${API}/audit/export?rawAction=test.bulk.created&recordId=B-1`).expect(200);
    expect(parseCsv(narrowed.text.slice(1)).length - 2).toBe(1);
  }, 300000);
});
