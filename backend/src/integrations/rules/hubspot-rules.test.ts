import { describe, expect, it } from 'vitest';
import { hubspotOwner } from './hubspot-rules';

/** Module 16, HubSpot slice 2 (docs/PLAN-HUBSPOT.md, AC2.1): one HubSpot owner turned into a tool user. Pure. */
const owner = (extra: Record<string, unknown> = {}) => ({ id: '101', email: 'hira@aceva.test', firstName: 'Hira', lastName: 'Baig', ...extra });

describe('hubspotOwner: the id', () => {
  it('takes the id as text', () => {
    expect(hubspotOwner(owner({ id: '101' }))).toEqual({ externalUserId: '101', name: 'Hira Baig', email: 'hira@aceva.test', archived: false });
  });

  it('takes the id as a number and gives the same text', () => {
    expect(hubspotOwner(owner({ id: 101 }))?.externalUserId).toBe('101');
    expect(hubspotOwner(owner({ id: 0 }))?.externalUserId).toBe('0');
  });

  it('trims spaces around the id, and keeps letters, digits, dashes and underscores', () => {
    expect(hubspotOwner(owner({ id: '  42 ' }))?.externalUserId).toBe('42');
    expect(hubspotOwner(owner({ id: 'ab_C-9' }))?.externalUserId).toBe('ab_C-9');
  });

  it('a missing, empty or non-text id gives null', () => {
    expect(hubspotOwner({ email: 'hira@aceva.test' })).toBeNull();
    for (const id of [null, undefined, '', '   ', true, false, {}, [], ['1']]) expect(hubspotOwner(owner({ id }))).toBeNull();
  });

  it('an odd id (a space, a slash, a quote, script, non-ASCII) gives null', () => {
    for (const id of ['1 2', 'a/b', "1'; DROP TABLE x;--", '<script>', '../1', 'id\n2', '١٢٣', 'a.b']) expect(hubspotOwner(owner({ id }))).toBeNull();
  });

  it('a number that is not a whole, safe number gives null', () => {
    for (const id of [1.5, -0.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 60]) expect(hubspotOwner(owner({ id }))).toBeNull();
  });

  it('an id of 40 characters is kept, one of 41 gives null', () => {
    expect(hubspotOwner(owner({ id: 'a'.repeat(40) }))?.externalUserId).toBe('a'.repeat(40));
    expect(hubspotOwner(owner({ id: 'a'.repeat(41) }))).toBeNull();
  });
});

describe('hubspotOwner: the email', () => {
  it('is lower-cased and trimmed', () => {
    expect(hubspotOwner(owner({ email: '  Hira@AcevaTech.COM ' }))?.email).toBe('hira@acevatech.com');
  });

  it('a missing email gives null (the owner is skipped)', () => {
    expect(hubspotOwner({ id: '101', firstName: 'Hira' })).toBeNull();
    for (const email of [null, undefined, '', '   ', 42, {}, true]) expect(hubspotOwner(owner({ email }))).toBeNull();
  });

  it('an invalid email gives null', () => {
    for (const email of ['not-an-email', 'a@b', '@aceva.test', 'a@', 'a b@aceva.test', 'a@@aceva.test', 'a@b@aceva.test', 'a@aceva test.com']) {
      expect(hubspotOwner(owner({ email })), email).toBeNull();
    }
  });

  it('an email of 254 characters is kept, one of 255 gives null', () => {
    const at = (n: number) => `${'a'.repeat(n - '@b.co'.length)}@b.co`;
    expect(hubspotOwner(owner({ email: at(254) }))?.email).toHaveLength(254);
    expect(hubspotOwner(owner({ email: at(255) }))).toBeNull();
  });

  it('keeps a plus tag and a dot in the name part', () => {
    expect(hubspotOwner(owner({ email: 'Hira.Baig+crm@Aceva.Test' }))?.email).toBe('hira.baig+crm@aceva.test');
  });
});

describe('hubspotOwner: the name', () => {
  it('is the first and last name together, trimmed', () => {
    expect(hubspotOwner(owner({ firstName: '  Hira ', lastName: ' Baig  ' }))?.name).toBe('Hira Baig');
  });

  it('is one of them alone when the other is missing or blank', () => {
    expect(hubspotOwner(owner({ lastName: undefined }))?.name).toBe('Hira');
    expect(hubspotOwner(owner({ lastName: '   ' }))?.name).toBe('Hira');
    expect(hubspotOwner(owner({ firstName: null }))?.name).toBe('Baig');
  });

  it('falls back to the (lower-cased) email when there is no name at all', () => {
    expect(hubspotOwner({ id: '7', email: 'Kamran@Aceva.Test' })?.name).toBe('kamran@aceva.test');
    expect(hubspotOwner(owner({ firstName: '', lastName: '  ' }))?.name).toBe('hira@aceva.test');
    expect(hubspotOwner(owner({ firstName: 12, lastName: {} }))?.name).toBe('hira@aceva.test');
  });

  it('is capped at 200 characters', () => {
    expect(hubspotOwner(owner({ firstName: 'x'.repeat(150), lastName: 'y'.repeat(150) }))?.name).toHaveLength(200);
    expect(hubspotOwner(owner({ firstName: 'x'.repeat(200) }))?.name).toBe('x'.repeat(200));
    expect(hubspotOwner(owner({ firstName: 'x'.repeat(5000), lastName: undefined }))?.name).toHaveLength(200);
    // the email used as the name is capped as well
    const long = `${'a'.repeat(240)}@b.co`;
    expect(hubspotOwner({ id: '8', email: long })?.name).toHaveLength(200);
  });

  it('keeps special characters as they are (they are shown as text, never run)', () => {
    expect(hubspotOwner(owner({ firstName: "O'Brien", lastName: '<b>Z</b>' }))?.name).toBe("O'Brien <b>Z</b>");
  });
});

describe('hubspotOwner: archived', () => {
  it('is true only for the boolean true', () => {
    expect(hubspotOwner(owner({ archived: true }))?.archived).toBe(true);
  });

  it('is false for false, missing, and anything that is not the boolean true', () => {
    expect(hubspotOwner(owner({ archived: false }))?.archived).toBe(false);
    expect(hubspotOwner(owner())?.archived).toBe(false);
    for (const archived of ['true', 1, 'yes', null, {}, []]) expect(hubspotOwner(owner({ archived }))?.archived, String(archived)).toBe(false);
  });

  it('an archived owner is still returned (the caller leaves it out)', () => {
    expect(hubspotOwner(owner({ archived: true }))).toMatchObject({ externalUserId: '101', archived: true });
  });
});

describe('hubspotOwner: nothing else leaks through', () => {
  it('returns only the id, name, email and archived flag', () => {
    const result = hubspotOwner(owner({ userId: 5, teams: [{ id: '1', name: 'Sales' }], createdAt: '2026-01-01', secret: 'x' }));
    expect(Object.keys(result!).sort()).toEqual(['archived', 'email', 'externalUserId', 'name']);
  });
});
