/**
 * The coded error of the spreadsheet rules (Module 11). Pure: no Nest, no Prisma, no database.
 *
 * A rule file throws this when a request breaks a rule; the service turns it into the house answer
 * `{ statusCode, code, message, ...extra }` (docs/API.md) with `body()` and the same status. Keeping the rules free of Nest
 * means they can be unit-tested and reused by any caller (the HTTP route, the import commit, a test).
 */

/** The four statuses the spreadsheet rules use. */
export type SheetRuleStatus = 400 | 403 | 404 | 409;

export class SheetRuleError extends Error {
  readonly status: SheetRuleStatus;
  readonly code: string;
  readonly extra: Readonly<Record<string, unknown>>;

  constructor(status: SheetRuleStatus, code: string, message: string, extra: Readonly<Record<string, unknown>> = {}) {
    super(message);
    this.name = 'SheetRuleError';
    this.status = status;
    this.code = code;
    this.extra = extra;
  }

  /** The JSON body of the answer: the house shape `{ statusCode, code, message }` plus any extra fields (which can never replace those three). */
  body(): Record<string, unknown> {
    return { ...this.extra, statusCode: this.status, code: this.code, message: this.message };
  }
}

export const sheetBadRequest = (code: string, message: string, extra: Readonly<Record<string, unknown>> = {}): SheetRuleError =>
  new SheetRuleError(400, code, message, extra);
export const sheetForbidden = (code: string, message: string): SheetRuleError => new SheetRuleError(403, code, message);
export const sheetNotFound = (what: string): SheetRuleError => new SheetRuleError(404, 'not_found', `${what} not found`);
export const sheetConflict = (code: string, message: string, extra: Readonly<Record<string, unknown>> = {}): SheetRuleError =>
  new SheetRuleError(409, code, message, extra);
