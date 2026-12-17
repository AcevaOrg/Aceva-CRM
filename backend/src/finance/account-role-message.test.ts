import { describe, expect, it } from 'vitest';
import { SYSTEM_ACCOUNT_ROLE_RULES } from '@aceva/contracts';
import { missingRoleMessage } from './account-role-message';

describe('the message for a system account role that no account holds', () => {
  it('names the role in plain words and says who fixes it and where', () => {
    const text = missingRoleMessage('accounts_payable');
    expect(text).toContain('"Accounts payable"');
    expect(text).not.toContain('what is owed');
    expect(text).toContain('Settings, Finance, Account roles');
    expect(text).toContain('accountant');
  });

  it('has a readable name for every role the system uses', () => {
    for (const role of Object.keys(SYSTEM_ACCOUNT_ROLE_RULES)) {
      const text = missingRoleMessage(role);
      expect(text, role).not.toContain(`"${role}"`);
      expect(text, role).toMatch(/^No account is set for "[A-Z]/);
    }
  });

  it('still answers for a role it does not know', () => {
    expect(missingRoleMessage('something_new')).toContain('"something_new"');
  });
});
