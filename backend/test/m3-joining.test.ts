import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../src/generated/prisma/client';
import { PermissionService } from '../src/access/permission.service';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

const OWNER = 'ACV-0001'; // the CEO / Founder / Owner: sees the requests, hires nobody
const DIRECTOR = 'ACV-0003'; // authorizes hires, and hires directly at Levels 3 to 5
const CTO = 'ACV-0004';
let HR = ''; // test-only HR officer (not in the demo seed), see helpers/people.ts
const FINANCE = 'ACV-0010';
const DEV1 = 'ACV-0006';

let t: TestApp;
let prisma: PrismaClient;

beforeAll(async () => {
  t = await createTestApp();
  await t.signInAll();
  HR = t.fixtures.HR;
  prisma = createTestPrisma();
});
afterAll(async () => {
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

let counter = 0;
const newHire = (overrides: Record<string, unknown> = {}) => {
  counter++;
  return {
    name: `New Hire ${counter}`,
    designation: 'Software Developer',
    departmentId: 'dep-eng',
    officeId: 'off-khi',
    officialEmail: `new.hire${counter}@acevatech.com`,
    level: 5,
    reportsToEmpId: CTO,
    joiningDate: '2026-11-01',
    type: 'full_time',
    ...overrides,
  };
};
/** The one-time token in the welcome email's "set your password" link. */
const linkTokenFrom = (mail: string) => decodeURIComponent(mail.match(/reset-password\?token=([\w%.-]+)&welcome=1/)![1]);
const setPassword = (token: string, newPassword: string) => t.anonymous().post('/api/v1/auth/password/reset').send({ token, newPassword });
const employeeCount = () => prisma.employee.count();

/** HR starts the hire; the Director authorizes it. Returns the new Emp-ID. */
async function hire(body: ReturnType<typeof newHire>, approvalBody: Record<string, unknown> = {}) {
  const started = await t.as(HR).post('/api/v1/employees').send(body).expect(201);
  expect(started.body.status).toBe('pending_approval');
  const approved = await t.as(DIRECTOR).post(`/api/v1/hire-requests/${started.body.requestId}/approve`).send(approvalBody).expect(200);
  return { empId: approved.body.empId as string, requestId: started.body.requestId as string };
}

describe('M3 joining: HR starts the hire, the Director authorizes it', () => {
  it('starting a hire creates only a request: no employee, no Emp-ID, no login, no email', async () => {
    const before = await employeeCount();
    const body = newHire();
    const res = await t.as(HR).post('/api/v1/employees').send(body).expect(201);
    expect(res.body).toMatchObject({ status: 'pending_approval', payPending: true });
    expect(res.body.empId).toBeUndefined();
    expect(await employeeCount()).toBe(before);
    expect(t.mailer.lastTo(body.officialEmail)).toBeUndefined();
    expect(await prisma.credential.count({ where: { employee: { officialEmail: body.officialEmail } } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: 'hire.requested', targetId: res.body.requestId } })).toBe(1);
  });

  it('only the Director approves or rejects; the CEO / Founder / Owner, HR (even for their own request) and others cannot', async () => {
    const started = (await t.as(HR).post('/api/v1/employees').send(newHire()).expect(201)).body;
    for (const who of [OWNER, HR, CTO, DEV1, FINANCE]) {
      await t.as(who).post(`/api/v1/hire-requests/${started.requestId}/approve`).send({}).expect(403);
      await t.as(who).post(`/api/v1/hire-requests/${started.requestId}/reject`).send({ reason: 'not allowed to decide' }).expect(403);
    }
    expect((await prisma.hireRequest.findUniqueOrThrow({ where: { id: started.requestId } })).status).toBe('pending');
    await t.anonymous().post(`/api/v1/hire-requests/${started.requestId}/approve`).send({}).expect(401);
  });

  it('approval generates the Emp-ID, creates the login and emails a link to set a password, never a password', async () => {
    const body = newHire();
    const { empId } = await hire(body);
    const last = Math.max(Number(t.fixtures.HR.slice(4)), 14); // the demo roster ends at ACV-0014; the HR officer came next
    expect(empId).toBe(`ACV-${String(last + 1).padStart(4, '0')}`); // the next number, in order
    const mail = t.mailer.lastTo(body.officialEmail)!;
    expect(mail.subject).toBe('Your Aceva work account is ready');
    expect(mail.text).toContain(empId);
    expect(mail.text).toContain('/login');
    expect(mail.text).not.toMatch(/temporary password/i);
    expect(mail.html).toContain('Set your password');
    const token = linkTokenFrom(mail.text);
    const credential = await prisma.credential.findFirstOrThrow({ where: { employee: { empId } } });
    expect(credential.passwordHash.startsWith('$argon2id$')).toBe(true);
    expect(credential.mustChangePassword).toBe(true);
    // one open link, kept only as a hash, good for seven days
    const links = await prisma.passwordResetToken.findMany({ where: { employeeId: credential.employeeId, usedAt: null } });
    expect(links).toHaveLength(1);
    expect(links[0].tokenHash).not.toContain(token);
    expect(Math.round((links[0].expiresAt.getTime() - links[0].createdAt.getTime()) / 86_400_000)).toBe(7);
    expect(JSON.stringify(await prisma.auditLog.findMany({ where: { action: 'hire.approved' } }))).not.toContain(token);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'hire.approved', targetId: empId }, include: { actor: true } });
    expect(audit.actor?.empId).toBe(DIRECTOR); // the authorizer is on record
  });

  it('is integrated with M2: the link sets the password once, and the person signs in with it', async () => {
    const body = newHire();
    const { empId } = await hire(body);
    const token = linkTokenFrom(t.mailer.lastTo(body.officialEmail)!.text);
    await setPassword(token, 'My-Own-Password-2026').expect(200);
    expect((await t.rawLogin({ empId, password: 'My-Own-Password-2026' }).expect(200)).body.status).toBe('ok');
    expect((await prisma.credential.findFirstOrThrow({ where: { employee: { empId } } })).mustChangePassword).toBe(false);
    expect((await setPassword(token, 'Another-Password-2026').expect(400)).body.code).toBe('invalid_or_expired_link');
  });

  it('a new person who asks for a new link ("forgot password") gets the welcome screen again; the old link stops working', async () => {
    const body = newHire();
    const { empId } = await hire(body);
    const first = linkTokenFrom(t.mailer.lastTo(body.officialEmail)!.text);
    await t.anonymous().post('/api/v1/auth/password/forgot').send({ empId }).expect(200);
    const second = linkTokenFrom(t.mailer.lastTo(body.officialEmail)!.text); // still marked welcome=1
    expect(second).not.toBe(first);
    await setPassword(first, 'My-Own-Password-2026').expect(400);
    await setPassword(second, 'My-Own-Password-2026').expect(200);
  });

  it('the authorizer may correct the reporting line; the correction is on record; the rules still apply', async () => {
    const started = (await t.as(HR).post('/api/v1/employees').send(newHire({ level: 5, reportsToEmpId: CTO })).expect(201)).body;
    await t.as(DIRECTOR).post(`/api/v1/hire-requests/${started.requestId}/approve`).send({ reportsToEmpId: DEV1 }).expect(400); // a Level 5 cannot manage a Level 5
    await t.as(DIRECTOR).post(`/api/v1/hire-requests/${started.requestId}/approve`).send({ level: 2 }).expect(400); // never the Director's own level
    const ok = await t.as(DIRECTOR).post(`/api/v1/hire-requests/${started.requestId}/approve`).send({ reportsToEmpId: FINANCE }).expect(200);
    const row = await prisma.employee.findUniqueOrThrow({ where: { empId: ok.body.empId }, include: { reportsTo: true, level: true } });
    expect([row.level.number, row.reportsTo!.empId]).toEqual([5, FINANCE]);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'hire.approved', targetId: ok.body.empId } });
    expect(audit.details).toMatchObject({ requestedBy: expect.any(String), correctedByAuthorizer: true });
  });

  it('a request is decided once: approving twice or after a rejection is refused; a rejection creates nothing', async () => {
    const first = await hire(newHire());
    await t.as(DIRECTOR).post(`/api/v1/hire-requests/${first.requestId}/approve`).send({}).expect(409);
    await t.as(DIRECTOR).post(`/api/v1/hire-requests/${first.requestId}/reject`).send({ reason: 'too late to reject' }).expect(409);

    const before = await employeeCount();
    const started = (await t.as(HR).post('/api/v1/employees').send(newHire()).expect(201)).body;
    await t.as(OWNER).post(`/api/v1/hire-requests/${started.requestId}/reject`).send({ reason: 'The owner tries to decide' }).expect(403); // view only
    await t.as(DIRECTOR).post(`/api/v1/hire-requests/${started.requestId}/reject`).send({ reason: 'No budget this quarter' }).expect(200);
    await t.as(DIRECTOR).post(`/api/v1/hire-requests/${started.requestId}/approve`).send({}).expect(409);
    expect(await employeeCount()).toBe(before);
    expect(await prisma.auditLog.count({ where: { action: 'hire.rejected', targetId: started.requestId } })).toBe(1);
    await t.as(DIRECTOR).post(`/api/v1/hire-requests/${started.requestId}/reject`).send({ reason: 'x' }).expect(400);
    await t.as(DIRECTOR).post('/api/v1/hire-requests/not-a-uuid/approve').send({}).expect(400);
  });

  it('two simultaneous approvals of one request create one employee', async () => {
    const started = (await t.as(HR).post('/api/v1/employees').send(newHire()).expect(201)).body;
    const before = await employeeCount();
    const results = await Promise.all([1, 2].map(() => t.as(DIRECTOR).post(`/api/v1/hire-requests/${started.requestId}/approve`).send({})));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await employeeCount()).toBe(before + 1);
  });

  it('lists requests for the Director, HR and the CEO / Founder / Owner (view) only, without personal details', async () => {
    const withSecrets = newHire({ personal: { cnic: '42201-7654321-3', phone: '+92 300 5551234' } });
    await t.as(HR).post('/api/v1/employees').send(withSecrets).expect(201);
    for (const who of [OWNER, DIRECTOR, HR]) {
      const list = (await t.as(who).get('/api/v1/hire-requests?status=pending').expect(200)).body as Array<{ officialEmail: string }>;
      expect(list.some((r) => r.officialEmail === withSecrets.officialEmail)).toBe(true);
      expect(JSON.stringify(list)).not.toMatch(/42201|5551234|sensitive/i);
    }
    for (const who of [DEV1, CTO, FINANCE]) await t.as(who).get('/api/v1/hire-requests').expect(403);
    const row = await prisma.hireRequest.findFirstOrThrow({ where: { officialEmail: withSecrets.officialEmail } });
    expect(row.sensitiveEncrypted).toMatch(/^v1:/);
    expect(row.sensitiveEncrypted).not.toMatch(/42201|5551234/);
  });
});

