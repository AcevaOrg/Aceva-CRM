import { describe, expect, it } from 'vitest';
import { CORE_TABLES, listedTables, missingCoreTables } from './restore-core-tables';

const header = [
  ';',
  '; Archive created at 2026-11-25 20:52:15',
  ';     dbname: aceva_test',
  ';     TOC Entries: 450',
  ';     Format: CUSTOM',
  ';',
  '; Selected TOC Entries:',
  ';',
];

function listing(tables: readonly string[], extra: string[] = []): string {
  const lines = [...header, '5; 2615 3080486 SCHEMA - public aceva_app', '1022; 1247 3081113 TYPE public activity_action aceva_app'];
  tables.forEach((name, i) => lines.push(`${200 + i}; 1259 31${i} TABLE public ${name} aceva_app`));
  tables.forEach((name, i) => lines.push(`${5000 + i}; 0 31${i} TABLE DATA public ${name} aceva_app`));
  lines.push(...extra);
  return lines.join('\n');
}

describe('listedTables', () => {
  it('reads table and table data lines, with the schema, and ignores everything else', () => {
    const found = listedTables(listing(['employees', 'audit_log'], ['300; 1259 99 SEQUENCE public some_seq aceva_app', '400; 2606 77 CONSTRAINT public employees employees_pkey aceva_app']));
    expect([...found.tables].sort()).toEqual(['public.audit_log', 'public.employees']);
    expect([...found.withData].sort()).toEqual(['public.audit_log', 'public.employees']);
  });

  it('reads a quoted name and does not mistake TABLE DATA for TABLE', () => {
    const found = listedTables(['9; 1259 1 TABLE public "Odd ""Name""" aceva_app', '10; 0 1 TABLE DATA public "Odd ""Name""" aceva_app'].join('\n'));
    expect([...found.tables]).toEqual(['public.Odd "Name"']);
    expect([...found.withData]).toEqual(['public.Odd "Name"']);
  });

  it('works with Windows line endings and an empty text', () => {
    expect([...listedTables(listing(['employees']).replace(/\n/g, '\r\n')).tables]).toEqual(['public.employees']);
    expect(listedTables('').tables.size).toBe(0);
  });
});

describe('missingCoreTables', () => {
  it('is empty when every core table is listed', () => {
    expect(missingCoreTables(listing([...CORE_TABLES, 'tasks']))).toEqual([]);
  });

  it('names exactly the core tables that are missing', () => {
    expect(missingCoreTables(listing(CORE_TABLES.filter((t) => t !== 'audit_log' && t !== 'roles')))).toEqual(['roles', 'audit_log']);
    expect(missingCoreTables(listing([]))).toEqual([...CORE_TABLES]);
  });

  it('does not count a table in another schema, or only its data, or a look-alike name', () => {
    const wrongSchema = listing([], ['1; 1259 1 TABLE other employees aceva_app']);
    expect(missingCoreTables(wrongSchema)).toContain('employees');
    const dataOnly = [...header, '5; 0 1 TABLE DATA public employees aceva_app'].join('\n');
    expect(missingCoreTables(dataOnly)).toContain('employees');
    expect(missingCoreTables(listing(['employees_old']))).toContain('employees');
  });
});
