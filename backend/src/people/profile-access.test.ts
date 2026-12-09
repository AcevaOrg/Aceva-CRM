import { describe, expect, it } from 'vitest';
import { computeProfileAccess } from './profile-access';

const perms = (...granted: string[]) => (p: string) => granted.includes(p);
const DIRECTOR = perms('org.manage', 'people.manage', 'people.manage_pay', 'people.view_personal', 'people.view_pay');
const HR = perms('people.manage', 'people.view_personal');
const OWNER = perms('people.view_personal', 'people.view_pay');
const EMPLOYEE = perms();

const own = (can: (p: string) => boolean, isOwner = false) => computeProfileAccess({ isSelf: true, isAbove: false, lowerRank: false, isOwner, can });

describe('own profile', () => {
  it('the Director (any department) edits their own Basic, Personal (CNIC too) and job fields, never their own pay', () => {
    expect(own(DIRECTOR).edit).toEqual({ basic: true, job: true, personal: 'all', pay: false, documents: true });
  });

  it('the CEO / Founder / Owner edits their own Basic, Personal (CNIC too) and job fields, never their own pay', () => {
    expect(own(OWNER, true).edit).toEqual({ basic: true, job: true, personal: 'all', pay: false, documents: true });
  });

  it('HR and employees keep to their own contact details', () => {
    for (const can of [HR, EMPLOYEE]) {
      expect(own(can).edit).toEqual({ basic: false, job: false, personal: 'contact', pay: false, documents: true });
    }
  });

  it('the Director still edits nobody above them', () => {
    const upward = computeProfileAccess({ isSelf: false, isAbove: false, lowerRank: false, isOwner: false, can: DIRECTOR });
    expect(upward.edit).toEqual({ basic: false, job: false, personal: 'none', pay: false, documents: false });
  });

  it('the CEO / Founder / Owner still edits nobody else', () => {
    const others = computeProfileAccess({ isSelf: false, isAbove: true, lowerRank: true, isOwner: true, can: OWNER });
    expect(others.edit).toEqual({ basic: false, job: false, personal: 'none', pay: false, documents: false });
  });
});
