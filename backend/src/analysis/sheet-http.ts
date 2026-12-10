import { HttpException } from '@nestjs/common';
import { SheetRuleError } from './rules/sheet-rule-error';

/**
 * The rules of the spreadsheet (`rules/*.ts`) are pure and throw `SheetRuleError`, which knows nothing of Nest. A service wraps the
 * calls that can break a rule in `withSheetRules` so the answer is the house shape `{ statusCode, code, message, ...extra }` with the
 * rule's status, as a normal `HttpException` (the global filter then records a refused 403 or 404 like every other route).
 */
export function sheetRuleToHttp(error: unknown): unknown {
  return error instanceof SheetRuleError ? new HttpException(error.body(), error.status) : error;
}

/** Runs `fn`; a broken rule becomes the matching `HttpException`, any other error is passed on untouched. */
export async function withSheetRules<T>(fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw sheetRuleToHttp(error);
  }
}

/** Runs `fn` (no await); a broken rule becomes the matching `HttpException`. */
export function sheetRulesSync<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    throw sheetRuleToHttp(error);
  }
}
