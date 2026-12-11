/**
 * From the pure builders' `Decimal` lines to the contract view strings (Module 10, design 5.4). Pure: no Nest, no Prisma, no database.
 *
 * Every amount becomes a decimal STRING with exactly two decimals (`money()`), a heading line (a null amount) becomes the empty string,
 * and the optional properties of a line (`accountId`, `code`, `isTotal`, `isSubtotal`, `note`) are left out when they are not set, so
 * the stored JSON of a snapshot never holds an `undefined` and the content hash is the same live and from the database.
 */
import type { FinancialStatementCheckView, FinancialStatementLineView, FinancialStatementSectionView, FinancialStatementWarningView } from '@aceva/contracts';
import { money } from '../../common/money';
import type { StatementCheck, StatementLine, StatementSection, StatementWarning } from './statement-types';

export function lineToView(line: StatementLine): FinancialStatementLineView {
  return {
    key: line.key,
    ...(line.accountId === undefined ? {} : { accountId: line.accountId }),
    ...(line.code === undefined ? {} : { code: line.code }),
    label: line.label,
    depth: line.depth,
    amount: line.amount === null ? '' : money(line.amount),
    ...(line.isTotal ? { isTotal: true } : {}),
    ...(line.isSubtotal ? { isSubtotal: true } : {}),
    ...(line.note === undefined ? {} : { note: line.note }),
  };
}

export function sectionsToView(sections: readonly StatementSection[]): FinancialStatementSectionView[] {
  return sections.map((s) => ({ title: s.title, lines: s.lines.map(lineToView) }));
}

export function checkToView(check: StatementCheck): FinancialStatementCheckView {
  return {
    label: check.label,
    left: { label: check.left.label, amount: money(check.left.amount) },
    right: { label: check.right.label, amount: money(check.right.amount) },
    pass: check.pass,
  };
}

export function warningToView(warning: StatementWarning): FinancialStatementWarningView {
  return { code: warning.code, message: warning.message, ...(warning.accountId === undefined ? {} : { accountId: warning.accountId }) };
}
