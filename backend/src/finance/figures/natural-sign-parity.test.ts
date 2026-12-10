import { describe, expect, it } from 'vitest';
import { naturalSign as serviceNaturalSign } from '../ledger-query.service';
import { naturalSign } from './account-classes';

// The ledger query service no longer has its own naturalSign: it re-exports the one in account-classes.ts (one definition, S2b).
// This file loads the service on purpose (heavy: Nest and the Prisma client) so a later edit cannot give it a second copy again.
describe('naturalSign in ledger-query.service.ts is the one in account-classes.ts', () => {
  it('is the same function', () => {
    expect(serviceNaturalSign).toBe(naturalSign);
  });

  it.each(['asset', 'liability', 'equity', 'income', 'expense'] as const)('%s gives the same sign', (group) => {
    expect(naturalSign(group)).toBe(serviceNaturalSign(group));
  });
});
