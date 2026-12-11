/**
 * The tables a real Aceva backup must hold (Module 12, restore check). Pure.
 *
 * `pg_restore --list` prints one line per object of the dump. A line of a table looks like
 *   `218; 1259 3081296 TABLE public employees aceva_app`
 * (and `5601; 0 3081296 TABLE DATA public employees aceva_app` for its rows). The restore check reads those lines and compares the table
 * names with the list of core tables: a dump that lacks one of them is not a backup of Aceva (a wrong database, an empty one, a damaged
 * list), however many other entries it has.
 */

/**
 * Tables that exist in every Aceva database from Module 1 on, and that matter most: people, roles, the audit log, the ledger and the
 * backup's own history. (Module 12's `backup_runs` is in the migration that created the backup tables, so a copy made by this service
 * always holds it.)
 */
export const CORE_TABLES = ['employees', 'roles', 'permissions', 'audit_log', 'journal_entries', 'ledger_accounts', 'backup_runs'] as const;

const TABLE_LINE = /^\d+;\s+\d+\s+\d+\s+TABLE\s+(?!DATA\s)(\S+)\s+("(?:[^"]|"")+"|\S+)\s/;
const TABLE_DATA_LINE = /^\d+;\s+\d+\s+\d+\s+TABLE DATA\s+(\S+)\s+("(?:[^"]|"")+"|\S+)\s/;

function unquote(name: string): string {
  return name.startsWith('"') && name.endsWith('"') ? name.slice(1, -1).replace(/""/g, '"') : name;
}

export interface ListedTables {
  /** Tables whose definition is in the dump, as `schema.name`. */
  tables: Set<string>;
  /** Tables whose rows are in the dump, as `schema.name`. */
  withData: Set<string>;
}

/** The tables named in the output of `pg_restore --list`. Header lines (starting with ";") and other entries are ignored. */
export function listedTables(listing: string): ListedTables {
  const tables = new Set<string>();
  const withData = new Set<string>();
  for (const raw of listing.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (line === '' || line.startsWith(';')) continue;
    const table = TABLE_LINE.exec(line);
    if (table) {
      tables.add(`${table[1]}.${unquote(table[2])}`);
      continue;
    }
    const data = TABLE_DATA_LINE.exec(line);
    if (data) withData.add(`${data[1]}.${unquote(data[2])}`);
  }
  return { tables, withData };
}

/** The core tables that are NOT in the dump's list (definition missing). Empty when the list is complete. */
export function missingCoreTables(listing: string): string[] {
  const { tables } = listedTables(listing);
  return CORE_TABLES.filter((name) => !tables.has(`public.${name}`));
}
