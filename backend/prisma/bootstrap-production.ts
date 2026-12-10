import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createEmployeeRequestSchema, daySchema } from '@aceva/contracts';
import { PrismaPg } from '@prisma/adapter-pg';
import { AuditService, type AuditEntry } from '../src/access/audit.service';
import { PasswordService } from '../src/auth/password.service';
import { pkDate } from '../src/common/pakistan-time';
import { envSchema, type Env } from '../src/config/env';
import { PrismaClient, type Prisma } from '../src/generated/prisma/client';
import { utcPoolConfig } from '../src/prisma/connection';
import type { PrismaService } from '../src/prisma/prisma.service';
import { DEV_CHART } from './seed-cycle3';
import { DEPARTMENTS, DUTIES, LEVELS, PERMISSIONS, ROLES, rebuildReportingClosure } from './seed-data';

/**
 * Production bootstrap: the one-time command that makes a new, migrated database with no people in it usable.
 *
 * It loads reference data and exactly two people, the first Owner and the first Director, both named by the operator.
 * No demo people, no demo password, no demo amounts.
 *
 *   Loaded: levels, the permission catalogue, roles and duties with their permissions (permission-catalogue.ts), the
 *   departments (the application finds Sales and Finance by their codes) and the office(s) the operator names. The
 *   Director also gets the HR and sales-manager duties (the decided company structure).
 *   Already inserted by the migrations: task sizes, performance score weights, the integration connection rows.
 *   Not loaded, because they are company decisions entered in the application: working hours, leave types, holidays,
 *   task projects, finance settings, tax slabs, exchange rates and bank accounts.
 *   The chart of accounts is loaded only with --with-chart-of-accounts, and the accountant has to confirm it.
 *
 * It refuses to run when any employee exists, and writes nothing until --confirm-database names the database it is
 * connected to. Everything is saved in one transaction. The temporary passwords are printed once.
 * Operator steps: docs/PRODUCTION-SETUP.md.
 */

export const BOOTSTRAP_REASON = 'Production bootstrap';
export const CHART_NOTE = '(accountant to confirm)';

export const USAGE = `Usage:
  npm run db:bootstrap -w backend -- --confirm-database <name>
    --owner-name "<full name>" --owner-email <name>@acevatech.com
    --director-name "<full name>" --director-email <name>@acevatech.com
    --office "<office name>" [--office-city "<city>"]
    [--director-office "<office name>"] [--director-office-city "<city>"]
    [--owner-joining-date YYYY-MM-DD] [--director-joining-date YYYY-MM-DD]
    [--with-chart-of-accounts]

Without --confirm-database it only shows which database it is connected to and changes nothing.
The database is the one in DATABASE_URL.`;

/** A refusal with a message for the operator. Nothing was written. */
export class BootstrapRefused extends Error {}

export interface BootstrapPerson {
  name: string;
  /** The official acevatech.com address. */
  email: string;
  office: string;
  officeCity?: string;
  /** YYYY-MM-DD; today in Pakistan when missing. */
  joiningDate?: string;
}

export interface BootstrapOptions {
  /** Must equal current_database() of the connection. */
  confirmDatabase: string;
  owner: BootstrapPerson;
  director: BootstrapPerson;
  withChartOfAccounts?: boolean;
}

export interface BootstrapLogin {
  empId: string;
  role: 'owner' | 'director';
  name: string;
  email: string;
  /** Shown once. Only its hash is stored, and it must be changed at the first sign-in. */
  temporaryPassword: string;
}

export interface BootstrapResult {
  database: string;
  logins: BootstrapLogin[];
  /** Accounts added by --with-chart-of-accounts (0 without it). */
  chartAccounts: number;
}

/** Host and port of a connection URL, for showing to the operator. Never the user name or the password. */
export function databaseHost(url: string): string {
  try {
    return new URL(url).host || '(local socket)';
  } catch {
    return '(unknown host)';
  }
}

