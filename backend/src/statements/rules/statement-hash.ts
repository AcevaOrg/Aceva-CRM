/**
 * The content hash of a stored statement (Module 10, design 4.15, rule R18). Pure: no Nest, no Prisma, no database; the only
 * dependency is `node:crypto`.
 *
 * `contentHash({ type, from, to, financeYearStartMonth, sections, checks })` = SHA-256 (64 lowercase hex characters) of the
 * CANONICAL JSON of those six fields: keys sorted at every level, no spaces, an absent (undefined) field left out, strings as JSON
 * strings. Amounts are decimal STRINGS, so no number ever stands for money; the only numbers are whole numbers (`depth` and the
 * finance-year start month), and a number that is not a whole number is refused (it could print differently on another machine).
 * `warnings` and `generatedAt` are not part of it: a warning is advice, `generatedAt` changes on every read.
 *
 *   - the same content with its keys in another order gives the same hash (so the jsonb column, which reorders keys, never breaks it);
 *   - changing one amount, label, check result, date or the finance-year start month gives another hash;
 *   - `verifySnapshot(row)` recomputes the hash of the stored content and compares it with the stored one;
 *   - `integrityOf(row, live)` is the `integrity` object of the answer: `verified` is the full hash above; `liveMatches` compares the
 *     FIGURES of the stored content with those of the statement recomputed from the live books (`figuresFingerprint`), using the
 *     STORED finance-year start month (true normally; false only if an amount changed after the close; a rename never does).
 */
import { createHash } from 'node:crypto';
import type { FinancialStatementCheckView, FinancialStatementSectionView, FinancialStatementType } from '@aceva/contracts';

/** What the hash covers. Extra properties on a view or a row passed in are ignored (only these six are read). */
export interface StatementHashInput {
  type: FinancialStatementType;
  from: string;
  to: string;
  financeYearStartMonth: number;
  sections: readonly FinancialStatementSectionView[];
  checks: readonly FinancialStatementCheckView[];
}

/** A value that can be written canonically. */
type Json = string | boolean | null | number | readonly Json[] | { readonly [key: string]: Json | undefined };

/**
 * The canonical JSON text of a value: object keys sorted (by code unit) at every level, array order kept, no white space. An
 * undefined property is left out (as JSON.stringify does); an undefined array item, a function, a bigint, a non-finite number and
 * a number that is not a whole number are refused with a TypeError.
 */
export function canonicalJson(value: Json | undefined): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isSafeInteger(value)) throw new TypeError(`Only whole numbers can be hashed (amounts are strings), not ${value}`);
      return String(value);
    case 'object': {
      if (Array.isArray(value)) return `[${(value as readonly Json[]).map((item) => canonicalJson(item)).join(',')}]`;
      const record = value as { readonly [key: string]: Json | undefined };
      const parts = Object.keys(record)
        .sort()
        .filter((key) => record[key] !== undefined)
        .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
      return `{${parts.join(',')}}`;
    }
    default:
      throw new TypeError(`A ${typeof value} cannot be hashed`);
  }
}

/** SHA-256 of a text as 64 lowercase hex characters. */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** The hash of a statement's content (design 4.15). */
export function contentHash(input: StatementHashInput): string {
  const picked = {
    type: input.type,
    from: input.from,
    to: input.to,
    financeYearStartMonth: input.financeYearStartMonth,
    sections: input.sections,
    checks: input.checks,
  };
  return sha256Hex(canonicalJson(picked as unknown as Json));
}

/** A stored snapshot or final as the hash needs it: its identity, its stored finance-year start month, content and hash. */
export interface StoredStatement {
  type: FinancialStatementType;
  from: string;
  to: string;
  financeYearStartMonth: number;
  content: { sections: readonly FinancialStatementSectionView[]; checks: readonly FinancialStatementCheckView[] };
  contentSha256: string;
}

const hashOfStored = (row: StoredStatement): string =>
  contentHash({ type: row.type, from: row.from, to: row.to, financeYearStartMonth: row.financeYearStartMonth, sections: row.content.sections, checks: row.content.checks });

/** True when the stored content still hashes to the stored SHA-256 (the stored hash must be the lowercase hex text). */
export function verifySnapshot(row: StoredStatement): boolean {
  return hashOfStored(row) === row.contentSha256;
}

/** The keys of the roll-up lines (headings, subtotals of an account tree, grand totals): they add up lines that are already counted. */
const ROLL_UP_KEY = /^(hdr|sub|total):/;

/**
 * The figures of a statement and nothing else: a SHA-256 of the sorted `[id, amount]` pairs of every line that carries an amount
 * (`id` = the account id, or the fixed key of a line that belongs to no account, such as `eq:shares` or `cf:fx`), plus the two
 * amounts and the pass flag of each check. Labels, codes, depth, notes, section titles, headings and roll-up lines are left out, so
 * renaming an account or moving it in the tree never changes it; any amount that moves does. Only `integrityOf` uses it (the stored
 * `contentHash` still covers everything, for `verified`).
 */
export function figuresFingerprint(content: { sections: readonly FinancialStatementSectionView[]; checks: readonly FinancialStatementCheckView[] }): string {
  const pairs: Array<[string, string]> = [];
  for (const section of content.sections) {
    for (const line of section.lines) {
      if (line.amount === '') continue;
      if (line.accountId === undefined && ROLL_UP_KEY.test(line.key)) continue;
      pairs.push([line.accountId ?? line.key, line.amount]);
    }
  }
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  const checks = content.checks.map((c) => [c.left.amount, c.right.amount, c.pass] as Json);
  return sha256Hex(canonicalJson({ figures: pairs, checks }));
}

/**
 * The `integrity` object of the answer for a snapshot or final. `live` is the statement recomputed from the live books with the
 * stored finance-year start month, or null when it was not recomputed (then `liveMatches` is null). `verified` is the full stored
 * hash; `liveMatches` compares the FIGURES only (see `figuresFingerprint`), so a renamed account never raises a false alarm.
 */
export function integrityOf(row: StoredStatement, live: StatementHashInput | null): { sha256: string; verified: boolean; liveMatches: boolean | null } {
  return { sha256: row.contentSha256, verified: verifySnapshot(row), liveMatches: live === null ? null : figuresFingerprint(live) === figuresFingerprint(row.content) };
}
