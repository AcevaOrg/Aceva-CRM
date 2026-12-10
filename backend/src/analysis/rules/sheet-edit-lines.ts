/**
 * Line mapping for the spreadsheet edit and the correction (Module 11, design 5.4). Pure: no Nest, no Prisma, no database.
 *
 * `sheet-edit-rules.ts` works on lines written as plain decimal strings. The service reads lines from the database (decimals, UUIDs)
 * and writes them through `JournalService` (the draft edit takes Emp-IDs, a new draft takes UUIDs and decimals). These functions do
 * that translation and nothing else, so the rules stay free of the storage types and the translation is tested on its own.
 *
 * One thing is worth knowing. When the PKR sides of a foreign-currency entry differ by a few paisa after rounding, Module 9 adds a note to
 * the largest line: "<text> (PKR rounding adjusted by 0.01)", or the bare note when the line had no text. Editing or copying that line
 * and preparing it again would add a SECOND note, so the note is taken off when the lines are read and Module 9 puts it back when (and
 * only when) the new amounts still need it.
 */
import { dec, money, type Decimal, type DecimalInput } from '../../common/money';
import type { DraftLine, EntryLineFacts } from './sheet-edit-rules';

/** A line as the database holds it (the decimals may be Prisma decimals or strings). */
export interface StoredLine {
  id: string;
  lineNo: number;
  accountId: string;
  description: string | null;
  debit: DecimalInput;
  credit: DecimalInput;
  baseDebit: DecimalInput;
  baseCredit: DecimalInput;
  partyId: string | null;
  /** The employee the line is tagged with (UUID). */
  employeeId: string | null;
}

const WHOLE_NOTE = /^PKR rounding adjusted by \d+\.\d{2}$/;
const TRAILING_NOTE = / \(PKR rounding adjusted by \d+\.\d{2}\)$/;

/** The text of a line without the rounding note Module 9 may have added ("" and the bare note give null). */
export function withoutRoundingNote(description: string | null): string | null {
  if (description === null) return null;
  if (WHOLE_NOTE.test(description)) return null;
  return description.replace(TRAILING_NOTE, '');
}

/** The lines of an entry as the edit rules read them (strings with two decimals, no rounding note). */
export function lineFactsOf(lines: readonly StoredLine[]): EntryLineFacts[] {
  return [...lines]
    .sort((a, b) => a.lineNo - b.lineNo)
    .map((l) => ({
      id: l.id,
      lineNo: l.lineNo,
      accountId: l.accountId,
      description: withoutRoundingNote(l.description),
      debit: money(l.debit),
      credit: money(l.credit),
      baseDebit: money(l.baseDebit),
      baseCredit: money(l.baseCredit),
      partyId: l.partyId,
      employeeId: l.employeeId,
    }));
}

/** One line of the body of `JournalService.update` (it takes Emp-IDs, not UUIDs). */
export interface UpdateLine {
  accountId: string;
  description?: string;
  debit: string;
  credit: string;
  partyId?: string;
  empId?: string;
}

/** The edited lines of a draft as `JournalService.update` takes them. `empIdOf` turns an employee UUID into an Emp-ID. */
export function updateLinesOf(lines: readonly DraftLine[], empIdOf: (employeeId: string) => string | undefined): UpdateLine[] {
  return [...lines]
    .sort((a, b) => a.lineNo - b.lineNo)
    .map((l) => {
      const empId = l.employeeId === null ? undefined : empIdOf(l.employeeId);
      if (l.employeeId !== null && empId === undefined) throw new Error('A line is tagged with an employee that is not known');
      return {
        accountId: l.accountId,
        ...(l.description !== null ? { description: l.description } : {}),
        debit: l.debit,
        credit: l.credit,
        ...(l.partyId !== null ? { partyId: l.partyId } : {}),
        ...(empId !== undefined ? { empId } : {}),
      };
    });
}

/** One line of a new draft as `JournalService.createDraftTx` takes it (decimals; the PKR amounts are worked out by the normal rule). */
export interface NewDraftLine {
  accountId: string;
  description: string | null;
  debit: Decimal;
  credit: Decimal;
  partyId: string | null;
  employeeId: string | null;
}

/** The lines of the corrected copy as `createDraftTx` takes them. */
export function draftLinesOf(lines: readonly DraftLine[]): NewDraftLine[] {
  return [...lines]
    .sort((a, b) => a.lineNo - b.lineNo)
    .map((l) => ({
      accountId: l.accountId,
      description: l.description,
      debit: dec(l.debit),
      credit: dec(l.credit),
      partyId: l.partyId,
      employeeId: l.employeeId,
    }));
}

/** The longest text of one change in the audit row (a description can be long; the row only has to say what changed). */
export const AUDIT_CHANGE_TEXT_MAX = 120;

function shortText(text: string): string {
  const chars = [...text];
  return chars.length <= AUDIT_CHANGE_TEXT_MAX ? text : `${chars.slice(0, AUDIT_CHANGE_TEXT_MAX - 3).join('')}...`;
}

/** The changes of a correction as the audit row lists them: line number, field, old value, new value (long text cut). */
export function auditEditsOf(changes: ReadonlyArray<{ lineNo: number; field: string; from: string; to: string }>): Array<{ lineNo: number; field: string; from: string; to: string }> {
  return changes.map((c) => ({ lineNo: c.lineNo, field: c.field, from: shortText(c.from), to: shortText(c.to) }));
}