/**
 * The user name of a connection URL, never the password. Shown because a hosted database can have the same database name
 * and the same pooler host for different projects, and then only the login (it ends with the project reference) differs.
 */
export function databaseLogin(url: string): string {
  try {
    return decodeURIComponent(new URL(url).username) || '(not in the URL)';
  } catch {
    return '(unknown login)';
  }
}

/** The database the server says this connection opened. */
export async function connectedDatabase(prisma: PrismaClient): Promise<string> {
  const rows = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database()::text AS name`;
  return rows[0].name;
}

/** The same rule as StructureService: an office code is made from its name. */
const officeCode = (name: string) =>
  `off-${name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)}`;

interface CheckedPerson {
  name: string;
  email: string;
  office: { code: string; name: string; city: string | null };
  joiningDate: string;
}

/** The first Owner and Director must use company addresses (the setup guide); employees added later may use personal ones. */
const COMPANY_EMAIL_DOMAIN = '@acevatech.com';

/** The same name and email rules as the joining workflow in the application, plus the company address above. */
function checkPerson(who: 'owner' | 'director', p: BootstrapPerson): CheckedPerson {
  const problem = (what: string, message: string) => new BootstrapRefused(`The ${who}'s ${what} is not accepted: ${message}`);
  const name = createEmployeeRequestSchema.shape.name.safeParse(p.name);
  if (!name.success) throw problem('name', name.error.issues[0].message);
  const email = createEmployeeRequestSchema.shape.officialEmail.safeParse(p.email);
  if (!email.success) throw problem('official email', email.error.issues[0].message);
  // The application accepts any valid email for employees, but the first two accounts are the company's own: they
  // must sit on the company domain, so a typo cannot lock the first Owner out of password reset.
  if (!email.data.endsWith(COMPANY_EMAIL_DOMAIN)) throw problem('official email', `the first accounts must use a ${COMPANY_EMAIL_DOMAIN.slice(1)} address`);
  const office = (p.office ?? '').trim();
  const code = officeCode(office);
  if (office.length < 2 || office.length > 120 || code === 'off-') throw problem('office', 'give a name of 2 to 120 characters with letters or digits');
  const joiningDate = p.joiningDate ?? pkDate(new Date());
  if (!daySchema.safeParse(joiningDate).success) throw problem('joining date', 'write it as YYYY-MM-DD');
  return { name: name.data, email: email.data, office: { code, name: office, city: p.officeCity?.trim() || null }, joiningDate };
}

