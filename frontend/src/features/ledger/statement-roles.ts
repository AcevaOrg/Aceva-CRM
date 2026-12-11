/**
 * Statement roles for the chart of accounts screen (Module 10, task A9). A role says what an account IS (cash, loan, share capital ...), and
 * so which line of the financial statements it feeds. The server stores it in `ledger_accounts.statement_role` and checks it against the
 * account's group; this file only gives the screen the words and the list of roles that fit each group.
 *
 * Copies of backend code, kept here because the frontend imports only TYPES from `@aceva/contracts`. They MUST match:
 *   - `FINANCIAL_STATEMENT_ROLES` in `packages/contracts/src/statements.ts` (the 24 values; the type below is the contracts type, so
 *     a missing or extra role is a compile error);
 *   - `ROLES_BY_GROUP` (which role fits which group) in `backend/src/statements/rules/statement-roles.ts`, the server's
 *     `400 role_group_mismatch` rule and the database check.
 * The words and the "feeds" lines follow the cash-flow sections (R4), the income-statement sections and the equity buckets of that file.
 */
import type { FinancialStatementRole } from "@aceva/contracts";
import type { AccountGroup, AccountKind } from "./types";

export type StatementRole = FinancialStatementRole;

/** The human label of each of the 24 roles (a `Record` over the contracts type: all 24 must be here). */
export const STATEMENT_ROLE_LABEL: Record<StatementRole, string> = {
  cash: "Cash and bank",
  receivable: "Receivable (clients owe us)",
  prepayment: "Prepayment or advance paid",
  tax_asset: "Tax asset (advance tax)",
  other_asset: "Other asset",
  fixed_asset: "Fixed asset",
  accumulated_depreciation: "Accumulated depreciation",
  payable: "Payable (we owe vendors)",
  salary_payable: "Salary payable",
  tax_payable: "Tax payable",
  accrued: "Accrued expense",
  customer_advance: "Customer advance",
  other_liability: "Other liability",
  loan: "Loan",
  share_capital: "Share capital",
  retained_earnings: "Retained earnings",
  dividends: "Dividends",
  other_equity: "Other equity",
  revenue: "Revenue",
  other_income: "Other income",
  fx: "Exchange gain or loss",
  expense: "Operating expense",
  depreciation: "Depreciation expense",
  finance_cost: "Finance cost (interest, bank charges)",
};

/** Which role fits which group (the server's table; `fx` fits income and expense). Empty ("not mapped yet") fits every group. */
export const STATEMENT_ROLES_BY_GROUP: Record<AccountGroup, readonly StatementRole[]> = {
  asset: ["cash", "receivable", "prepayment", "tax_asset", "other_asset", "fixed_asset", "accumulated_depreciation"],
  liability: ["payable", "salary_payable", "tax_payable", "accrued", "customer_advance", "other_liability", "loan"],
  equity: ["share_capital", "retained_earnings", "dividends", "other_equity"],
  income: ["revenue", "other_income", "fx"],
  expense: ["expense", "depreciation", "finance_cost", "fx"],
};

