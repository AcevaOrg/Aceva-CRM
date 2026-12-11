/**
 * Line edits and the correction of a posted row (Module 11, design 4.5, 5.4 endpoints 9 and 10, Example C). Pure: no Nest, no Prisma,
 * no database. The service loads the entry, calls these rules and then writes through `JournalService` (which validates again).
 *
 * A DRAFT is edited in place: `assertDraftEditable` then `applyLineEdits`. A POSTED row is never touched. Editing it makes two new
 * drafts in one step (`planCorrection`): a reversal that cancels the original and a corrected copy linked to it (`corrects_id`).
 * Both go to the approver like any entry, and the copy cannot post before the reversal has (`correctionOrderProblem`), or the
 * books would count the entry twice.
 *
 * Errors are `SheetRuleError`s with the codes of the design: `invalid_line`, `wrong_side`, `needs_composer`, `no_change`,
 * `unbalanced_entry`, `invalid_transition`, `not_maker`, `not_correctable`, `already_corrected`, `already_reversed`,
 * `period_closed`, `period_closing`, `invalid_reason`, `invalid_date`, `correction_needs_reversal`.
 *
 * Amounts are in the ENTRY currency (a USD entry is edited in USD; the exchange rate is kept). The PKR amounts of the corrected copy
 * are worked out by the normal Module 9 rule (`JournalService.prepare`), so the lines returned here carry no PKR amounts; the lines
 * of the reversal carry the original PKR amounts swapped, so the two cancel to the paisa.
 */
import type { JournalSource } from '@aceva/contracts';
import { dec, money, sum } from '../../common/money';
import { groupedAmount } from '../../statements/rules/statement-labels';
import { isLiveLink, isRealDay, periodRefusal, sourcePhrase, type EditPeriod, type LinkedEntry, type StoredEntryStatus } from './sheet-rows-rules';
import { sheetBadRequest, sheetConflict, sheetForbidden } from './sheet-rule-error';

/* ------------------------------------------------------------------ constants */

/** The fields of a line a draft edit may change. The account, the client, the employee and the dates are not editable here. */
export const EDITABLE_LINE_FIELDS = ['description', 'debit', 'credit'] as const;
export type EditableLineField = (typeof EDITABLE_LINE_FIELDS)[number];

/** Changes in one request (design 5.4: 1 to 10). */
export const SHEET_MAX_EDITS = 10;
/** The longest line or entry description. */
export const SHEET_MAX_DESCRIPTION = 300;
/** The reason of a correction: 5 to 500 characters. */
export const CORRECTION_REASON_MIN = 5;
export const CORRECTION_REASON_MAX = 500;
/** An amount has at most 12 whole digits (the database column is numeric(14,2)). */
export const MAX_AMOUNT_WHOLE_DIGITS = 12;

export const NEEDS_COMPOSER_MESSAGE = 'This entry has more than two lines. Open it, reverse it and enter the corrected entry';

// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F-\u009F]/;

/* ------------------------------------------------------------------ types */

/** A line of an entry as the service reads it. Amounts are decimal strings in the entry currency. */
export interface EntryLineFacts {
  id: string;
  lineNo: number;
  accountId: string;
  description: string | null;
  debit: string;
  credit: string;
  /** The PKR amounts (kept on the reversal only). */
  baseDebit?: string;
  baseCredit?: string;
  partyId?: string | null;
  employeeId?: string | null;
}

/** One requested change of one line. Give at least one of the three. An amount of "0" or "" on the other side of the line is ignored. */
export interface LineEdit {
  lineId: string;
  description?: string | null;
  debit?: string | number | null;
  credit?: string | number | null;
}

/** A line of a new draft, in the entry currency. The PKR amounts are worked out when the draft is made. */
export interface DraftLine {
  lineNo: number;
  accountId: string;
  description: string | null;
  debit: string;
  credit: string;
  partyId: string | null;
  employeeId: string | null;
}

