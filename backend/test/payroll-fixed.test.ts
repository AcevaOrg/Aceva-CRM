import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, type TestApp } from './helpers/app';
import { createEmployee } from './helpers/people';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';
import { API, setSalary } from './payroll-support';

/**
 * Fixed salary payroll through the real HTTP API and the real database (nothing faked).
 * net salary = fixed salary - advance salary - income tax - other deductions; one payroll per month: open -> locked -> paid.
 */
const OWNER = 'ACV-0001';
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const DEV1 = 'ACV-0006';
const DEV2 = 'ACV-0007';
const FINANCE = 'ACV-0010';
const OCT = '2026-10';
const SEP = '2026-09';

let t: TestApp;
let prisma: PrismaClient;
let LEAVER = '';
let JOINER = '';
const lineIds: Record<string, string> = {};

const as = (who: string) => t.as(who);
const binary = (res: import('superagent').Response, cb: (err: Error | null, body: unknown) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};
const download = async (who: string, path: string, status = 200) => {
  const res = await as(who).get(`${API}${path}`).buffer(true).parse(binary).expect(status);
  return { res, body: res.body as Buffer };
};
const month = async (who: string, m: string) => (await as(who).get(`${API}/payroll/months/${m}`).expect(200)).body;
type Line = { id: string; empId: string; name: string; fixedSalary: string; advance: string; tax: string; other: string; deductions: string; net: string; note: string | null; payment: unknown };
const lineOf = (detail: { lines: Line[] }, empId: string): Line => detail.lines.find((l) => l.empId === empId) as Line;

