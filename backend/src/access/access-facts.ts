import { Prisma } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

type Db = PrismaService | Prisma.TransactionClient;

/**
 * The three facts every request needs about the person making it, each read with ONE statement.
 *
 * Why not Prisma's nested `select`? Prisma loads each level of related records in its own round trip to the database, one
 * after the other: the same lookups took 3 steps (login state), 2 steps (the person) and 5 steps (permissions). To a hosted
 * database far away every step costs 70 to 400 ms, so these checks alone cost more than a second on EVERY request.
 * One statement is one step. Nothing is cached: the data is read fresh on every call, as before, and the callers still apply
 * the same rules to it (AuthStateService, PermissionService, AccessGuard). The parity test
 * (test/access-facts.test.ts) checks each result against the old nested Prisma queries for every person.
 */

/** A json column comes back parsed from the driver; this also accepts text, so a driver change cannot silently empty it. */
function list<T>(value: unknown): T[] {
  if (value === null || value === undefined) return [];
  if (typeof value === 'string') return JSON.parse(value) as T[];
  return value as T[];
}

export interface AuthFacts {
  status: string;
  levelNumber: number;
  hasCredential: boolean;
  mustChangePassword: boolean;
  loginDisabledAt: Date | null;
  lockedAt: Date | null;
  mustEnrollTwoFactor: boolean;
  totpConfirmedAt: Date | null;
  /** Current duties only (not ended). */
  duties: { key: string; requiresTwoFactor: boolean }[];
}

/** What AuthStateService works from: the person's login state, or null when there is no such person. */
export async function loadAuthFacts(db: Db, employeeId: string): Promise<AuthFacts | null> {
  const rows = await db.$queryRaw<
    Array<{
      status: string;
      level_number: number;
      has_credential: boolean;
      must_change_password: boolean | null;
      login_disabled_at: Date | null;
      locked_at: Date | null;
      must_enroll_two_factor: boolean | null;
      totp_confirmed_at: Date | null;
      duties: unknown;
    }>
  >`
    SELECT e.status::text AS status,
           l.number AS level_number,
           (c.employee_id IS NOT NULL) AS has_credential,
           c.must_change_password,
           c.login_disabled_at,
           c.locked_at,
           c.must_enroll_two_factor,
           t.confirmed_at AS totp_confirmed_at,
           (SELECT COALESCE(json_agg(json_build_object('key', d.key, 'requiresTwoFactor', d.requires_two_factor)), '[]'::json)
              FROM employee_duties ed JOIN duties d ON d.id = ed.duty_id
             WHERE ed.employee_id = e.id AND ed.ended_at IS NULL) AS duties
      FROM employees e
      JOIN levels l ON l.id = e.level_id
      LEFT JOIN credentials c ON c.employee_id = e.id
      LEFT JOIN totp_secrets t ON t.employee_id = e.id
     WHERE e.id = ${employeeId}::uuid`;
  const row = rows[0];
  if (!row) return null;
  return {
    status: row.status,
    levelNumber: Number(row.level_number),
    hasCredential: row.has_credential,
    mustChangePassword: row.must_change_password ?? false,
    loginDisabledAt: row.login_disabled_at,
    lockedAt: row.locked_at,
    mustEnrollTwoFactor: row.must_enroll_two_factor ?? false,
    totpConfirmedAt: row.totp_confirmed_at,
    duties: list<{ key: string; requiresTwoFactor: boolean }>(row.duties),
  };
}

export interface AccessFacts {
  levelNumber: number;
  /** Permission keys of the role. */
  rolePermissions: string[];
  /** Current duties (not ended) with the permission keys each one gives. */
  duties: { key: string; requiresTwoFactor: boolean; permissions: string[] }[];
}

/** What PermissionService works from, or null when there is no such person. */
export async function loadAccessFacts(db: Db, employeeId: string): Promise<AccessFacts | null> {
  const rows = await db.$queryRaw<Array<{ level_number: number; role_permissions: unknown; duties: unknown }>>`
    SELECT l.number AS level_number,
           (SELECT COALESCE(json_agg(p.key), '[]'::json)
              FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
             WHERE rp.role_id = e.role_id) AS role_permissions,
           (SELECT COALESCE(json_agg(json_build_object(
                     'key', d.key,
                     'requiresTwoFactor', d.requires_two_factor,
                     'permissions', (SELECT COALESCE(json_agg(p2.key), '[]'::json)
                                       FROM duty_permissions dp JOIN permissions p2 ON p2.id = dp.permission_id
                                      WHERE dp.duty_id = d.id))), '[]'::json)
              FROM employee_duties ed JOIN duties d ON d.id = ed.duty_id
             WHERE ed.employee_id = e.id AND ed.ended_at IS NULL) AS duties
      FROM employees e
      JOIN levels l ON l.id = e.level_id
     WHERE e.id = ${employeeId}::uuid`;
  const row = rows[0];
  if (!row) return null;
  return {
    levelNumber: Number(row.level_number),
    rolePermissions: list<string>(row.role_permissions),
    duties: list<{ key: string; requiresTwoFactor: boolean; permissions: string[] }>(row.duties),
  };
}

export interface ActorFacts {
  id: string;
  empId: string;
  fullName: string;
  status: string;
  levelNumber: number;
  roleKey: string;
}

/** Who the Emp-ID of a session is (the guard's "actor"), or null when there is no such person. */
export async function loadActorFacts(db: Db, empId: string): Promise<ActorFacts | null> {
  const rows = await db.$queryRaw<Array<{ id: string; emp_id: string; full_name: string; status: string; level_number: number; role_key: string }>>`
    SELECT e.id::text AS id, e.emp_id, e.full_name, e.status::text AS status, l.number AS level_number, r.key AS role_key
      FROM employees e
      JOIN levels l ON l.id = e.level_id
      JOIN roles r ON r.id = e.role_id
     WHERE e.emp_id = ${empId}`;
  const row = rows[0];
  if (!row) return null;
  return { id: row.id, empId: row.emp_id, fullName: row.full_name, status: row.status, levelNumber: Number(row.level_number), roleKey: row.role_key };
}