/** A line of the reversal: the original's sides swapped, with the original PKR amounts swapped too (when the original has them). */
export interface ReversalLine extends DraftLine {
  baseDebit?: string;
  baseCredit?: string;
}

/** One explicit change, as the audit row and the history note list it. A mirrored line is not listed. */
export interface LineChange {
  lineNo: number;
  field: EditableLineField;
  from: string;
  to: string;
}

export interface AppliedEdits {
  /** Every line of the entry after the edits, in line order. */
  lines: DraftLine[];
  /** The explicit changes (an amount edit on a two-line entry also changes the other line, which is not listed). */
  changes: LineChange[];
  /** True when the other line of a two-line entry was changed to the same amount. */
  mirrored: boolean;
}

/** What the correction rules need to know about the original entry. */
export interface CorrectableEntry {
  id: string;
  number: string;
  status: StoredEntryStatus;
  source: JournalSource;
  description: string;
  currency: string;
  /** PKR per 1 unit of the entry currency, "1.000000" for PKR. */
  exchangeRate: string;
  projectId: string | null;
  lines: readonly EntryLineFacts[];
  /** The reversal of this entry that is not rejected. */
  reversedBy?: LinkedEntry | null;
  /** The corrected copy of this entry that is not rejected. */
  correctedBy?: LinkedEntry | null;
}

/* ------------------------------------------------------------------ amounts and balance */

const invalidLine = (message: string) => sheetBadRequest('invalid_line', message);

const isBlank = (value: unknown): boolean => value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
const isZeroText = (text: string): boolean => /^0+(\.0{1,2})?$/.test(text);

function amountText(value: unknown, lineNo: number): string {
  const text = typeof value === 'number' ? String(value) : value;
  if (typeof text !== 'string') throw invalidLine(`Line ${lineNo}: an amount is a number like 12500.00`);
  return text.trim();
}

/** A positive amount with at most 2 decimals and at most 12 whole digits ("12500", "12500.5", "12500.00"). No commas, no sign, no exponent. */
function validAmount(text: string, lineNo: number): string {
  if (!/^\d+(\.\d{1,2})?$/.test(text)) throw invalidLine(`Line ${lineNo}: an amount is a positive number with at most 2 decimals`);
  if (text.split('.')[0].replace(/^0+(?=\d)/, '').length > MAX_AMOUNT_WHOLE_DIGITS) throw invalidLine(`Line ${lineNo}: the amount is too large`);
  return money(text);
}

/**
 * Null when the lines are a valid balanced entry; otherwise the code and words of the first problem (the same wording as
 * `JournalService.prepare`): at least two lines, each with a debit or a credit (one of them, more than zero, at most 2 decimals),
 * total debits equal to total credits.
 */
export function balanceProblem(lines: ReadonlyArray<{ debit: string; credit: string }>): { code: 'invalid_line' | 'unbalanced_entry'; message: string } | null {
  if (lines.length < 2) return { code: 'unbalanced_entry', message: 'An entry needs at least two lines' };
  for (const [i, l] of lines.entries()) {
    const d = dec(l.debit);
    const c = dec(l.credit);
    if (d.isNegative() || c.isNegative() || d.gt(0) === c.gt(0)) return { code: 'invalid_line', message: `Line ${i + 1}: a line has a debit or a credit (one of them, more than zero)` };
    if (d.decimalPlaces() > 2 || c.decimalPlaces() > 2) return { code: 'invalid_line', message: `Line ${i + 1}: amounts have at most 2 decimals` };
  }
  const totalDebit = sum(lines.map((l) => l.debit));
  const totalCredit = sum(lines.map((l) => l.credit));
  if (!totalDebit.equals(totalCredit)) {
    return { code: 'unbalanced_entry', message: `Total debits (${money(totalDebit)}) must equal total credits (${money(totalCredit)})` };
  }
  return null;
}

/** Throws the problem of `balanceProblem`, if any. */
export function assertBalanced(lines: ReadonlyArray<{ debit: string; credit: string }>): void {
  const problem = balanceProblem(lines);
  if (problem !== null) throw sheetBadRequest(problem.code, problem.message);
}