/** What the role decides, in one sentence (the statement line or section the account feeds). */
export const STATEMENT_ROLE_FEEDS: Record<StatementRole, string> = {
  cash: "Cash and bank: the cash that the cash flow statement explains.",
  receivable: "Money clients owe us: working capital in the cash flow (operating).",
  prepayment: "Prepaid costs and advances: working capital in the cash flow (operating).",
  tax_asset: "Advance tax or tax recoverable: working capital (operating); also in the tax payable report.",
  other_asset: "Any other asset: working capital in the cash flow (operating).",
  fixed_asset: "Equipment, furniture and so on: investing in the cash flow.",
  accumulated_depreciation: "Reduces the fixed assets: added back to profit in the cash flow.",
  payable: "Money we owe vendors: working capital in the cash flow (operating).",
  salary_payable: "Salaries not paid yet: working capital in the cash flow (operating).",
  tax_payable: "Tax withheld or charged and not paid yet: working capital (operating); also in the tax payable report.",
  accrued: "Costs owed but not billed yet: working capital in the cash flow (operating).",
  customer_advance: "Money received before the work is done: working capital in the cash flow (operating).",
  other_liability: "Any other liability: working capital in the cash flow (operating).",
  loan: "Borrowing: financing in the cash flow.",
  share_capital: "Shares issued: financing in the cash flow and the Shares issued line of the equity statement.",
  retained_earnings: "Profit kept in the business: financing in the cash flow and Other movements in the equity statement.",
  dividends: "Profit paid out to owners: financing in the cash flow and the Dividends line of the equity statement.",
  other_equity: "Any other equity: financing in the cash flow and Other movements in the equity statement.",
  revenue: "Sales: the Revenue section of the income statement.",
  other_income: "Interest and other income: the Other income and costs section of the income statement.",
  fx: "Exchange gain or loss: the Other income and costs section of the income statement.",
  expense: "Running costs: the Operating expenses section of the income statement.",
  depreciation: "The depreciation charge: the Operating expenses section of the income statement.",
  finance_cost: "Interest and bank finance costs: the Other income and costs section of the income statement.",
};

/** The one hint shown next to every role select. */
export const STATEMENT_ROLE_HINT =
  "The role decides which line of the financial statements this account feeds. The accountant must confirm every role before go-live.";

/** Shown on the "other comprehensive income" flag (equity accounts only; the server refuses it anywhere else). */
export const OCI_HINT = "Other comprehensive income: the account feeds the OCI line of the comprehensive income and equity statements, not profit.";

export const roleLabel = (role: StatementRole | null | undefined) => (role ? STATEMENT_ROLE_LABEL[role] : "Not mapped yet");

/** The roles that may be chosen for an account of this group. */
export const rolesForGroup = (group: AccountGroup): readonly StatementRole[] => STATEMENT_ROLES_BY_GROUP[group];

/**
 * What the server gives a NEW account when no role is sent: income is revenue, expense is expense, anything else stays empty for the
 * accountant (`MasterDataService.createAccount`). A bank account is always cash (the Banking screen creates those, not this one).
 */
export const defaultRoleForNewAccount = (group: AccountGroup): StatementRole | null => (group === "income" ? "revenue" : group === "expense" ? "expense" : null);

const ROLE_OF_KIND: Partial<Record<AccountKind, StatementRole>> = {
  cash: "cash",
  receivable: "receivable",
  prepayment: "prepayment",
  tax_asset: "tax_asset",
  fixed_asset: "fixed_asset",
  accumulated_depreciation: "accumulated_depreciation",
  payable: "payable",
  salary_payable: "salary_payable",
  tax_payable: "tax_payable",
  accrued: "accrued",
  customer_advance: "customer_advance",
  loan: "loan",
  share_capital: "share_capital",
  retained_earnings: "retained_earnings",
  dividends: "dividends",
  oci_reserve: "other_equity",
  revenue: "revenue",
  other_income: "other_income",
  expense: "expense",
  depreciation: "depreciation",
  finance_cost: "finance_cost",
  fx: "fx",
};

/** Mock mode only: the role of a demo account that has none stored yet, from the finer `kind` the mock chart carries. */
export const roleOfKind = (kind: AccountKind | undefined): StatementRole | null => (kind ? (ROLE_OF_KIND[kind] ?? null) : null);

const KIND_OF_ROLE = Object.fromEntries(
  (Object.entries(ROLE_OF_KIND) as [AccountKind, StatementRole][]).filter(([kind]) => kind !== "oci_reserve").map(([kind, role]) => [role, kind]),
) as Partial<Record<StatementRole, AccountKind>>;

/** Mock mode only: the finer kind a role implies (`other_asset`, `other_liability` and `other_equity` have none). */
export const kindOfRole = (role: StatementRole): AccountKind | undefined => KIND_OF_ROLE[role];

/** Is this role allowed for the group (empty always is)? Used by the mock; the live server decides for itself. */
export const roleFitsGroup = (role: StatementRole | null, group: AccountGroup) => role === null || STATEMENT_ROLES_BY_GROUP[group].includes(role);
