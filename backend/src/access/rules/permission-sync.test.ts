import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { DUTY_SEEDS, PERMISSION_KEYS, ROLE_SEEDS } from '../../../prisma/permission-catalogue';

/**
 * The guard that keeps the two permission files in step: the server's catalogue (backend/prisma/permission-catalogue.ts)
 * and the screens' copy (frontend/src/lib/auth/permissions.ts). It also checks the access matrix of the final company
 * structure for the keys of Modules 10 to 12, so a later change to either file cannot quietly give Finance an export,
 * the CTO the audit rows or the Owner a backup button.
 */

interface FrontendPermissions {
  PERMISSIONS: string[];
  ROLE_PERMISSIONS: Record<string, string[]>;
  DUTY_PERMISSIONS: Record<string, string[]>;
}

/** The frontend file is TypeScript for the browser: compile it in memory and read the real lists (spreads included). */
function loadFrontendPermissions(): FrontendPermissions {
  const file = resolve(process.cwd(), '../frontend/src/lib/auth/permissions.ts');
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const module = { exports: {} as Record<string, unknown> };
  const noImports = (name: string): never => {
    throw new Error(`frontend/src/lib/auth/permissions.ts must not import runtime code (it imports ${name})`);
  };
  new Function('module', 'exports', 'require', outputText)(module, module.exports, noImports);
  const loaded = module.exports as unknown as FrontendPermissions;
  return { PERMISSIONS: [...loaded.PERMISSIONS], ROLE_PERMISSIONS: loaded.ROLE_PERMISSIONS, DUTY_PERMISSIONS: loaded.DUTY_PERMISSIONS };
}

const frontend = loadFrontendPermissions();

/** The frontend calls the level 5 role `developer`; the database role key is `employee`. */
const FRONTEND_ROLE_FOR: Record<string, string> = { owner: 'owner', director: 'director', cto: 'cto', sales: 'sales', finance: 'finance', employee: 'developer' };

/**
 * Keys on which the two files differed when this test was written. Nothing is excluded: M1 to M9 behaviour is not changed
 * here. If a key ever has to be listed, write the reason next to it and report it.
 */
const KNOWN_DIFFERENCES = new Set<string>();

const sorted = (list: Iterable<string>): string[] => [...new Set(list)].sort();
const without = (list: Iterable<string>): string[] => sorted(list).filter((key) => !KNOWN_DIFFERENCES.has(key));

describe('permission files stay in step (backend catalogue and frontend list)', () => {
  it('both files name the same permission keys, and none twice', () => {
    expect(new Set(PERMISSION_KEYS).size).toBe(PERMISSION_KEYS.length);
    expect(new Set(frontend.PERMISSIONS).size).toBe(frontend.PERMISSIONS.length);
    expect(without(frontend.PERMISSIONS)).toEqual(without(PERMISSION_KEYS));
  });

  it('every key is written as module.action', () => {
    for (const key of PERMISSION_KEYS) expect(key, key).toMatch(/^[a-z]+\.[a-z_]+$/);
  });

  it('every role and duty list uses only keys of the catalogue', () => {
    const known = new Set(PERMISSION_KEYS);
    for (const role of ROLE_SEEDS) for (const key of role.permissions) expect(known.has(key), `${role.key}: ${key}`).toBe(true);
    for (const duty of DUTY_SEEDS) for (const key of duty.permissions) expect(known.has(key), `${duty.key}: ${key}`).toBe(true);
    const knownFrontend = new Set(frontend.PERMISSIONS);
    for (const [role, keys] of Object.entries(frontend.ROLE_PERMISSIONS)) for (const key of keys) expect(knownFrontend.has(key), `${role}: ${key}`).toBe(true);
    for (const [duty, keys] of Object.entries(frontend.DUTY_PERMISSIONS)) for (const key of keys) expect(knownFrontend.has(key), `${duty}: ${key}`).toBe(true);
  });

  it('both files name the same roles and the same duties', () => {
    expect(sorted(ROLE_SEEDS.map((role) => FRONTEND_ROLE_FOR[role.key] ?? role.key))).toEqual(sorted(Object.keys(frontend.ROLE_PERMISSIONS)));
    expect(sorted(DUTY_SEEDS.map((duty) => duty.key))).toEqual(sorted(Object.keys(frontend.DUTY_PERMISSIONS)));
  });

  for (const role of ROLE_SEEDS) {
    it(`role ${role.key} holds the same permissions in both files`, () => {
      const screens = frontend.ROLE_PERMISSIONS[FRONTEND_ROLE_FOR[role.key] ?? role.key] ?? [];
      expect(without(screens)).toEqual(without(role.permissions));
    });
  }

  for (const duty of DUTY_SEEDS) {
    it(`duty ${duty.key} holds the same permissions in both files`, () => {
      expect(without(frontend.DUTY_PERMISSIONS[duty.key] ?? [])).toEqual(without(duty.permissions));
    });
  }
});

