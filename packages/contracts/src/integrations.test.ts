import { describe, expect, it } from 'vitest';
import {
  APOLLO_ACCOUNTS_MAX,
  createApolloAccountSchema,
  integrationToolSchema,
  isApolloLabel,
  isApolloTool,
  isIntegrationTool,
  isLinkedTool,
  SALES_EMAIL_CHECKS,
  updateIntegrationSchema,
} from './index';

describe('Module 16, Option B: Apollo account names (one rule everywhere)', () => {
  it('accepts the first account, added accounts and the other tools', () => {
    for (const tool of ['apollo', 'apollo-sara', 'apollo-team2', 'apollo-sales-01', 'apollo-ab', `apollo-${'a'.repeat(20)}`]) {
      expect(isApolloTool(tool)).toBe(true);
      expect(integrationToolSchema.safeParse(tool).success).toBe(true);
    }
    for (const tool of ['millionverifier', 'mailboxes', 'hubspot']) {
      expect(isApolloTool(tool)).toBe(false);
      expect(isIntegrationTool(tool)).toBe(true);
      expect(integrationToolSchema.safeParse(tool).success).toBe(true);
    }
  });

  it('rejects empty, short, long, upper-case and badly hyphenated names (the plan: apollo-, apollo-X, upper case, too long)', () => {
    for (const tool of [
      'apollo-',
      'apollo-X',
      'apollo-x',
      'Apollo',
      'APOLLO-SARA',
      'apollo-Sara',
      `apollo-${'a'.repeat(21)}`,
      'apollo--sara',
      'apollo-sara-',
      'apollo--',
      'apollo-sa--ra',
      'apollo-sa_ra',
      'apollo-sa ra',
      'apollo-sára',
      'apollosara',
      'apollo_sara',
      ' apollo',
      'salesforce',
      'HubSpot',
      'hubspot-sara',
      ' hubspot',
      '',
    ]) {
      expect(isApolloTool(tool), tool).toBe(false);
      expect(isIntegrationTool(tool), tool).toBe(false);
      expect(integrationToolSchema.safeParse(tool).success, tool).toBe(false);
    }
    expect(integrationToolSchema.safeParse(42).success).toBe(false);
  });

  it('checks the label on its own (what the add-account form sends)', () => {
    expect(['sara', 'team2', 'sales-01', 'ab'].map(isApolloLabel)).toEqual([true, true, true, true]);
    expect(['a', '', '-sara', 'sara-', 'sa--ra', 'Sara', 'a'.repeat(21)].map(isApolloLabel)).toEqual([false, false, false, false, false, false, false]);
  });

  it('every Apollo account, the mailboxes and HubSpot have users to link; MillionVerifier has none', () => {
    expect(['apollo', 'apollo-sara', 'mailboxes', 'hubspot'].map(isLinkedTool)).toEqual([true, true, true, true]);
    expect(isLinkedTool('millionverifier')).toBe(false);
  });

  it('a new account needs a valid label and a one-line team name, and nothing else', () => {
    expect(createApolloAccountSchema.safeParse({ label: 'sara', displayName: 'Team Sara' }).success).toBe(true);
    expect(createApolloAccountSchema.parse({ label: ' sara ', displayName: '  Team Sara ' })).toEqual({ label: 'sara', displayName: 'Team Sara' });
    for (const bad of [
      { label: 'Sara', displayName: 'Team Sara' },
      { label: 'sara-', displayName: 'Team Sara' },
      { label: 's', displayName: 'Team Sara' },
      { label: 'sara', displayName: 'T' },
      { label: 'sara', displayName: 'Team\nSara' },
      { label: 'sara', displayName: '<b>Team</b>' },
      { label: 'sara', displayName: 'x'.repeat(61) },
      { label: 'sara', displayName: 'Team Sara', apiKey: 'should-not-be-here' },
    ]) {
      expect(createApolloAccountSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(APOLLO_ACCOUNTS_MAX).toBeGreaterThanOrEqual(2);
  });

  it('a team name can be changed on its own', () => {
    expect(updateIntegrationSchema.safeParse({ displayName: 'Team Two' }).success).toBe(true);
    expect(updateIntegrationSchema.safeParse({}).success).toBe(false);
  });
});

describe('Module 16: MillionVerifier results are kept as given', () => {
  it('has disposable as its own result next to invalid, catch-all and unknown', () => {
    expect(SALES_EMAIL_CHECKS).toEqual(['unchecked', 'valid', 'invalid', 'disposable', 'catch_all', 'unknown']);
  });
});