describe('M3 joining: who may hire at which level', () => {
  it('HR can only start Level 4 or 5 hires; Level 3 and above are refused', async () => {
    await t.as(HR).post('/api/v1/employees').send(newHire({ level: 3, reportsToEmpId: DIRECTOR })).expect(400);
    await t.as(HR).post('/api/v1/employees').send(newHire({ level: 2 })).expect(400);
    expect(((await t.as(HR).post('/api/v1/employees').send(newHire({ level: 4, departmentId: 'dep-sales', reportsToEmpId: DIRECTOR })).expect(201)).body as { status: string }).status).toBe('pending_approval');
  });

  it('the Director hires directly (no request) at Levels 3 to 5, never at or above their own level', async () => {
    const body = newHire({ level: 3, departmentId: 'dep-eng', reportsToEmpId: DIRECTOR, designation: 'Head of QA' });
    const res = await t.as(DIRECTOR).post('/api/v1/employees').send(body).expect(201);
    expect(res.body).toMatchObject({ status: 'created', welcomeEmailSent: true });
    const row = await prisma.employee.findUniqueOrThrow({ where: { empId: res.body.empId }, include: { level: true, role: true } });
    expect([row.level.number, row.role.key]).toEqual([3, 'cto']); // the default Level 3 role
    await t.as(DIRECTOR).post('/api/v1/employees').send(newHire({ level: 2, reportsToEmpId: OWNER })).expect(400); // not a valid hire level
  });

  it('nobody else can start a hire (the CEO / Founder / Owner, employees, CTO, Finance)', async () => {
    for (const who of [OWNER, DEV1, CTO, FINANCE]) await t.as(who).post('/api/v1/employees').send(newHire()).expect(403);
    expect(await prisma.auditLog.count({ where: { action: 'access.denied', reason: 'hire_not_allowed', actor: { empId: OWNER } } })).toBeGreaterThanOrEqual(1);
  });

  it('validates the request when it is started: departments, managers, rules, email, duplicates', async () => {
    const post = (body: Record<string, unknown>, who = HR) => t.as(who).post('/api/v1/employees').send(body);
    await post(newHire({ departmentId: 'dep-nowhere' })).expect(400);
    await post(newHire({ officeId: 'off-nowhere' })).expect(400);
    await post(newHire({ reportsToEmpId: DEV1 })).expect(400); // a Level 5 employee cannot manage a Level 5 hire
    await post(newHire({ reportsToEmpId: 'ACV-9999' })).expect(404);
    await post(newHire({ officialEmail: 'not-an-email' })).expect(400);
    await post({ name: 'x' }).expect(400);
    await post(newHire({ extraField: true })).expect(400);
    const pending = newHire();
    await post(pending).expect(201);
    await post({ ...pending, name: 'Same Email' }).expect(409); // already waiting for approval
    await prisma.employee.update({ where: { empId: CTO }, data: { status: 'left' } });
    await post(newHire()).expect(400); // the manager has left
    await prisma.employee.update({ where: { empId: CTO }, data: { status: 'active' } });
    const existing = (await prisma.employee.findFirstOrThrow({ where: { empId: DEV1 } })).officialEmail!;
    await post(newHire({ officialEmail: existing }), DIRECTOR).expect(409); // already used by a person (checked on creation)
  });

  it('accepts a personal email: the welcome email goes there and its link sets the password', async () => {
    const body = newHire({ officialEmail: 'New.Person@Gmail.com' });
    const res = await t.as(DIRECTOR).post('/api/v1/employees').send(body).expect(201);
    expect(res.body).toMatchObject({ status: 'created', welcomeEmailSent: true });
    const row = await prisma.employee.findUniqueOrThrow({ where: { empId: res.body.empId } });
    expect(row.officialEmail).toBe('new.person@gmail.com'); // stored in lower case, so the same address cannot be used twice
    await setPassword(linkTokenFrom(t.mailer.lastTo('new.person@gmail.com')!.text), 'My-Own-Password-2026').expect(200);
    expect((await t.rawLogin({ empId: res.body.empId, password: 'My-Own-Password-2026' }).expect(200)).body.status).toBe('ok');
    await t.as(DIRECTOR).post('/api/v1/employees').send(newHire({ officialEmail: 'new.person@gmail.com' })).expect(409);
  });

  it('only the Director enters pay (when hiring directly); HR cannot; personal details and pay are stored encrypted', async () => {
    const withPay = newHire({ pay: { baseSalary: 150000, allowances: 5000, bankName: 'HBL', accountNumber: 'PK55HABB0000123456789' }, personal: { cnic: '42201-7654321-3', phone: '+92 300 5551234' } });
    await t.as(HR).post('/api/v1/employees').send(newHire({ pay: { baseSalary: 1 } })).expect(403);
    const created = await t.as(DIRECTOR).post('/api/v1/employees').send(withPay).expect(201); // the Director hires directly, with pay
    expect(created.body).toMatchObject({ status: 'created', payPending: false });
    const empId = created.body.empId as string;
    const profile = (await t.as(DIRECTOR).get(`/api/v1/employees/${empId}`).expect(200)).body;
    expect(profile.pay).toMatchObject({ salaryOnFile: true, bankName: 'HBL' });
    expect(JSON.stringify(profile)).not.toMatch(/150000|5000\.00/); // the salary is only shown by the logged reveal
    await t.stepUp(DIRECTOR);
    expect((await t.as(DIRECTOR).post(`/api/v1/employees/${empId}/reveal`).send({ field: 'salary' }).expect(200)).body).toEqual({ value: '150000.00', allowances: '5000.00' });
    expect(profile.personal.cnicMasked).toMatch(/^\*+3213$/);
    const raw = await prisma.$queryRaw<Array<{ cnic_encrypted: string; bank_account_encrypted: string }>>`
      SELECT p.cnic_encrypted, y.bank_account_encrypted FROM employee_personal p JOIN employee_pay y USING (employee_id) JOIN employees e ON e.id = p.employee_id WHERE e.emp_id = ${empId}`;
    expect(`${raw[0].cnic_encrypted}${raw[0].bank_account_encrypted}`).not.toMatch(/42201|PK55/);
  });
});