export async function bootstrapProduction(prisma: PrismaClient, options: BootstrapOptions): Promise<BootstrapResult> {
  const owner = checkPerson('owner', options.owner);
  const director = checkPerson('director', options.director);
  if (owner.email === director.email) throw new BootstrapRefused('The Owner and the Director need two different official email addresses.');
  if (owner.office.code === director.office.code && owner.office.name.toLowerCase() !== director.office.name.toLowerCase()) {
    throw new BootstrapRefused('The two office names are too alike to be two offices. Write the same office the same way.');
  }

  const database = await connectedDatabase(prisma);
  if (options.confirmDatabase !== database) {
    throw new BootstrapRefused(`Nothing was changed. This connection is to the database "${database}", but the confirmation names "${options.confirmDatabase}".`);
  }

  // The application's password rules and Argon2id settings (ARGON2_* when set, else the application's defaults).
  const passwords = new PasswordService({
    ARGON2_MEMORY_KIB: envSchema.shape.ARGON2_MEMORY_KIB.parse(process.env.ARGON2_MEMORY_KIB),
    ARGON2_TIME_COST: envSchema.shape.ARGON2_TIME_COST.parse(process.env.ARGON2_TIME_COST),
    ARGON2_PARALLELISM: envSchema.shape.ARGON2_PARALLELISM.parse(process.env.ARGON2_PARALLELISM),
  } as Env);
  const temporary = async () => {
    const password = passwords.generateTemporaryPassword(20);
    return { password, hash: await passwords.hash(password) };
  };
  const secrets = { owner: await temporary(), director: await temporary() };
  const audit = new AuditService(prisma as unknown as PrismaService);

  const saved = await prisma.$transaction(
    async (tx) => {
      // Nobody else adds an employee while this runs, so the check below stays true until the commit.
      await tx.$executeRaw`LOCK TABLE employees IN EXCLUSIVE MODE`;
      const people = await tx.employee.count();
      if (people > 0) {
        throw new BootstrapRefused(`Nothing was changed. The database "${database}" already has ${people} employee(s); the bootstrap is only for a database with none.`);
      }
      // The system did it: there is nobody to name as the actor yet.
      const record = (entry: Omit<AuditEntry, 'actorId' | 'reason'>) => audit.record({ ...entry, actorId: null, reason: BOOTSTRAP_REASON }, tx);

      const { levels, roles, duties } = await loadAccessData(tx);

      // Departments (no heads: the Director chooses them) and the office(s).
      for (const d of DEPARTMENTS) {
        if (await tx.department.findUnique({ where: { code: d.code }, select: { id: true } })) continue;
        await tx.department.create({ data: { code: d.code, name: d.name } });
        await record({ action: 'org.department.created', targetType: 'department', targetId: d.code, details: { name: d.name, head: null } });
      }
      const offices = new Map<string, string>();
      for (const { office } of [owner, director]) {
        if (offices.has(office.code)) continue;
        const existing = await tx.office.findUnique({ where: { code: office.code }, select: { id: true } });
        const row = existing ?? (await tx.office.create({ data: office, select: { id: true } }));
        offices.set(office.code, row.id);
        if (!existing) await record({ action: 'org.office.created', targetType: 'office', targetId: office.code, details: { name: office.name, city: office.city } });
      }
      const management = await tx.department.findUniqueOrThrow({ where: { code: 'dep-mgmt' }, select: { id: true } });

      const addPerson = async (key: 'owner' | 'director', person: CheckedPerson, manager: { id: string; empId: string } | null, designation: string) => {
        const role = ROLES.find((r) => r.key === key)!;
        const joined = new Date(`${person.joiningDate}T00:00:00.000Z`);
        // No empId: the database takes the next one from its sequence.
        const employee = await tx.employee.create({
          data: {
            fullName: person.name,
            designation,
            departmentId: management.id,
            officeId: offices.get(person.office.code)!,
            officialEmail: person.email,
            levelId: levels.get(role.level)!,
            roleId: roles.get(role.key)!,
            reportsToId: manager?.id ?? null,
            joiningDate: joined,
            employmentType: 'full_time',
            weeklyCapacityHours: 40,
          },
          select: { id: true, empId: true },
        });
        await tx.employmentHistory.create({
          data: { employeeId: employee.id, eventType: 'joined', effectiveOn: joined, details: { designation, reportsTo: manager?.empId ?? null }, reason: BOOTSTRAP_REASON },
        });
        // The same rows the application writes for a new login: a hash only, to be changed at the first sign-in.
        const now = new Date();
        const hash = secrets[key].hash;
        await tx.credential.create({ data: { employeeId: employee.id, passwordHash: hash, mustChangePassword: true, passwordChangedAt: now } });
        await tx.passwordHistory.create({ data: { employeeId: employee.id, passwordHash: hash, createdAt: now } });
        await record({
          action: 'employee.created',
          targetType: 'employee',
          targetId: employee.empId,
          details: { level: role.level, department: 'dep-mgmt', reportsTo: manager?.empId ?? null, bootstrap: true },
        });
        return employee;
      };
      const first = await addPerson('owner', owner, null, 'CEO, Founder and Owner');
      const second = await addPerson('director', director, first, 'Director');

      for (const duty of ['hr', 'sales_manager']) {
        await tx.employeeDuty.create({ data: { employeeId: second.id, dutyId: duties.get(duty)!, reason: BOOTSTRAP_REASON } });
        await record({ action: 'duty.assigned', targetType: 'employee', targetId: second.empId, details: { duty } });
      }
      await rebuildReportingClosure(tx);

      const chartAccounts = options.withChartOfAccounts ? await loadChart(tx, record) : 0;

      await record({
        action: 'system.bootstrap.completed',
        targetType: 'system',
        targetId: database,
        details: { owner: first.empId, director: second.empId, roles: ROLES.length, permissions: PERMISSIONS.length, chartAccounts },
      });
      return { ownerEmpId: first.empId, directorEmpId: second.empId, chartAccounts };
    },
    { maxWait: 15_000, timeout: 120_000 },
  );

  return {
    database,
    chartAccounts: saved.chartAccounts,
    logins: [
      { empId: saved.ownerEmpId, role: 'owner', name: owner.name, email: owner.email, temporaryPassword: secrets.owner.password },
      { empId: saved.directorEmpId, role: 'director', name: director.name, email: director.email, temporaryPassword: secrets.director.password },
    ],
  };
}

