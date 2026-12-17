import { SYSTEM_ACCOUNT_ROLE_RULES } from '@aceva/contracts';

/**
 * What a person sees when a posting needs a system account role that no account holds yet. It says who fixes it and where:
 * the accountant adds the account on the Accounts screen, the Director gives it the role under Settings, Finance, Account roles.
 */
export function missingRoleMessage(role: string): string {
  const rule = (SYSTEM_ACCOUNT_ROLE_RULES as Record<string, { label: string } | undefined>)[role];
  const name = rule ? rule.label.replace(/\s*\(.*\)\s*$/, '') : role;
  return `No account is set for "${name}" yet. The Director chooses it under Settings, Finance, Account roles, once the accountant has added the account.`;
}