/* ------------------------------------------------------------------ applyLineEdits (4.5) */

/**
 * Applies the edits to the lines of an entry and returns the new lines, or throws a coded error.
 *
 * | Edit                                                                                   | Result                                                     |
 * | `description` only                                                                     | that line's description changes (at most 300 characters)   |
 * | `debit` on a debit line (or `credit` on a credit line) of an entry with exactly 2 lines | the amount changes and the OTHER line gets the same amount |
 * | the amount typed on the wrong side (a debit on a credit line)                          | 400 `wrong_side`                                           |
 * | an amount that is not positive, has more than 2 decimals or is not a plain number      | 400 `invalid_line`                                         |
 * | an amount that changes on an entry with 3 or more lines                                | 400 `needs_composer`                                       |
 * | nothing changes (every value equals the old one)                                       | 400 `no_change`                                            |
 * | several edits                                                                          | each applied, then the entry must balance (`unbalanced_entry`) |
 *
 * Choices that the design leaves open: a value that equals the old one is skipped when another edit really changes something (a
 * request is `no_change` only when nothing changes at all); two amount edits on a two-line entry must name the same amount (else
 * `unbalanced_entry`); the same line twice in one request is `invalid_line`; an empty or null `description` clears it.
 */
export function applyLineEdits(entry: { lines: readonly EntryLineFacts[] }, edits: readonly LineEdit[]): AppliedEdits {
  if (edits.length < 1 || edits.length > SHEET_MAX_EDITS) throw invalidLine(`Give between 1 and ${SHEET_MAX_EDITS} changes`);

  const lines: DraftLine[] = [...entry.lines]
    .sort((a, b) => a.lineNo - b.lineNo)
    .map((l) => ({
      lineNo: l.lineNo,
      accountId: l.accountId,
      description: l.description,
      debit: money(l.debit),
      credit: money(l.credit),
      partyId: l.partyId ?? null,
      employeeId: l.employeeId ?? null,
    }));
  const byId = new Map<string, DraftLine>(entry.lines.map((l): [string, DraftLine] => [l.id, lines.find((d) => d.lineNo === l.lineNo) as DraftLine]));
  const seen = new Set<string>();

  const changes: LineChange[] = [];
  const amountEdits: Array<{ line: DraftLine; side: 'debit' | 'credit'; amount: string }> = [];

  for (const edit of edits) {
    const line = byId.get(edit.lineId);
    if (line === undefined) throw invalidLine('A line you are changing is not on this entry');
    if (seen.has(edit.lineId)) throw invalidLine(`Line ${line.lineNo} is changed twice in one request`);
    seen.add(edit.lineId);

    const side: 'debit' | 'credit' = dec(line.debit).gt(0) ? 'debit' : 'credit';
    const other: 'debit' | 'credit' = side === 'debit' ? 'credit' : 'debit';

    // The other side: an amount there is a mistake, a zero or an empty value is just the grid sending both columns.
    if (!isBlank(edit[other])) {
      const text = amountText(edit[other], line.lineNo);
      if (!isZeroText(text)) {
        validAmount(text, line.lineNo);
        throw sheetBadRequest('wrong_side', `Line ${line.lineNo} is a ${side} line: change its ${side}, not its ${other}`);
      }
    }

    const hasDescription = edit.description !== undefined;
    const hasAmount = !isBlank(edit[side]);
    if (!hasDescription && !hasAmount) throw invalidLine(`Line ${line.lineNo}: give a description, a debit or a credit to change`);

    if (hasDescription) {
      if (typeof edit.description !== 'string' && edit.description !== null) throw invalidLine(`Line ${line.lineNo}: the description is text`);
      const next = (edit.description ?? '').trim();
      if ([...next].length > SHEET_MAX_DESCRIPTION) throw invalidLine(`Line ${line.lineNo}: the description is at most ${SHEET_MAX_DESCRIPTION} characters`);
      if (CONTROL_CHARACTERS.test(next)) throw invalidLine(`Line ${line.lineNo}: the description cannot hold control characters`);
      const current = line.description ?? '';
      if (next !== current) {
        changes.push({ lineNo: line.lineNo, field: 'description', from: current, to: next });
        line.description = next === '' ? null : next;
      }
    }

    if (hasAmount) {
      const text = amountText(edit[side], line.lineNo);
      if (isZeroText(text)) throw invalidLine(`Line ${line.lineNo}: an amount must be more than zero`);
      const amount = validAmount(text, line.lineNo);
      amountEdits.push({ line, side, amount });
      if (!dec(amount).equals(dec(line[side]))) changes.push({ lineNo: line.lineNo, field: side, from: money(line[side]), to: amount });
    }
  }

  let mirrored = false;
  if (amountEdits.length > 0) {
    const changed = changes.some((c) => c.field !== 'description');
    if (changed) {
      if (lines.length !== 2) throw sheetBadRequest('needs_composer', NEEDS_COMPOSER_MESSAGE);
      const targets = new Set(amountEdits.map((a) => a.amount));
      if (targets.size > 1) throw sheetBadRequest('unbalanced_entry', 'The debit and the credit of a two-line entry are the same amount');
      const amount = amountEdits[0].amount;
      const [first, second] = lines;
      const firstSide = dec(first.debit).gt(0) ? 'debit' : 'credit';
      const secondSide = dec(second.debit).gt(0) ? 'debit' : 'credit';
      if (firstSide === secondSide) throw sheetBadRequest('needs_composer', NEEDS_COMPOSER_MESSAGE);
      first[firstSide] = amount;
      second[secondSide] = amount;
      mirrored = true;
    }
  }

  if (changes.length === 0) throw sheetBadRequest('no_change', 'Nothing changed: the new values are the same as the old ones');
  assertBalanced(lines);
  return { lines, changes, mirrored };
}

