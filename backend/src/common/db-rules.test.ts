import { BadRequestException, ConflictException, ForbiddenException, HttpException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { dbRuleError, isSerializationFailure, isUniqueViolation } from './db-rules';

const bodyOf = (e: HttpException | null) => e?.getResponse() as { statusCode: number; code: string; message: string } | undefined;

describe('dbRuleError: a database trigger refusal becomes the matching API error', () => {
  it('Module 10: (mapping_locked) is a 409 mapping_locked', () => {
    const e = dbRuleError(new Error('account 1100 has posted lines in a closed month, so its statement mapping cannot change (mapping_locked)'));
    expect(e).toBeInstanceOf(ConflictException);
    expect(bodyOf(e)).toMatchObject({ statusCode: 409, code: 'mapping_locked' });
  });

  it('Module 10: (period_not_closed) is a 409 period_not_closed, and is not mistaken for (period_closed)', () => {
    const e = dbRuleError(new Error('month 2026-09 is not closed, so this statement cannot be marked final (period_not_closed)'));
    expect(e).toBeInstanceOf(ConflictException);
    expect(bodyOf(e)).toMatchObject({ statusCode: 409, code: 'period_not_closed' });
    expect(bodyOf(dbRuleError(new Error('2026-09 is closed (period_closed)')))).toMatchObject({ statusCode: 409, code: 'period_closed' });
  });

  it('Module 10: (checks_failed) is a 409 checks_failed', () => {
    const e = dbRuleError(new Error('a statement with a failing check cannot be marked final (checks_failed)'));
    expect(e).toBeInstanceOf(ConflictException);
    expect(bodyOf(e)).toMatchObject({ statusCode: 409, code: 'checks_failed' });
  });

  it('Module 11: (correction_needs_reversal) is a 409 correction_needs_reversal, also when wrapped, and no earlier rule takes it', () => {
    // The exact text of the trigger check_correction_order() (migration 20261218110000_m11_spreadsheet).
    const trigger = 'the corrected copy JE-2026-0042 cannot be posted before the reversal of the entry it corrects is posted (correction_needs_reversal)';
    const e = dbRuleError(new Error(trigger));
    expect(e).toBeInstanceOf(ConflictException);
    expect(bodyOf(e)).toMatchObject({ statusCode: 409, code: 'correction_needs_reversal' });
    expect(bodyOf(e)?.message).toMatch(/reversal/i);
    const wrapped = Object.assign(new Error('Invalid `prisma.journalEntry.updateMany()` invocation'), { cause: Object.assign(new Error('DriverAdapterError'), { cause: new Error(trigger) }) });
    expect(bodyOf(dbRuleError(wrapped))).toMatchObject({ statusCode: 409, code: 'correction_needs_reversal' });
    const meta = Object.assign(new Error('query failed'), { meta: { message: `raised: ${trigger}` } });
    expect(bodyOf(dbRuleError(meta))).toMatchObject({ code: 'correction_needs_reversal' });
    // The look-alike markers of the same family stay what they were.
    expect(bodyOf(dbRuleError(new Error('2026-09 is closed (period_closed)')))).toMatchObject({ code: 'period_closed' });
    expect(bodyOf(dbRuleError(new Error('a posted journal entry can never be edited (reverse it instead)')))).toMatchObject({ code: 'entry_immutable' });
  });

  it('a REPEATABLE READ refusal (PostgreSQL 40001 or Prisma P2034) is a 409 try_again, and isSerializationFailure knows it', () => {
    const postgres = new Error('ERROR: could not serialize access due to concurrent update');
    expect(bodyOf(dbRuleError(postgres))).toMatchObject({ statusCode: 409, code: 'try_again' });
    expect(dbRuleError(postgres)).toBeInstanceOf(ConflictException);
    const prismaError = Object.assign(new Error('Transaction failed due to a write conflict or a deadlock. Please retry your transaction'), { code: 'P2034' });
    expect(bodyOf(dbRuleError(prismaError))).toMatchObject({ statusCode: 409, code: 'try_again' });
    const wrapped = Object.assign(new Error('Invalid `prisma.$queryRaw()` invocation'), { cause: Object.assign(new Error('DriverAdapterError'), { cause: postgres }) });
    expect(isSerializationFailure(wrapped)).toBe(true);
    expect(isSerializationFailure(prismaError)).toBe(true);
    expect(isSerializationFailure(Object.assign(new Error('x'), { code: 'P2034' }))).toBe(true);
    expect(isSerializationFailure(new Error('connection reset'))).toBe(false);
    expect(isSerializationFailure(new Error('(period_not_closed)'))).toBe(false);
    expect(isSerializationFailure(undefined)).toBe(false);
  });

  it('finds the marker in a wrapped error (cause chain and Prisma meta), as the Prisma adapter reports it', () => {
    const wrapped = Object.assign(new Error('Invalid `prisma.ledgerAccount.update()` invocation'), {
      cause: Object.assign(new Error('DriverAdapterError'), { cause: new Error('account 5200 has posted lines (mapping_locked)') }),
    });
    expect(bodyOf(dbRuleError(wrapped))).toMatchObject({ code: 'mapping_locked' });
    const meta = Object.assign(new Error('query failed'), { meta: { message: 'raised: month 2026-10 is not closed (period_not_closed)' } });
    expect(bodyOf(dbRuleError(meta))).toMatchObject({ code: 'period_not_closed' });
  });

  it('keeps the earlier rules', () => {
    expect(dbRuleError(new Error('only the Owner removes the rule (owner_only)'))).toBeInstanceOf(ForbiddenException);
    expect(dbRuleError(new Error('entry JE-1 is not balanced (unbalanced_entry)'))).toBeInstanceOf(BadRequestException);
    expect(bodyOf(dbRuleError(new Error('a posted journal entry can never be edited (reverse it instead)')))).toMatchObject({ code: 'entry_immutable' });
  });

  it('answers null for any other error, and for an error that already is an API error', () => {
    expect(dbRuleError(new Error('connection reset'))).toBeNull();
    expect(dbRuleError(new ConflictException({ code: 'mapping_locked' }))).toBeNull();
    expect(dbRuleError(undefined)).toBeNull();
  });

  it('isUniqueViolation is unchanged', () => {
    expect(isUniqueViolation({ code: 'P2002' })).toBe(true);
    expect(isUniqueViolation(new Error('duplicate key value violates unique constraint'))).toBe(true);
    expect(isUniqueViolation(new Error('(mapping_locked)'))).toBe(false);
  });
});