type Persona = 'owner' | 'director' | 'cto' | 'finance' | 'finance_without_duty' | 'sales' | 'employee';
const PERSONAS: Persona[] = ['owner', 'director', 'cto', 'finance', 'finance_without_duty', 'sales', 'employee'];

type Source = (persona: Persona) => Set<string>;

const backendSource: Source = (persona) => {
  const role = persona === 'finance_without_duty' ? 'finance' : persona;
  const keys = new Set(ROLE_SEEDS.find((seed) => seed.key === role)?.permissions ?? []);
  if (persona === 'finance') for (const key of DUTY_SEEDS.find((duty) => duty.key === 'finance')?.permissions ?? []) keys.add(key);
  return keys;
};

const frontendSource: Source = (persona) => {
  const role = persona === 'finance_without_duty' ? 'finance' : persona;
  const keys = new Set(frontend.ROLE_PERMISSIONS[FRONTEND_ROLE_FOR[role] ?? role] ?? []);
  if (persona === 'finance') for (const key of frontend.DUTY_PERMISSIONS.finance ?? []) keys.add(key);
  return keys;
};

/**
 * The access matrix of the final structure (spec 2.2, restated for Modules 10 to 12). One row per key: who holds it.
 * "finance" is the Finance role WITH the Finance duty, "finance_without_duty" the same role without it (sees nothing).
 */
const HELD_BY: Record<string, Persona[]> = {
  'statements.view': ['owner', 'director', 'finance'],
  'statements.export': ['owner', 'director'],
  'sheet.view': ['owner', 'director', 'finance'],
  'sheet.import': ['finance'],
  'insights.view': ['owner', 'director', 'finance'],
  'finance.view': ['owner', 'director', 'finance'],
  'finance.export': ['owner', 'director'],
  'finance.entry_create': ['finance'],
  'finance.entry_approve': ['owner', 'director'],
  'finance.close': ['finance'],
  'finance.close_approve': ['director'],
  'finance.reopen': ['director'],
  'finance.authority_manage': ['director'],
  'audit.view': ['owner', 'director'],
  'audit.export': ['owner', 'director'],
  'backup.view': ['owner', 'director', 'cto'],
  'backup.manage': ['director', 'cto'],
  'settings.view': ['owner', 'director', 'cto'],
  'settings.manage': ['director'],
  'performance.weights': ['director'],
  // Subscriptions: only the Director adds and changes them; the Director and the Finance duty record a month's cost.
  'subscriptions.manage': ['director'],
  'subscriptions.cost': ['director', 'finance'],
};

describe.each([
  ['backend catalogue', backendSource],
  ['frontend list', frontendSource],
] as const)('access matrix of the final structure, %s', (_name, source) => {
  for (const [key, holders] of Object.entries(HELD_BY)) {
    it(`${key} is held by ${holders.join(', ')} and nobody else`, () => {
      const actual = PERSONAS.filter((persona) => source(persona).has(key));
      expect(actual).toEqual(PERSONAS.filter((persona) => holders.includes(persona)));
    });
  }

  it('Finance prepares and never approves, exports or reads the audit log, and cannot run a backup', () => {
    const finance = source('finance');
    for (const key of ['finance.export', 'audit.export', 'audit.view', 'backup.manage', 'finance.close_approve', 'finance.entry_approve', 'statements.export', 'settings.manage']) {
      expect(finance.has(key), key).toBe(false);
    }
  });

  it('a Finance person without the Finance duty sees no finance, statement, sheet or insight screen', () => {
    const bare = source('finance_without_duty');
    for (const key of ['finance.view', 'statements.view', 'sheet.view', 'sheet.import', 'insights.view', 'finance.entry_create', 'finance.close']) {
      expect(bare.has(key), key).toBe(false);
    }
  });

  it('the CTO sees no finance data and no audit rows, but runs backups', () => {
    const cto = source('cto');
    for (const key of ['finance.view', 'statements.view', 'sheet.view', 'insights.view', 'audit.view', 'audit.export', 'finance.export']) {
      expect(cto.has(key), key).toBe(false);
    }
    expect(cto.has('backup.manage')).toBe(true);
  });

  it('the Owner only views: no key that changes settings, approves a close or starts a backup', () => {
    const owner = source('owner');
    for (const key of ['settings.manage', 'finance.close_approve', 'finance.reopen', 'finance.authority_manage', 'backup.manage', 'finance.entry_create', 'finance.close', 'performance.weights']) {
      expect(owner.has(key), key).toBe(false);
    }
  });

  it('the Director prepares no finance item (maker-checker keeps a second person)', () => {
    const director = source('director');
    expect(director.has('finance.entry_create')).toBe(false);
    expect(director.has('finance.close')).toBe(false);
  });

  it('Sales and developers hold none of the keys of Modules 10 to 12', () => {
    for (const persona of ['sales', 'employee'] as const) {
      const keys = source(persona);
      for (const key of Object.keys(HELD_BY)) expect(keys.has(key), `${persona}: ${key}`).toBe(false);
    }
  });
});