/* ------------------------------------------------------------------ editing a draft */

/** What `assertDraftEditable` reads about the draft. */
export interface DraftEditEntry {
  number: string;
  status: StoredEntryStatus;
  source: JournalSource;
  /** The Emp-ID of the person who made the draft. */
  makerEmpId: string;
}

/**
 * A draft cell is edited by its maker only, in a manual entry, in an open month (endpoint 9). The permission `finance.entry_create`
 * is the route's check. Same order and codes as `JournalService.update`: `invalid_transition` (not a draft), `not_maker` (403),
 * `invalid_transition` (not manual), then `period_closed` or `period_closing`.
 */
export function assertDraftEditable(entry: DraftEditEntry, actorEmpId: string, period: EditPeriod): void {
  if (entry.status !== 'draft') throw sheetConflict('invalid_transition', 'Only a draft can be edited; a posted entry is corrected instead');
  if (entry.makerEmpId !== actorEmpId) throw sheetForbidden('not_maker', 'Only the person who made this draft can change it');
  if (entry.source !== 'manual') throw sheetConflict('invalid_transition', 'An entry created by the system cannot be edited by hand');
  assertPeriodOpen(period);
}

/** Throws 409 `period_closed` or `period_closing` when the month takes no new entries. */
export function assertPeriodOpen(period: EditPeriod): void {
  const refusal = periodRefusal(period);
  if (refusal !== null) throw sheetConflict(refusal.code, refusal.message);
}

/* ------------------------------------------------------------------ correcting a posted entry */

/**
 * The posted entry can be corrected: it is posted (409 `invalid_transition`), made by hand (409 `not_correctable`, naming the source),
 * has no live corrected copy (409 `already_corrected`) and no live reversal (409 `already_reversed`). A rejected copy or reversal
 * does not count. The corrected copy is checked BEFORE the reversal: a correction creates both, so asking again must answer
 * `already_corrected` (the design lists the reversal first, which could never let that code appear).
 */
