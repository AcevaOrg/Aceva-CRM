/**
 * Account roles (Settings, Finance): the accounts that automatic postings use. Pure rules for the screen; the server checks
 * every one of them again when a role is assigned (master-data.service.ts, assignSystemAccountRole).
 */

/** The part of an account this screen needs (the server's AccountView has more). */
export interface RoleCandidate {
  id: string;
  code: string;
  name: string;
  group: string;
  currency: string;
  isBank: boolean;
  /** Groups other accounts, so it takes no postings. */
  isHeader: boolean;
  /** Not archived. */
  active: boolean;
  systemRole: string | null;
}

export interface RoleLike {
  role: string;
  groups: readonly string[];
  account: { id: string } | null;
}

/** What each role is used for, in the words of the people who read the books. */
export const ROLE_USE: Record<string, string> = {
  accounts_receivable: "Invoices: what clients owe the company.",
  accounts_payable: "Bills: what the company owes its vendors.",
  salary_expense: "Payroll: the cost of salaries.",
  salary_payable: "Payroll: the net salary owed to employees until it is paid.",
  tax_payable: "Payroll: the income tax withheld from salaries.",
  payroll_deductions: "Payroll: other deductions taken from salaries. The accountant decides where they belong.",
  employee_advances: "Salary advances given to employees, cleared by later payroll.",
  fx_gain_loss: "The gain or loss when USD amounts are revalued.",
};

/** Words for the group an account must be in: "liability", "income or expense". */
export const groupWords = (groups: readonly string[]) => groups.join(" or ");

/**
 * The accounts the server would accept for this role: active, in the right group, PKR, not a bank account, not a heading,
 * and not already holding another role (the one that holds THIS role is included, so it stays in the list). By code.
 */
export function candidatesForRole(role: RoleLike, accounts: readonly RoleCandidate[]): RoleCandidate[] {
  return accounts
    .filter((a) => a.active && !a.isBank && !a.isHeader && a.currency === "PKR" && role.groups.includes(a.group) && (a.systemRole === null || a.systemRole === role.role))
    .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
}

/** The roles that have no account yet. */
export const rolesWithoutAccount = <T extends { account: unknown }>(roles: readonly T[]) => roles.filter((r) => !r.account);
