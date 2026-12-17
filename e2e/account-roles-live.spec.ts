import { expect, test } from '@playwright/test';
import { apiAs, openAs } from './auth-helpers';
import { DIRECTOR, FINANCE, OWNER, confirmAgain, toast } from './cycle3-helpers';
import { stepUpApi } from './live-screen';

/**
 * Settings, Finance, Account roles against the real server, logged in for real: the Director sees every role with its
 * account, moves one role to another account (a reason, then "confirm again"), the server keeps it, and the Owner only
 * looks. The role is moved back at the end, because later specs in the same run post to it.
 */

const ROLE = 'fx_gain_loss';
const NEW_CODE = '5990';
const NEW_NAME = 'Exchange differences (browser test)';

interface RoleView {
  role: string;
  label: string;
  account: { id: string; code: string; name: string } | null;
}

test.describe('Account roles', () => {
  test('the Director moves a role to another account and the server keeps it; the Owner only looks', async ({ browser, playwright }) => {
    test.setTimeout(180_000); // two people sign in through the real login screen
    const finance = await apiAs(playwright, FINANCE);
    const director = await apiAs(playwright, DIRECTOR);

    // The accountant adds the account on the Accounts screen's API (PKR by default, an expense account).
    const made = await finance.post('/accounts', { code: NEW_CODE, name: NEW_NAME, group: 'expense' });
    expect([201, 409], `adding account ${NEW_CODE}`).toContain(made.status());
    const accounts: Array<{ id: string; code: string }> = await (await finance.get('/accounts')).json();
    const target = accounts.find((a) => a.code === NEW_CODE)!;
    expect(target, 'the new account').toBeDefined();

    const before = (await (await director.get('/settings/finance/account-roles')).json()) as RoleView[];
    expect(before).toHaveLength(8);
    const old = before.find((r) => r.role === ROLE)!.account;

    const { page, context } = await openAs(browser, DIRECTOR, '/settings?section=account-roles');
    let moved = false;
    try {
      const pageErrors: string[] = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));

      // Every role is listed in plain words, with the use of the account.
      for (const r of before) await expect(page.getByText(r.label, { exact: true }).first(), r.label).toBeVisible();
      await expect(page.getByText(/Cannot be moved once an entry has been posted/).first()).toBeVisible();

      // Pick the new account in the exchange-difference row and move the role.
      const select = page.locator(`#role-${ROLE}`);
      await expect(select).toBeVisible();
      await select.selectOption(target.id);
      const row = select.locator('xpath=ancestor::div[.//button][1]');
      await row.getByRole('button', { name: 'Move' }).click();

      const reasonDialog = page.getByRole('dialog', { name: new RegExp(`Move .* to account ${NEW_CODE}`) });
      await reasonDialog.getByRole('textbox').fill('Browser test: moving the role');
      await reasonDialog.getByRole('button', { name: 'Continue', exact: true }).click();
      await confirmAgain(page, DIRECTOR);
      await expect(toast(page, 'Saved')).toBeVisible();

      const after = (await (await director.get('/settings/finance/account-roles')).json()) as RoleView[];
      expect(after.find((r) => r.role === ROLE)!.account?.code).toBe(NEW_CODE);
      moved = true;
      expect(pageErrors, 'errors in the page').toEqual([]);
    } finally {
      await context.close();
      // Put it back (the old account is free again once the role has left it).
      if (moved && old) {
        await stepUpApi(director, DIRECTOR);
        const back = await director.put(`/settings/finance/account-roles/${ROLE}`, { accountId: old.id, reason: 'Browser test: putting the role back' });
        expect(back.status(), 'putting the role back').toBeLessThan(300);
      }
    }

    // The Owner sees the roles but has nothing to change.
    const owner = await openAs(browser, OWNER, '/settings?section=account-roles');
    try {
      await expect(owner.page.getByText(/^Accounts payable/).first()).toBeVisible();
      await expect(owner.page.getByRole('button', { name: /^(Move|Assign)$/ })).toHaveCount(0);
      await expect(owner.page.locator(`#role-${ROLE}`)).toHaveCount(0);
    } finally {
      await owner.context.close();
    }
  });
});