export function assertCorrectable(entry: Pick<CorrectableEntry, 'number' | 'status' | 'source' | 'reversedBy' | 'correctedBy'>): void {
  if (entry.status !== 'posted') throw sheetConflict('invalid_transition', 'Only a posted entry can be corrected');
  if (entry.source !== 'manual') {
    const message =
      entry.source === 'reversal'
        ? `${entry.number} is a reversal, so it cannot be corrected. Make a new entry`
        : `${entry.number} was made from ${sourcePhrase(entry.source)}, so it cannot be corrected here. Correct it where it was made`;
    throw sheetConflict('not_correctable', message, { source: entry.source });
  }
  if (isLiveLink(entry.correctedBy)) throw sheetConflict('already_corrected', `${entry.number} is already being corrected by ${entry.correctedBy.number}`, { correctedBy: entry.correctedBy.number });
  if (isLiveLink(entry.reversedBy)) throw sheetConflict('already_reversed', `${entry.number} already has a reversing entry (${entry.reversedBy.number})`, { reversedBy: entry.reversedBy.number });
}

/** At most `max` characters (not UTF-16 units, so an emoji is never cut in half). */
function cut(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : chars.slice(0, max).join('');
}

function joinWords(parts: readonly string[]): string {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/**
 * The reason used when the person gives none: "Correcting the debit of line 1 (15,000.00 to 12,500.00)"; a description change reads
 * "the description of line 2" (the text itself is not repeated); several changes are joined with "and". At most 500 characters.
 */
export function defaultCorrectionReason(changes: readonly LineChange[]): string {
  const parts = changes.map((c) => (c.field === 'description' ? `the description of line ${c.lineNo}` : `the ${c.field} of line ${c.lineNo} (${groupedAmount(c.from)} to ${groupedAmount(c.to)})`));
  return cut(`Correcting ${joinWords(parts)}`, CORRECTION_REASON_MAX);
}

export interface CorrectionInput {
  edits: readonly LineEdit[];
  /** 5 to 500 characters; missing gives `defaultCorrectionReason`. */
  reason?: string | null;
  /** The day of both new drafts; missing gives today. It must be in an open month. */
  date?: string | null;
  /** Today in Pakistan, 'YYYY-MM-DD'. */
  today: string;
  /** The state of the month that `date` (or today) falls in. */
  period: EditPeriod;
}

export interface CorrectionPlan {
  date: string;
  reason: string;
  changes: LineChange[];
  reversal: {
    date: string;
    description: string;
    source: 'reversal';
    reversalOfId: string;
    currency: string;
    exchangeRate: string;
    projectId: string | null;
    lines: ReversalLine[];
  };
  corrected: {
    date: string;
    description: string;
    source: 'manual';
    correctsId: string;
    currency: string;
    exchangeRate: string;
    projectId: string | null;
    lines: DraftLine[];
  };
}

/**
 * The two drafts of a correction (endpoint 10, Example C). Checks, in order: the request's own values (reason 5 to 500 characters,
 * date a real day), the entry (`assertCorrectable`), the edits (`applyLineEdits`), the open month for the date. Nothing is written
 * here; the service creates both drafts in ONE transaction.
 *
 *   reversal   source `reversal`, `reversal_of_id` = the original, the lines swapped, description
 *              "Reversal of JE-2026-0042: <reason>" (as `JournalService.reverse` words it, at most 300 characters)
 *   corrected  source `manual`, `corrects_id` = the original, the edited lines, description "Correction of JE-2026-0042: <original text>"
 *
 * Both are dated `date` (default today), keep the currency, rate and project of the original, and are made by the same person.
 */
export function planCorrection(entry: CorrectableEntry, input: CorrectionInput): CorrectionPlan {
  const given = input.reason === undefined || input.reason === null ? null : input.reason.trim();
  if (given !== null) {
    const length = [...given].length;
    if (length < CORRECTION_REASON_MIN || length > CORRECTION_REASON_MAX) {
      throw sheetBadRequest('invalid_reason', `The reason is ${CORRECTION_REASON_MIN} to ${CORRECTION_REASON_MAX} characters`);
    }
    if (CONTROL_CHARACTERS.test(given)) throw sheetBadRequest('invalid_reason', 'The reason cannot hold control characters');
  }
  const date = input.date === undefined || input.date === null || input.date === '' ? input.today : input.date;
  if (!isRealDay(date)) throw sheetBadRequest('invalid_date', 'The date must be a real day like 2026-11-19');

  assertCorrectable(entry);
  const applied = applyLineEdits(entry, input.edits);
  assertPeriodOpen(input.period);

  const reason = given ?? defaultCorrectionReason(applied.changes);
  const reversalLines: ReversalLine[] = [...entry.lines]
    .sort((a, b) => a.lineNo - b.lineNo)
    .map((l) => ({
      lineNo: l.lineNo,
      accountId: l.accountId,
      description: l.description,
      debit: money(l.credit),
      credit: money(l.debit),
      ...(l.baseDebit !== undefined && l.baseCredit !== undefined ? { baseDebit: money(l.baseCredit), baseCredit: money(l.baseDebit) } : {}),
      partyId: l.partyId ?? null,
      employeeId: l.employeeId ?? null,
    }));

  return {
    date,
    reason,
    changes: applied.changes,
    reversal: {
      date,
      description: cut(`Reversal of ${entry.number}: ${reason}`, SHEET_MAX_DESCRIPTION),
      source: 'reversal',
      reversalOfId: entry.id,
      currency: entry.currency,
      exchangeRate: entry.exchangeRate,
      projectId: entry.projectId,
      lines: reversalLines,
    },
    corrected: {
      date,
      description: cut(`Correction of ${entry.number}: ${entry.description}`, SHEET_MAX_DESCRIPTION),
      source: 'manual',
      correctsId: entry.id,
      currency: entry.currency,
      exchangeRate: entry.exchangeRate,
      projectId: entry.projectId,
      lines: applied.lines,
    },
  };
}

/* ------------------------------------------------------------------ the approval order */

export interface CorrectionOrderProblem {
  code: 'correction_needs_reversal';
  message: string;
  /** The number of the reversal that must be approved first; null when there is no live reversal at all. */
  waitsForNumber: string | null;
}

/**
 * The corrected copy cannot post before the reversal of its original has posted (design D4; the database trigger is the backstop).
 * `copy.correctsId` is set only on a corrected copy; any other entry has no such rule. `reversalOfOriginal` is the reversal of the
 * original that is not rejected. Returns null when the copy may post. The same answer drives the screens: `waitsForNumber` is what
 * "Approve JE-2026-0071 first" names, and `canApprove` is false while it is not null.
 */
export function correctionOrderProblem(
  copy: { correctsId?: string | null; correctsNumber?: string | null },
  reversalOfOriginal: LinkedEntry | null | undefined,
): CorrectionOrderProblem | null {
  if (copy.correctsId === undefined || copy.correctsId === null) return null;
  if (reversalOfOriginal?.status === 'posted') return null;
  const original = copy.correctsNumber ?? 'the original entry';
  if (isLiveLink(reversalOfOriginal)) {
    return { code: 'correction_needs_reversal', message: `${reversalOfOriginal.number} (the reversal of ${original}) must be approved first`, waitsForNumber: reversalOfOriginal.number };
  }
  return { code: 'correction_needs_reversal', message: `${original} has no live reversal. Reverse it first, then approve this correction`, waitsForNumber: null };
}

/** Throws 409 `correction_needs_reversal` (carrying `waitsFor`) when the copy may not post yet. */
export function assertCorrectionOrder(copy: { correctsId?: string | null; correctsNumber?: string | null }, reversalOfOriginal: LinkedEntry | null | undefined): void {
  const problem = correctionOrderProblem(copy, reversalOfOriginal);
  if (problem !== null) throw sheetConflict(problem.code, problem.message, { waitsFor: problem.waitsForNumber });
}