/** Levels, permissions, roles and duties, exactly as the permission catalogue lists them. */
async function loadAccessData(tx: Prisma.TransactionClient) {
  for (const l of LEVELS) await tx.level.upsert({ where: { number: l.number }, update: { name: l.name }, create: l });
  const levels = new Map((await tx.level.findMany()).map((l) => [l.number, l.id]));

  // Some migrations already insert a few permission rows, so these are added or brought up to date.
  for (const p of PERMISSIONS) await tx.permission.upsert({ where: { key: p.key }, update: { description: p.description }, create: p });
  const permissions = new Map((await tx.permission.findMany()).map((p) => [p.key, p.id]));
  const permissionIds = (keys: string[]) =>
    keys.map((key) => {
      const id = permissions.get(key);
      if (!id) throw new Error(`The permission catalogue names an unknown permission: ${key}`);
      return id;
    });

  for (const r of ROLES) {
    const data = { name: r.name, isDefault: r.isDefault, levelId: levels.get(r.level)! };
    const role = await tx.role.upsert({ where: { key: r.key }, update: data, create: { key: r.key, ...data } });
    const wanted = permissionIds(r.permissions);
    await tx.rolePermission.deleteMany({ where: { roleId: role.id, permissionId: { notIn: wanted } } });
    await tx.rolePermission.createMany({ data: wanted.map((permissionId) => ({ roleId: role.id, permissionId })), skipDuplicates: true });
  }

  for (const d of DUTIES) {
    const data = { name: d.name, requiresTwoFactor: d.requiresTwoFactor };
    const duty = await tx.duty.upsert({ where: { key: d.key }, update: data, create: { key: d.key, ...data } });
    const wanted = permissionIds(d.permissions);
    await tx.dutyPermission.deleteMany({ where: { dutyId: duty.id, permissionId: { notIn: wanted } } });
    await tx.dutyPermission.createMany({ data: wanted.map((permissionId) => ({ dutyId: duty.id, permissionId })), skipDuplicates: true });
  }

  return {
    levels,
    roles: new Map((await tx.role.findMany()).map((r) => [r.key, r.id])),
    duties: new Map((await tx.duty.findMany()).map((d) => [d.key, d.id])),
  };
}

/**
 * The starting chart of accounts with its system roles and statement roles (Module 10: what each account is in the financial
 * statements; the migration fills accounts that exist already, so a chart loaded afterwards has to say it itself). Every name is
 * marked "(accountant to confirm)". The bank accounts of the development chart are left out: real ones are added in the application with their bank name and number. Equity
 * accounts are always reported to the Owner, as the application requires for every account added to that group.
 */
