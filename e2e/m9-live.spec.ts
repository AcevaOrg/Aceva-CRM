import { expect, test } from '@playwright/test';
import { apiAs, openAs } from './auth-helpers';
import { screenLoadsFromServer, stepUpApi } from './live-screen';

/** Module 9 (finance ledger) screens against the real server, logged in for real. */
const DEV = 'ACV-0006';
const FINANCE = 'ACV-0010';
const DIRECTOR = 'ACV-0003';
const OWNER = 'ACV-0001';

test.describe.configure({ mode: 'serial' });

const SCREENS: Array<{ who: string; path: string; endpoint: RegExp }> = [
  { who: FINANCE, path: '/finance/ledger', endpoint: /\/api\/v1\/journal-entries$/ },
  { who: FINANCE, path: '/finance/ledger/new', endpoint: /\/api\/v1\/accounts$/ },
  { who: FINANCE, path: '/finance/accounts', endpoint: /\/api\/v1\/accounts$/ },
  { who: FINANCE, path: '/finance/banking', endpoint: /\/api\/v1\/bank-accounts$/ },
  { who: FINANCE, path: '/finance/bills', endpoint: /\/api\/v1\/bills$/ },
  { who: FINANCE, path: '/finance/parties', endpoint: /\/api\/v1\/parties$/ },
  { who: FINANCE, path: '/finance/close', endpoint: /\/api\/v1\/periods(\/\d{4}-\d{2})?$/ },
];

for (const s of SCREENS) {
  test(`${s.path} as ${s.who} loads from the real API`, async ({ browser }) => {
    const { page, context } = await openAs(browser, s.who, '/');
    await screenLoadsFromServer(page, s.path, s.endpoint);
    await context.close();
  });
}

test('a journal entry made through the API opens on its detail screen', async ({ browser, playwright }) => {
  const fin = await apiAs(playwright, FINANCE);
  const accounts: Array<{ id: string; code: string }> = await (await fin.get('/accounts')).json();
  const id = (code: string) => accounts.find((a) => a.code === code)!.id;
  const entry = await fin.post('/journal-entries', { date: '2026-10-15', description: 'E2E office supplies', lines: [{ accountId: id('5200'), debit: '1500' }, { accountId: id('1100'), credit: '1500' }] });
  expect(entry.status()).toBe(201);
  const { id: entryId, number } = await entry.json();
  const { page, context } = await openAs(browser, FINANCE, '/');
  await screenLoadsFromServer(page, `/finance/ledger/${entryId}`, new RegExp(`/api/v1/journal-entries/${entryId}$`));
  await expect(page.getByText(number).first()).toBeVisible();
  await context.close();
});

test('approval rules (D26): no tiers; the Director approves any amount, and only the Director changes the rules, after confirming again', async ({ browser, playwright }) => {
  // Real timing: "confirm again" waits for a fresh authenticator code (a code is never used twice).
  test.setTimeout(150_000);
  const director = await apiAs(playwright, DIRECTOR);
  const owner = await apiAs(playwright, OWNER);
  const fin = await apiAs(playwright, FINANCE);

  // the rules come from the server: two amounts, and no list of approval limits any more
  const rules = await (await fin.get('/settings/finance')).json();
  expect(Object.keys(rules).sort()).toEqual(['financeYearStartMonth', 'ownerNotifyAbove', 'stepUpAbove']);
  const next = { ...rules, reason: 'Browser test: the same values again' }; // the same values, so nothing else changes

  // D26 removed the approval tiers: the old route takes no change from anybody, the Director and the Owner included, and
  // Finance, who may not open the settings, cannot even read it
  const oldLimits = { reason: 'Browser test: the old tiers', limits: [{ approverLevel: 2, maxAmount: null, label: 'Director' }] };
  for (const [who, api] of [[FINANCE, fin], [DIRECTOR, director], [OWNER, owner]] as const) {
    expect((await api.put('/settings/approval-limits', oldLimits)).status(), `PUT as ${who}`).toBe(404);
  }
  expect((await fin.get('/settings/approval-limits')).status(), `GET as ${FINANCE}`).toBe(404);

  // an amount far above every former tier still waits for the Director, and posting it asks him to confirm again
  const accounts: Array<{ id: string; code: string }> = await (await fin.get('/accounts')).json();
  const id = (code: string) => accounts.find((a) => a.code === code)!.id;
  const made = await fin.post('/journal-entries', { date: '2026-10-15', description: 'E2E very large entry', submit: true, lines: [{ accountId: id('5200'), debit: '25000000' }, { accountId: id('1100'), credit: '25000000' }] });
  expect(made.status(), await made.text()).toBe(201);
  const large = await made.json();
  expect(large.requiredLevel).toBe(2);
  expect((await fin.post(`/journal-entries/${large.id}/approve`)).status()).toBe(404); // the maker never approves
  const byOwner = await owner.post(`/journal-entries/${large.id}/approve`);
  expect(byOwner.status()).toBe(403); // the Owner only views what Finance made
  expect(await byOwner.json()).toMatchObject({ code: 'approval_limit' });
  const unconfirmed = await director.post(`/journal-entries/${large.id}/approve`);
  expect(unconfirmed.status()).toBe(403);
  expect(await unconfirmed.json()).toMatchObject({ code: 'step_up_required' });

  // only the Director changes the rules, and only after confirming again
  const early = await director.put('/settings/finance', next);
  expect(early.status()).toBe(403);
  expect(await early.json()).toMatchObject({ code: 'step_up_required' });
  expect((await fin.put('/settings/finance', next)).status()).toBe(404);
  await stepUpApi(owner, OWNER);
  expect((await owner.put('/settings/finance', next)).status()).toBe(404);

  await stepUpApi(director, DIRECTOR);
  const posted = await director.post(`/journal-entries/${large.id}/approve`);
  expect(posted.status(), await posted.text()).toBe(200);
  expect((await posted.json()).status).toBe('posted');
  const saved = await director.put('/settings/finance', next);
  expect(saved.status(), await saved.text()).toBe(200);
  expect(await saved.json()).toMatchObject(rules);
  expect(await (await fin.get('/settings/finance')).json()).toEqual(rules);
  // the Owner was told about the large entry (told, not asked)
  const told = await (await director.get(`/audit?rawAction=finance.entry.owner_notified&recordId=${large.number}`)).json();
  expect(told.total).toBeGreaterThanOrEqual(1);

  // the old tier route still takes no change after confirming again; for the Director it only says where the rules are now
  for (const api of [director, owner]) expect((await api.put('/settings/approval-limits', next)).status()).toBe(404);
  const pointer = await (await director.get('/settings/approval-limits')).json();
  expect(pointer).toMatchObject({ kind: 'linked', canEdit: false, linkedTo: { endpoint: '/settings/finance' } });
  expect(pointer).not.toHaveProperty('limits');

  // the screen says the same; only the Director has a Save button
  for (const who of [DIRECTOR, OWNER]) {
    const { page, context } = await openAs(browser, who, '/settings?section=approval-limits');
    await expect(page.getByText('The Director approves every journal entry, whatever its amount. There are no approval tiers and no amount limits.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save changes' }), who).toHaveCount(who === DIRECTOR ? 1 : 0);
    await context.close();
  }
});

test('finance is not reachable for a developer: the server answers 404', async ({ playwright }) => {
  const dev = await apiAs(playwright, DEV);
  for (const path of ['/journal-entries', '/bank-accounts', '/periods', '/accounts', '/settings/finance', '/settings/approval-limits']) {
    expect((await dev.get(path)).status(), path).toBe(404);
  }
});
