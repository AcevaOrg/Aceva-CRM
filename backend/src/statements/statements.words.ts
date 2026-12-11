import type { Request } from 'express';
import { FINANCIAL_STATEMENT_VIEW_TYPES, type FinancialStatementViewType } from '@aceva/contracts';
import { STATEMENT_EXPORT_TITLES } from './rules/statement-export-format';

/** "Viewed the balance sheet": the words of the activity record of a statement or report read (no dates, no amounts, no query string). */
export function viewedWords(request: Request): string {
  const type = String((request.params as Record<string, unknown> | undefined)?.type ?? '');
  const known = (FINANCIAL_STATEMENT_VIEW_TYPES as readonly string[]).includes(type);
  return `Viewed the ${known ? STATEMENT_EXPORT_TITLES[type as FinancialStatementViewType].toLowerCase() : 'statement'}`;
}