describe('M3 joining: the record, the tree and the Emp-IDs', () => {
  it('puts the approved employee in the one central record: directory, profile, history, reporting tree', async () => {
    const body = newHire({ designation: 'SQA Engineer' });
    const { empId } = await hire(body);
    const listed = ((await t.as(FINANCE).get('/api/v1/employees').expect(200)).body as Array<{ empId: string; name: string }>).find((e) => e.empId === empId)!;
    expect(listed.name).toBe(body.name);
    const profile = (await t.as(DIRECTOR).get(`/api/v1/employees/${empId}`).expect(200)).body;
    expect(profile.job).toMatchObject({ level: 5, reportsTo: CTO, joiningDate: '2026-11-01', type: 'full_time', status: 'active', weeklyCapacityHours: 40 });
    expect(((await t.as(CTO).get('/api/v1/org/team').expect(200)).body as Array<{ empId: string }>).map((m) => m.empId)).toContain(empId);
    await t.as(DEV1).get(`/api/v1/org/team/${empId}`).expect(403);
    const closure = await prisma.reportingClosure.findMany({ where: { descendant: { empId } } });
    expect(closure.map((c) => c.depth).sort()).toEqual([0, 1, 2, 3]); // self, CTO, Director, owner
    expect((await prisma.employmentHistory.findFirstOrThrow({ where: { employee: { empId }, eventType: 'joined' } })).details).toMatchObject({ designation: 'SQA Engineer', reportsTo: CTO });
  });

  it('gives a Sales hire the Sales role, a Finance hire the finance role, and part-time people a lower default capacity', async () => {
    const sales = await hire(newHire({ level: 4, departmentId: 'dep-sales', reportsToEmpId: DIRECTOR, designation: 'Sales Executive' }));
    const row = await prisma.employee.findUniqueOrThrow({ where: { empId: sales.empId }, include: { role: true, level: true } });
    expect([row.level.number, row.role.key]).toEqual([4, 'sales']);
    const finance = await hire(newHire({ level: 4, departmentId: 'dep-fin', reportsToEmpId: DIRECTOR, designation: 'Accountant' }));
    const financeRow = await prisma.employee.findUniqueOrThrow({ where: { empId: finance.empId }, include: { role: true, level: true } });
    expect([financeRow.level.number, financeRow.role.key]).toEqual([4, 'finance']);
    // The Finance duty comes with the hire (the Director authorizes it), so the person can do the finance work at once:
    // prepare entries, close a month, prepare payroll, bill. Approving stays with the Director (maker-checker).
    const director = await prisma.employee.findUniqueOrThrow({ where: { empId: DIRECTOR }, select: { id: true } });
    const duties = await prisma.employeeDuty.findMany({ where: { employeeId: financeRow.id, endedAt: null }, include: { duty: true } });
    expect(duties.map((d) => d.duty.key)).toEqual(['finance']);
    expect(duties[0]).toMatchObject({ reason: 'Hired into Finance', createdBy: director.id });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'duty.assigned', targetId: finance.empId } });
    expect(audit.details).toEqual({ duty: 'finance', automatic: true });
    const can = (permission: string) => t.app.get(PermissionService).can(financeRow.id, permission);
    for (const permission of ['finance.view', 'finance.entry_create', 'finance.close', 'payroll.prepare', 'billing.manage', 'statements.view']) expect(await can(permission), permission).toBe(true);
    for (const permission of ['finance.entry_approve', 'finance.close_approve', 'finance.reopen', 'payroll.approve', 'duty.assign']) expect(await can(permission), permission).toBe(false);
    // ...and nobody else gets a duty from a hire: a Sales hire has none.
    expect(await prisma.employeeDuty.count({ where: { employeeId: row.id } })).toBe(0);
    const intern = await hire(newHire({ type: 'intern' }));
    expect((await t.as(DIRECTOR).get(`/api/v1/employees/${intern.empId}`).expect(200)).body.job.weeklyCapacityHours).toBe(20);
  });

  it('generates unique, increasing Emp-IDs even when many people are approved at the same moment', async () => {
    const requests = await Promise.all(Array.from({ length: 5 }, () => t.as(HR).post('/api/v1/employees').send(newHire())));
    const approvals = await Promise.all(requests.map((r) => t.as(DIRECTOR).post(`/api/v1/hire-requests/${r.body.requestId}/approve`).send({})));
    expect(approvals.every((r) => r.status === 200)).toBe(true);
    const ids = approvals.map((r) => r.body.empId as string);
    expect(new Set(ids).size).toBe(5);
    ids.forEach((id) => expect(id).toMatch(/^ACV-\d{4}$/));
    const missing = await prisma.$queryRaw<Array<{ missing: bigint }>>`
      SELECT count(*) AS missing FROM employees e WHERE NOT EXISTS (SELECT 1 FROM reporting_closure c WHERE c.ancestor_id = e.id AND c.descendant_id = e.id)`;
    expect(Number(missing[0].missing)).toBe(0);
  });

  it('never reuses an Emp-ID after someone leaves', async () => {
    const first = (await hire(newHire())).empId;
    await prisma.employee.update({ where: { empId: first }, data: { status: 'left' } });
    const second = (await hire(newHire())).empId;
    expect(second > first).toBe(true);
    expect(await prisma.employee.count({ where: { empId: first } })).toBe(1);
  });
});