beforeAll(async () => {
  prisma = createTestPrisma();
  t = await createTestApp();
  await t.signInAll();

  await setSalary(prisma, DEV1, '100000');
  await setSalary(prisma, DEV2, '60000');
  await setSalary(prisma, FINANCE, '80000');
  // a leaver (last working day 20 October, final settlement asked for twice by Module 3) and a joiner (15 October)
  const leaver = await createEmployee(prisma, { name: 'Test Leaver' });
  LEAVER = leaver.empId;
  await prisma.employee.update({ where: { id: leaver.id }, data: { status: 'left', lastWorkingDay: new Date('2026-10-20') } });
  await setSalary(prisma, LEAVER, '50000');
  const joiner = await createEmployee(prisma, { name: 'Test Joiner' });
  JOINER = joiner.empId;
  await prisma.employee.update({ where: { id: joiner.id }, data: { joiningDate: new Date('2026-10-15') } });
  await setSalary(prisma, JOINER, '40000');
  for (let i = 0; i < 2; i++) {
    await prisma.outboxEvent.create({ data: { id: randomUUID(), type: 'payroll.final_settlement.requested', version: 1, actor: 'system', payload: { empId: LEAVER, lastWorkingDay: '2026-10-20' } } });
  }
}, 180000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('who may do what', () => {
  it('shows the payroll screens only to people with payroll access: everyone else gets "not found"', async () => {
    for (const who of [DEV1, CTO]) {
      await as(who).get(`${API}/payroll/months`).expect(404);
      await as(who).get(`${API}/payroll/salaries`).expect(404);
      await as(who).post(`${API}/payroll/months`).send({ month: OCT }).expect(404);
    }
    for (const who of [FINANCE, DIRECTOR, OWNER]) await as(who).get(`${API}/payroll/months`).expect(200);
  });

  it('lets only the Finance duty change anything; the Director and the Owner look', async () => {
    for (const who of [DIRECTOR, OWNER]) await as(who).post(`${API}/payroll/months`).send({ month: OCT }).expect(404);
  });

  it('shows everyone their own payslips list and nothing else of payroll', async () => {
    expect((await as(DEV1).get(`${API}/payroll/me`).expect(200)).body).toEqual([]);
  });
});

describe('opening a month', () => {
  it('has a month with no payroll yet answer "none" and counts the people who will be in it', async () => {
    const none = await month(FINANCE, OCT);
    expect(none).toMatchObject({ status: 'none', number: null, lines: [] });
    expect(none.missingEmployees).toBeGreaterThanOrEqual(5);
  });

  it('opens one month once: past or this month only, valid month only, and only when somebody has a salary', async () => {
    expect((await as(FINANCE).post(`${API}/payroll/months`).send({ month: '2030-01' }).expect(400)).body.code).toBe('future_month');
    await as(FINANCE).post(`${API}/payroll/months`).send({ month: '2026-13' }).expect(400);
    await as(FINANCE).post(`${API}/payroll/months`).send({}).expect(400);
    expect((await as(FINANCE).post(`${API}/payroll/months`).send({ month: '2020-01' }).expect(409)).body.code).toBe('no_salaries');

    const opened = (await as(FINANCE).post(`${API}/payroll/months`).send({ month: OCT }).expect(201)).body;
    expect(opened).toMatchObject({ month: OCT, number: 'PR-2026-10', status: 'open', lockedAt: null, missingEmployees: 0 });
    expect((await as(FINANCE).post(`${API}/payroll/months`).send({ month: OCT }).expect(409)).body.code).toBe('month_exists');
  });

  it('puts in it everyone who worked in the month and has a fixed salary, with no deductions yet', async () => {
    const d = await month(FINANCE, OCT);
    const who = d.lines.map((l: { empId: string }) => l.empId);
    for (const empId of [DEV1, DEV2, FINANCE, LEAVER, JOINER]) expect(who, empId).toContain(empId);
    expect(who).not.toContain(CTO); // no fixed salary on file
    const dev1 = lineOf(d, DEV1);
    expect(dev1).toMatchObject({ fixedSalary: '100000.00', advance: '0.00', tax: '0.00', other: '0.00', deductions: '0.00', net: '100000.00', note: null, payment: null });
    expect(dev1.name).toBeTruthy();
    for (const l of d.lines) lineIds[l.empId] = l.id;
    expect(d.totals).toMatchObject({ employees: who.length, deductions: '0.00', paidCount: 0 });
    expect(d.totals.net).toBe(d.totals.fixedSalary);
  });

  it('records the opening and every sensitive view in the audit log, without an amount', async () => {
    expect(await prisma.auditLog.count({ where: { action: 'payroll.month.created' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'payroll.run.viewed' } })).toBeGreaterThanOrEqual(1);
  });
});

describe('the optional deductions', () => {
  it('subtracts advance salary, income tax and other deductions from the fixed salary', async () => {
    const res = await as(FINANCE).patch(`${API}/payroll/months/${OCT}/lines/${lineIds[DEV1]}`).send({ advance: '20000', tax: '4500.50', other: '1500.25', note: 'Advance taken on the 5th' }).expect(200);
    expect(res.body).toMatchObject({ empId: DEV1, fixedSalary: '100000.00', advance: '20000.00', tax: '4500.50', other: '1500.25', deductions: '26000.75', net: '73999.25', note: 'Advance taken on the 5th' });
  });

  it('keeps what is not sent, and zero clears a deduction', async () => {
    const res = await as(FINANCE).patch(`${API}/payroll/months/${OCT}/lines/${lineIds[DEV1]}`).send({ other: '0' }).expect(200);
    expect(res.body).toMatchObject({ advance: '20000.00', tax: '4500.50', other: '0.00', net: '75499.50', note: 'Advance taken on the 5th' });
  });

  it('refuses a deduction that is more than the salary, bad amounts and an empty change', async () => {
    const r = await as(FINANCE).patch(`${API}/payroll/months/${OCT}/lines/${lineIds[DEV2]}`).send({ advance: '70000' }).expect(409);
    expect(r.body.code).toBe('negative_net');
    expect(lineOf(await month(FINANCE, OCT), DEV2).net).toBe('60000.00'); // nothing was saved
    await as(FINANCE).patch(`${API}/payroll/months/${OCT}/lines/${lineIds[DEV2]}`).send({ tax: 'abc' }).expect(400);
    await as(FINANCE).patch(`${API}/payroll/months/${OCT}/lines/${lineIds[DEV2]}`).send({ tax: '-5' }).expect(400);
    await as(FINANCE).patch(`${API}/payroll/months/${OCT}/lines/${lineIds[DEV2]}`).send({}).expect(400);
    await as(FINANCE).patch(`${API}/payroll/months/${OCT}/lines/not-an-id`).send({ tax: '5' }).expect(400);
    await as(FINANCE).patch(`${API}/payroll/months/${OCT}/lines/${randomUUID()}`).send({ tax: '5' }).expect(404);
  });

  it('adds the totals up: net payable = fixed salaries - deductions', async () => {
    await as(FINANCE).patch(`${API}/payroll/months/${OCT}/lines/${lineIds[DEV2]}`).send({ tax: '3000' }).expect(200);
    const d = await month(FINANCE, OCT);
    expect(d.totals).toMatchObject({ advance: '20000.00', tax: '7500.50', other: '0.00', deductions: '27500.50' });
    expect(Number(d.totals.fixedSalary) - Number(d.totals.deductions)).toBeCloseTo(Number(d.totals.net), 2);
    expect(d.totals.fixedSalary).toBe('330000.00');
    expect(d.totals.net).toBe('302499.50');
  });

  it('takes an employee out of an open month, and the month refreshes to bring back and add people', async () => {
    await as(FINANCE).delete(`${API}/payroll/months/${OCT}/lines/${lineIds[JOINER]}`).expect(200);
    expect((await month(FINANCE, OCT)).missingEmployees).toBe(1);
    await setSalary(prisma, DEV2, '65000'); // the Director raised a salary in People
    const refreshed = (await as(FINANCE).post(`${API}/payroll/months/${OCT}/refresh`).expect(200)).body;
    expect(refreshed.missingEmployees).toBe(0);
    const dev2 = lineOf(refreshed, DEV2);
    expect(dev2).toMatchObject({ fixedSalary: '65000.00', tax: '3000.00', net: '62000.00' }); // deductions kept
    lineIds[JOINER] = lineOf(refreshed, JOINER).id;
  });
});

describe('locking a month', () => {
  it('has only a draft payslip for finance, no payment and no report-as-final before the lock', async () => {
    expect((await as(FINANCE).post(`${API}/payroll/months/${OCT}/lines/${lineIds[DEV1]}/pay`).send({ paidOn: '2026-11-02', method: 'cash' }).expect(409)).body.code).toBe('not_locked');
    expect((await as(FINANCE).post(`${API}/payroll/months/${OCT}/pay-all`).send({ paidOn: '2026-11-02', method: 'cash' }).expect(409)).body.code).toBe('not_locked');
    await as(FINANCE).get(`${API}/payroll/months/${OCT}/lines/${lineIds[DEV1]}/payslip`).expect(200).expect('content-disposition', /-draft\.pdf/);
    await as(DEV1).get(`${API}/payroll/me/${OCT}/payslip`).expect(404); // for the employee the month does not exist yet
    expect((await as(DEV1).get(`${API}/payroll/me`).expect(200)).body).toEqual([]);
  });

  it('locks it: the lines are frozen, everyone is told their payslip is ready, the leaver is settled', async () => {
    const locked = (await as(FINANCE).post(`${API}/payroll/months/${OCT}/lock`).expect(200)).body;
    expect(locked).toMatchObject({ status: 'locked', number: 'PR-2026-10' });
    expect(locked.lockedAt).toBeTruthy();
    expect(locked.lockedBy).toMatchObject({ empId: FINANCE });

    expect((await as(FINANCE).patch(`${API}/payroll/months/${OCT}/lines/${lineIds[DEV1]}`).send({ tax: '1' }).expect(409)).body.code).toBe('month_locked');
    expect((await as(FINANCE).delete(`${API}/payroll/months/${OCT}/lines/${lineIds[DEV1]}`).expect(409)).body.code).toBe('month_locked');
    expect((await as(FINANCE).post(`${API}/payroll/months/${OCT}/refresh`).expect(409)).body.code).toBe('month_locked');
    expect((await as(FINANCE).post(`${API}/payroll/months/${OCT}/lock`).expect(409)).body.code).toBe('month_locked');
    // the database itself refuses it too
    await expect(prisma.payrollLine.update({ where: { id: lineIds[DEV1] }, data: { net: '1' } })).rejects.toThrow();
    await expect(prisma.payrollLine.delete({ where: { id: lineIds[DEV1] } })).rejects.toThrow();

    const events = await prisma.outboxEvent.findMany({ where: { type: 'payslip.issued' }, select: { payload: true } });
    const told = events.map((e) => (e.payload as { empId: string }).empId);
    for (const empId of [DEV1, DEV2, FINANCE, LEAVER, JOINER]) expect(told, empId).toContain(empId);
    expect(JSON.stringify(events)).not.toContain('75499.50');

    const settled = await prisma.finalSettlement.findMany({ where: { employee: { empId: LEAVER } } });
    expect(settled).toHaveLength(1);
    expect(settled[0].settledAt).not.toBeNull();
  });

  it('closes the "payroll" item of the month close', async () => {
    const period = (await as(FINANCE).get(`${API}/periods/${OCT}`).expect(200)).body;
    expect(period.checklist.find((c: { key: string }) => c.key === 'payroll_posted')).toMatchObject({ done: true });
  });

  it('shows the employee their payslip, and nobody else\'s', async () => {
    const mine = (await as(DEV1).get(`${API}/payroll/me`).expect(200)).body;
    expect(mine).toEqual([expect.objectContaining({ month: OCT, net: '75499.50', status: 'locked', paidOn: null })]);
    const pdf = await download(DEV1, `/payroll/me/${OCT}/payslip`);
    expect(pdf.res.headers['content-type']).toContain('application/pdf');
    expect(pdf.body.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.body.toString('latin1')).toContain('75,499.50');
    expect(pdf.body.toString('latin1')).not.toContain('65,000.00'); // DEV2's salary
    await as(DEV1).get(`${API}/payroll/months/${OCT}/lines/${lineIds[DEV2]}/payslip`).expect(404); // not a payroll person
    await as(DEV2).get(`${API}/payroll/me/2026-08/payslip`).expect(404);
  });
});

describe('payment tracking', () => {
  it('marks one salary paid with its date, method and reference', async () => {
    expect((await as(FINANCE).post(`${API}/payroll/months/${OCT}/lines/${lineIds[DEV1]}/pay`).send({ paidOn: '2030-01-01', method: 'cash' }).expect(400)).body.code).toBe('future_date');
    await as(FINANCE).post(`${API}/payroll/months/${OCT}/lines/${lineIds[DEV1]}/pay`).send({ paidOn: '2026-11-03', method: 'wire' }).expect(400);
    const paid = (await as(FINANCE).post(`${API}/payroll/months/${OCT}/lines/${lineIds[DEV1]}/pay`).send({ paidOn: '2026-11-03', method: 'bank_transfer', reference: 'TRX-1001' }).expect(200)).body;
    expect(paid.payment).toMatchObject({ paidOn: '2026-11-03', method: 'bank_transfer', reference: 'TRX-1001', recordedBy: { empId: FINANCE } });
    expect((await as(FINANCE).post(`${API}/payroll/months/${OCT}/lines/${lineIds[DEV1]}/pay`).send({ paidOn: '2026-11-03', method: 'cash' }).expect(409)).body.code).toBe('already_paid');
    const d = await month(FINANCE, OCT);
    expect(d.status).toBe('locked');
    expect(d.totals).toMatchObject({ paidCount: 1, paidAmount: '75499.50' });
    expect(Number(d.totals.paidAmount) + Number(d.totals.unpaidAmount)).toBeCloseTo(Number(d.totals.net), 2);
    expect((await as(DEV1).get(`${API}/payroll/me`).expect(200)).body[0]).toMatchObject({ status: 'paid', paidOn: '2026-11-03' });
  });

  it('takes a payment back only with a reason, and marks all the rest at once', async () => {
    await as(FINANCE).post(`${API}/payroll/months/${OCT}/lines/${lineIds[DEV1]}/unpay`).send({}).expect(400);
    await as(FINANCE).post(`${API}/payroll/months/${OCT}/lines/${lineIds[DEV1]}/unpay`).send({ reason: 'no' }).expect(400);
    expect((await as(FINANCE).post(`${API}/payroll/months/${OCT}/lines/${lineIds[DEV2]}/unpay`).send({ reason: 'Not paid at all' }).expect(409)).body.code).toBe('not_paid');
    const back = (await as(FINANCE).post(`${API}/payroll/months/${OCT}/lines/${lineIds[DEV1]}/unpay`).send({ reason: 'Marked by mistake' }).expect(200)).body;
    expect(back.payment).toBeNull();

    const all = (await as(FINANCE).post(`${API}/payroll/months/${OCT}/pay-all`).send({ paidOn: '2026-11-04', method: 'bank_transfer' }).expect(200)).body;
    expect(all.status).toBe('paid');
    expect(all.totals).toMatchObject({ unpaidCount: 0, unpaidAmount: '0.00', paidCount: all.totals.employees });
    expect((await as(FINANCE).post(`${API}/payroll/months/${OCT}/pay-all`).send({ paidOn: '2026-11-04', method: 'cash' }).expect(409)).body.code).toBe('nothing_to_pay');
    expect((await as(FINANCE).get(`${API}/payroll/months`).expect(200)).body[0]).toMatchObject({ month: OCT, status: 'paid' });
  });

  it('writes a paid salary down in the audit log and never lets a paid month be opened again', async () => {
    expect((await as(FINANCE).post(`${API}/payroll/months/${OCT}/reopen`).send({ reason: 'Wrong tax for one person' }).expect(409)).body.code).toBe('salaries_paid');
    await expect(prisma.payrollRun.update({ where: { month: OCT }, data: { stage: 'draft' } })).rejects.toThrow(/paid/);
    for (const action of ['payroll.line.paid', 'payroll.line.unpaid', 'payroll.month.paid_all']) expect(await prisma.auditLog.count({ where: { action } }), action).toBeGreaterThan(0);
    expect(await prisma.auditLog.count({ where: { action: 'payroll.line.unpaid', reason: 'Marked by mistake' } })).toBe(1);
  });
});

describe('opening a locked month again', () => {
  it('needs a reason, keeps it, and makes the month editable again until it is locked once more', async () => {
    await as(FINANCE).post(`${API}/payroll/months`).send({ month: SEP }).expect(201);
    const d = await month(FINANCE, SEP);
    expect(d.lines.length).toBeGreaterThan(0);
    await as(FINANCE).post(`${API}/payroll/months/${SEP}/lock`).expect(200);
    expect((await as(FINANCE).post(`${API}/payroll/months/${OCT.replace('10', '08')}/reopen`).send({ reason: 'Not there at all' }).expect(404)).body.code).toBe('not_found');
    await as(FINANCE).post(`${API}/payroll/months/${SEP}/reopen`).send({}).expect(400);
    const reopened = (await as(FINANCE).post(`${API}/payroll/months/${SEP}/reopen`).send({ reason: 'A deduction was forgotten' }).expect(200)).body;
    expect(reopened).toMatchObject({ status: 'open', lockedAt: null, reopenedNote: 'A deduction was forgotten' });
    expect((await as(FINANCE).post(`${API}/payroll/months/${SEP}/reopen`).send({ reason: 'Already open now' }).expect(409)).body.code).toBe('not_locked');
    await as(FINANCE).patch(`${API}/payroll/months/${SEP}/lines/${reopened.lines[0].id}`).send({ other: '100' }).expect(200);
    expect((await as(FINANCE).post(`${API}/payroll/months/${SEP}/lock`).expect(200)).body.status).toBe('locked');
    expect(await prisma.auditLog.count({ where: { action: 'payroll.month.reopened', reason: 'A deduction was forgotten' } })).toBe(1);
  });
});

describe('reports and the list of salaries', () => {
  it('gives the monthly report as a PDF (default) or a CSV, with the figures of the month', async () => {
    const pdf = await download(FINANCE, `/payroll/months/${OCT}/report`);
    expect(pdf.res.headers['content-type']).toContain('application/pdf');
    expect(pdf.res.headers['content-disposition']).toContain('payroll-2026-10.pdf');
    expect(pdf.body.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.body.toString('latin1')).toContain('Monthly Payroll Report');

    const csv = await download(FINANCE, `/payroll/months/${OCT}/report?format=csv`);
    expect(csv.res.headers['content-type']).toContain('text/csv');
    const text = csv.body.toString('utf8');
    expect(text).toContain('Net salaries payable,307499.50');
    expect(text).toContain(`${DEV1},`);
    await as(FINANCE).get(`${API}/payroll/months/${OCT}/report?format=xls`).expect(400);
    await as(FINANCE).get(`${API}/payroll/months/2026-02/report`).expect(404);
    await as(DEV1).get(`${API}/payroll/months/${OCT}/report`).expect(404);
    expect(await prisma.auditLog.count({ where: { action: 'payroll.report.exported' } })).toBe(2);
  });

  it('gives Finance the payslip of anyone in a locked month, logged', async () => {
    const pdf = await download(FINANCE, `/payroll/months/${OCT}/lines/${lineIds[DEV2]}/payslip`);
    const text = pdf.body.toString('latin1');
    expect(text).toContain('62,000.00');
    expect(text).toContain('Income tax');
    expect(text).not.toContain('Advance salary'); // DEV2 has none
    expect(await prisma.auditLog.count({ where: { action: 'payroll.payslip.downloaded' } })).toBeGreaterThanOrEqual(2);
  });

  it('lists every fixed salary (set in People by the Director) and who has none yet', async () => {
    const rows = (await as(FINANCE).get(`${API}/payroll/salaries`).expect(200)).body as Array<{ empId: string; fixedSalary: string | null }>;
    expect(rows.find((r) => r.empId === DEV1)).toMatchObject({ fixedSalary: '100000.00' });
    expect(rows.find((r) => r.empId === CTO)).toMatchObject({ fixedSalary: null });
    expect(rows.map((r) => r.empId)).not.toContain(LEAVER); // left
    await as(DEV1).get(`${API}/payroll/salaries`).expect(404);
  });
});

describe('confidentiality', () => {
  it('keeps every amount out of the audit log and out of the outbox', async () => {
    const audit = JSON.stringify(await prisma.auditLog.findMany({ select: { action: true, details: true, reason: true } }));
    const outbox = JSON.stringify(await prisma.outboxEvent.findMany({ select: { type: true, payload: true } }));
    for (const amount of ['75499.50', '100000.00', '62000.00', '4500.50', '302499.50', '307499.50', '330000.00', '335000.00']) {
      expect(audit, `audit log holds ${amount}`).not.toContain(amount);
      expect(outbox, `outbox holds ${amount}`).not.toContain(amount);
    }
  });

  it('shows the home page only where the newest month stands, never an amount or a name', async () => {
    const home = (await as(FINANCE).get(`${API}/dashboard/home`).expect(200)).body as { widgets: Array<{ key: string; state: string; data?: { run: unknown } }> };
    const widget = home.widgets.find((w) => w.key === 'payroll_stage');
    expect(widget?.state).toBe('ok');
    expect(widget?.data?.run).toMatchObject({ number: 'PR-2026-10', month: OCT, stage: 'approved', paid: true, next: { action: null } });
    const text = JSON.stringify(widget);
    for (const secret of ['75499.50', '302499.50', 'Ayesha']) expect(text).not.toContain(secret);
  });
});

describe('the Finance duty sets a fixed salary from Payroll', () => {
  const put = (who: string, empId: string, body: object) => as(who).put(`${API}/payroll/salaries/${empId}`).send(body);
  const agreed = { salary: '95000', reason: 'Joining salary agreed' };
  const salaryOf = async (empId: string) => {
    const rows = (await as(FINANCE).get(`${API}/payroll/salaries`).expect(200)).body as Array<{ empId: string; fixedSalary: string | null }>;
    return rows.find((r) => r.empId === empId)?.fixedSalary;
  };

  it('asks for the password again, and saves nothing without it', async () => {
    expect((await put(FINANCE, CTO, agreed).expect(403)).body.code).toBe('step_up_required');
    expect(await salaryOf(CTO)).toBeNull();
  });

  it('sets it, keeps the history, and logs who did it without the amount', async () => {
    await t.stepUp(FINANCE);
    expect((await put(FINANCE, CTO, agreed).expect(200)).body).toEqual({ empId: CTO, fixedSalary: '95000.00' });
    expect(await salaryOf(CTO)).toBe('95000.00');

    const finance = await prisma.employee.findUniqueOrThrow({ where: { empId: FINANCE }, select: { id: true } });
    const history = await prisma.profileChange.findMany({ where: { employee: { empId: CTO }, section: 'pay' } });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ isSensitive: true, reason: agreed.reason, changedBy: finance.id });
    expect(history[0].newValue).not.toContain('95000'); // stored encrypted

    const rows = await prisma.auditLog.findMany({ where: { action: 'employee.pay.updated', targetId: CTO } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: finance.id, reason: agreed.reason });
    expect(JSON.stringify(rows[0].details)).not.toContain('95000');
  });

  it('then puts that person in the payroll of a month with that salary', async () => {
    const opened = (await as(FINANCE).post(`${API}/payroll/months`).send({ month: '2026-08' }).expect(201)).body as { lines: Line[] };
    expect(lineOf(opened, CTO)).toMatchObject({ fixedSalary: '95000.00', net: '95000.00' });
  });

  it('never lets Finance set their own salary', async () => {
    await t.stepUp(FINANCE);
    await put(FINANCE, FINANCE, { salary: '500000', reason: 'A raise for myself' }).expect(403);
    expect(await salaryOf(FINANCE)).toBe('80000.00');
  });

  it('takes a salary and a reason and nothing else', async () => {
    await t.stepUp(FINANCE);
    for (const body of [
      { ...agreed, accountNumber: '1234567890123' },
      { ...agreed, bankName: 'Another bank' },
      { ...agreed, allowances: '5000' },
      { ...agreed, salary: '0' },
      { ...agreed, salary: '-5' },
      { salary: '95000', reason: 'no' },
    ]) {
      await put(FINANCE, CTO, body).expect(400);
    }
    expect((await put(FINANCE, LEAVER, agreed).expect(400)).body.code).toBe('employee_left');
    expect((await put(FINANCE, CTO, agreed).expect(400)).body.code).toBe('nothing_to_change');
    await put(FINANCE, 'ACV-9999', agreed).expect(404);
  });

  it('is for the Finance duty only, and gives no way into the other pay details', async () => {
    const before = await salaryOf(DEV2);
    for (const who of [DIRECTOR, OWNER, DEV1]) await put(who, DEV2, agreed).expect(404);
    await as(FINANCE).patch(`${API}/employees/${DEV2}/pay`).send({ baseSalary: 1, reason: 'Not allowed from People' }).expect(403);
    expect(await salaryOf(DEV2)).toBe(before);
  });
});
