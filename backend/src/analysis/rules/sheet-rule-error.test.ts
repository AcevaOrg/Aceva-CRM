import { describe, expect, it } from 'vitest';
import { SheetRuleError, sheetBadRequest, sheetConflict, sheetForbidden, sheetNotFound } from './sheet-rule-error';

describe('SheetRuleError', () => {
  it('carries the status, the code, the words and the extra fields', () => {
    const error = sheetBadRequest('too_many_rows', 'Narrow the dates', { total: 25001 });
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(SheetRuleError);
    expect(error.name).toBe('SheetRuleError');
    expect(error.status).toBe(400);
    expect(error.code).toBe('too_many_rows');
    expect(error.message).toBe('Narrow the dates');
    expect(error.extra).toEqual({ total: 25001 });
  });

  it('body() is the house shape { statusCode, code, message } plus the extra fields', () => {
    expect(sheetConflict('already_corrected', 'Done already').body()).toEqual({ statusCode: 409, code: 'already_corrected', message: 'Done already' });
    expect(sheetBadRequest('too_many_rows', 'x', { total: 5 }).body()).toEqual({ statusCode: 400, code: 'too_many_rows', message: 'x', total: 5 });
  });

  it('the helpers set the status: 400, 403, 404, 409', () => {
    expect(sheetBadRequest('a', 'b').status).toBe(400);
    expect(sheetForbidden('not_owner', 'b').status).toBe(403);
    expect(sheetNotFound('View').status).toBe(404);
    expect(sheetNotFound('View').body()).toEqual({ statusCode: 404, code: 'not_found', message: 'View not found' });
    expect(sheetConflict('a', 'b').status).toBe(409);
  });

  it('an extra field cannot overwrite the status, the code or the message in the body', () => {
    const body = new SheetRuleError(400, 'real', 'real message', { code: 'fake', statusCode: 200, message: 'fake message', total: 3 }).body();
    expect(body).toEqual({ statusCode: 400, code: 'real', message: 'real message', total: 3 });
  });
});