describe('M3 the welcome email can be sent again', () => {
  it('keeps the new employee even if the mail server is down, and resends with a new link', async () => {
    const body = newHire();
    const started = (await t.as(HR).post('/api/v1/employees').send(body).expect(201)).body;
    t.mailer.failing = true;
    const res = await t.as(DIRECTOR).post(`/api/v1/hire-requests/${started.requestId}/approve`).send({}).expect(200);
    t.mailer.failing = false;
    expect(res.body.welcomeEmailSent).toBe(false);
    expect(await prisma.auditLog.count({ where: { action: 'employee.welcome_email_failed', targetId: res.body.empId } })).toBe(1);
    await t.as(DIRECTOR).post(`/api/v1/employees/${res.body.empId}/resend-welcome`).send({}).expect(200);
    const first = linkTokenFrom(t.mailer.lastTo(body.officialEmail)!.text);
    await t.as(DIRECTOR).post(`/api/v1/employees/${res.body.empId}/resend-welcome`).send({}).expect(200);
    const second = linkTokenFrom(t.mailer.lastTo(body.officialEmail)!.text);
    await setPassword(first, 'My-Own-Password-2026').expect(400); // only the newest link works
    await setPassword(second, 'My-Own-Password-2026').expect(200);
    expect((await t.rawLogin({ empId: res.body.empId, password: 'My-Own-Password-2026' }).expect(200)).body.status).toBe('ok');
  });

  it('refuses to resend once the person has chosen their own password, and to unauthorized people', async () => {
    const body = newHire();
    const { empId } = await hire(body);
    await setPassword(linkTokenFrom(t.mailer.lastTo(body.officialEmail)!.text), 'Chosen-Password-2026').expect(200);
    await t.as(DIRECTOR).post(`/api/v1/employees/${empId}/resend-welcome`).send({}).expect(409);
    await t.as(DEV1).post(`/api/v1/employees/${empId}/resend-welcome`).send({}).expect(403);
    await t.as(HR).post(`/api/v1/employees/${DIRECTOR}/resend-welcome`).send({}).expect(403);
  });
});
