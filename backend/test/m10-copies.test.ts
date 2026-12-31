import type { FinancialStatementCopyContent, FinancialStatementCopyView } from '@aceva/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, type TestApp } from './helpers/app';
import { API, DIRECTOR, FINANCE, OWNER } from './helpers/finance-fixtures';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/** Module 10: edited copies of the statements. A copy is a document a person changes by hand and deletes; the books stay as they are. */
const DEV1 = 'ACV-0006';
const COPIES = `${API}/statement-copies`;

const content: FinancialStatementCopyContent = {
  sections: [
    {
      title: 'Revenue',
      lines: [
        { key: 'acc:1', code: '4000', label: '=Sales', depth: 1, amount: '150000.00' },
        { key: 'sub:revenue', label: 'Total revenue', depth: 0, amount: '150000.00', isSubtotal: true },
      ],
    },
  ],
};
const NEW_COPY = { type: 'income', from: '2026-09-01', to: '2026-09-30', title: 'September for the bank', content, autoTotals: true };

let t: TestApp;
let prisma: PrismaClient;
let id = '';

const auditOf = (action: string) => prisma.auditLog.findMany({ where: { action }, select: { targetId: true, details: true, actor: { select: { empId: true } } } });
const books = () => Promise.all([prisma.journalEntry.count(), prisma.journalLine.count(), prisma.statementSnapshot.count(), prisma.statementFinal.count()]);

beforeAll(async () => {
  t = await createTestApp();
  prisma = createTestPrisma();
  await t.signInAll();
}, 300000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('edited copies of a statement', () => {
  it('the Director saves a copy; it is listed and audited without amounts; the books do not change', async () => {
    const before = await books();
    const res = await t.as(DIRECTOR).post(COPIES).send(NEW_COPY);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const view = res.body as FinancialStatementCopyView;
    id = view.id;
    expect(view).toMatchObject({ type: 'income', title: 'September for the bank', version: 1, createdByEmpId: DIRECTOR, updatedByEmpId: DIRECTOR, content });
    expect(await books()).toEqual(before);

    const list = await t.as(OWNER).get(`${COPIES}?type=income`).expect(200);
    expect(list.body).toEqual([expect.objectContaining({ id, title: 'September for the bank', from: '2026-09-01', to: '2026-09-30' })]);
    expect((await t.as(OWNER).get(`${COPIES}?type=equity`).expect(200)).body).toEqual([]);

    const audit = await auditOf('statements.copy_created');
    expect(audit).toEqual([{ targetId: 'income:2026-09-01..2026-09-30', details: { copyId: id, version: 1 }, actor: { empId: DIRECTOR } }]);
  });

  it('Finance changes it; saving from an old version is refused', async () => {
    const changed = { sections: [{ title: 'Revenue', lines: [{ ...content.sections[0].lines[0], amount: '175000.00' }] }] };
    const res = await t.as(FINANCE).patch(`${COPIES}/${id}`).send({ title: 'September, corrected', content: changed, autoTotals: false, version: 1 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ title: 'September, corrected', version: 2, autoTotals: false, createdByEmpId: DIRECTOR, updatedByEmpId: FINANCE, content: changed });

    const stale = await t.as(DIRECTOR).patch(`${COPIES}/${id}`).send({ title: 'x', content, autoTotals: true, version: 1 });
    expect([stale.status, stale.body.code]).toEqual([409, 'version_conflict']);
  });

  it('the Owner reads but cannot write; a developer does not see the screen at all', async () => {
    await t.as(OWNER).get(`${COPIES}/${id}`).expect(200);
    for (const attempt of [
      t.as(OWNER).post(COPIES).send(NEW_COPY),
      t.as(OWNER).patch(`${COPIES}/${id}`).send({ title: 'x', content, autoTotals: true, version: 2 }),
      t.as(OWNER).delete(`${COPIES}/${id}`),
    ]) {
      const r = await attempt;
      expect([r.status, r.body.code]).toEqual([403, 'not_allowed']);
    }
    expect((await t.as(DEV1).get(COPIES)).status).toBe(404);
    expect((await t.as(DEV1).post(COPIES).send(NEW_COPY)).status).toBe(404);
  });

  it('refuses amounts that are not money, nameless lines and unknown statements', async () => {
    const line = content.sections[0].lines[0];
    for (const bad of [{ ...line, amount: 'abc' }, { ...line, amount: '12' }, { ...line, label: '  ' }]) {
      await t.as(DIRECTOR).post(COPIES).send({ ...NEW_COPY, content: { sections: [{ title: 'Revenue', lines: [bad] }] } }).expect(400);
    }
    await t.as(DIRECTOR).post(COPIES).send({ ...NEW_COPY, type: 'trial-balance' }).expect(400);
    const backwards = await t.as(DIRECTOR).post(COPIES).send({ ...NEW_COPY, from: '2026-09-30', to: '2026-09-01' });
    expect([backwards.status, backwards.body.code]).toEqual([400, 'invalid_range']);
  });

  it('exports after confirming again, and the file says it is an edited copy', async () => {
    await prisma.session.updateMany({ where: { employee: { empId: DIRECTOR } }, data: { stepUpAt: null } });
    expect((await t.as(DIRECTOR).get(`${COPIES}/${id}/export`)).body.code).toBe('step_up_required');
    await t.stepUp(DIRECTOR);
    const csv = await t.as(DIRECTOR).get(`${COPIES}/${id}/export`).expect(200);
    expect(csv.headers['content-disposition']).toContain('statements-income-2026-09-01-2026-09-30-edited-copy-HIGHLY-CONFIDENTIAL.csv');
    expect(csv.text).toContain('Edited copy: September, corrected');
    expect(csv.text).toContain('Edited copy, not the books');
    expect(csv.text).toContain("'=Sales"); // a label that looks like a formula is made harmless
    expect(csv.text).toContain('175000.00');
    const page = await t.as(DIRECTOR).get(`${COPIES}/${id}/export?format=html`).expect(200);
    expect(page.text).toContain('Edited copy: September, corrected');
    // Finance may edit, but exporting stays with the Owner and the Director, as for the statements
    expect((await t.as(FINANCE).get(`${COPIES}/${id}/export`)).status).toBe(404);
  });

  it('a delete hides the copy and keeps who deleted it', async () => {
    await t.as(FINANCE).delete(`${COPIES}/${id}`).expect(200);
    expect((await t.as(DIRECTOR).get(COPIES).expect(200)).body).toEqual([]);
    expect((await t.as(DIRECTOR).get(`${COPIES}/${id}`)).status).toBe(404);
    expect((await t.as(DIRECTOR).delete(`${COPIES}/${id}`)).status).toBe(404);
    const row = await prisma.statementCopy.findUniqueOrThrow({ where: { id } });
    expect(row.deletedAt).not.toBeNull();
    expect((await auditOf('statements.copy_deleted')).map((a) => a.actor?.empId)).toEqual([FINANCE]);
  });
});