async function loadChart(tx: Prisma.TransactionClient, record: (entry: Omit<AuditEntry, 'actorId' | 'reason'>) => Promise<void>): Promise<number> {
  const chart = DEV_CHART.filter((a) => !a.isBank);
  for (const a of chart) {
    const name = a.name.endsWith(CHART_NOTE) ? a.name : `${a.name} ${CHART_NOTE}`;
    await tx.ledgerAccount.create({
      data: {
        code: a.code,
        name,
        group: a.group,
        currency: a.currency ?? 'PKR',
        requiresOwnerApproval: a.group === 'equity' || (a.requiresOwnerApproval ?? false),
        systemRole: a.systemRole ?? null,
        statementRole: a.statementRole,
      },
    });
    await record({
      action: 'finance.account.created',
      targetType: 'ledger_account',
      targetId: a.code,
      details: { group: a.group, currency: a.currency ?? 'PKR', name, systemRole: a.systemRole ?? null, statementRole: a.statementRole },
    });
  }
  return chart.length;
}

export function parseBootstrapArgs(argv: string[]) {
  const text = { type: 'string' } as const;
  const flag = { type: 'boolean' } as const;
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      'confirm-database': text,
      'owner-name': text,
      'owner-email': text,
      'owner-joining-date': text,
      'director-name': text,
      'director-email': text,
      'director-joining-date': text,
      office: text,
      'office-city': text,
      'director-office': text,
      'director-office-city': text,
      'with-chart-of-accounts': flag,
      help: flag,
    },
  });
  const directorOffice = values['director-office'];
  return {
    help: !!values.help,
    confirmDatabase: values['confirm-database'],
    withChartOfAccounts: !!values['with-chart-of-accounts'],
    owner: {
      name: values['owner-name'] ?? '',
      email: values['owner-email'] ?? '',
      office: values.office ?? '',
      officeCity: values['office-city'],
      joiningDate: values['owner-joining-date'],
    },
    director: {
      name: values['director-name'] ?? '',
      email: values['director-email'] ?? '',
      office: directorOffice ?? values.office ?? '',
      // The first office's city belongs to the Director only when both work in that office.
      officeCity: values['director-office-city'] ?? (directorOffice === undefined ? values['office-city'] : undefined),
      joiningDate: values['director-joining-date'],
    },
  };
}

async function main(): Promise<void> {
  const args = parseBootstrapArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }
  if (existsSync('.env')) process.loadEnvFile('.env'); // a variable already set in the shell wins
  const url = process.env.DATABASE_URL;
  if (!url) throw new BootstrapRefused('DATABASE_URL is not set.');

  const prisma = new PrismaClient({ adapter: new PrismaPg(utcPoolConfig(url)) });
  try {
    const database = await connectedDatabase(prisma);
    console.log(`Connected to the database "${database}" on ${databaseHost(url)}, as the login "${databaseLogin(url)}".`);
    if (!args.confirmDatabase) {
      throw new BootstrapRefused(`Nothing was changed. If this is the production database you mean, run the same command with: --confirm-database ${database}`);
    }
    const result = await bootstrapProduction(prisma, { ...args, confirmDatabase: args.confirmDatabase });
    console.log(`\nBootstrap finished on "${result.database}".`);
    console.log('Temporary passwords. They are shown ONCE and cannot be read again:\n');
    for (const login of result.logins) {
      console.log(`  ${login.empId}  ${login.role}  ${login.name} <${login.email}>`);
      console.log(`  temporary password: ${login.temporaryPassword}\n`);
    }
    console.log('Each person signs in with the Emp-ID, chooses a new password and then sets up two-step login.');
    if (result.chartAccounts) {
      console.log(`${result.chartAccounts} ledger accounts were added. They are a starting chart only: ACCOUNTANT TO CONFIRM.`);
    } else {
      console.log('No chart of accounts was added.');
    }
    console.log('Next steps: docs/PRODUCTION-SETUP.md');
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1]?.includes('bootstrap-production')) {
  main().catch((error: unknown) => {
    // The message only: an error object can carry connection details.
    const message = error instanceof Error ? error.message : String(error);
    console.error(error instanceof BootstrapRefused ? message : `Bootstrap failed: ${message}\n\n${USAGE}`);
    process.exit(1);
  });
}
