import type { ProfileAccessView } from '@aceva/contracts';

/**
 * Who can see and change which part of a profile (plan section 7).
 *
 *   Basic      everyone (the staff directory)
 *   Job        the employee, the levels above them (their reporting line), and Director/HR who manage people
 *   Personal   the employee, HR, the Director and the CEO / Founder / Owner      (permission people.view_personal)
 *   Pay        the employee (own only), the Director, the CEO / Founder / Owner and the finance duty person (people.view_pay)
 *   Documents  the employee, HR, the Director and the CEO / Founder / Owner      (people.view_personal)
 *
 * Changes:
 *   - the employee changes only their own phone, address and emergency contact
 *   - Director or HR (people.manage) change job-related fields, for people of lower rank or below them
 *   - only the Director (people.manage_pay) changes pay, never their own. One exception, outside this function: the
 *     Finance duty (payroll.prepare) sets the fixed salary alone from Payroll, never its own
 *   - levels and reporting lines change only through the Director's rules of Module 1 (org.manage); the Director gets
 *     the Job form for people below them anyway (people.manage). The CEO / Founder / Owner sees everything and edits
 *     nobody else's profile.
 *   - the Director (the role with both people.manage and org.manage), in whatever department they sit, and the
 *     CEO / Founder / Owner (Level 1) keep their own details up to date: Basic, Personal (CNIC too) and the job fields.
 *     Never their own pay, level or reporting line. HR and everyone else keep to the contact details of their own profile.
 *
 * Pure function: the server calls it for every request, and the screens receive the result.
 */
export interface AccessInputs {
  isSelf: boolean;
  /** The caller is above the person in the reporting line. */
  isAbove: boolean;
  /** The person's level is strictly lower in rank than the caller's (a larger level number). */
  lowerRank: boolean;
  /** The caller is the CEO / Founder / Owner (Level 1). */
  isOwner: boolean;
  can: (permission: string) => boolean;
}

export function computeProfileAccess({ isSelf, isAbove, lowerRank, isOwner, can }: AccessInputs): ProfileAccessView {
  const manages = can('people.manage');
  // Director or HR may act on people of lower rank or below them in the line, never on themselves.
  const administers = manages && !isSelf && (lowerRank || isAbove);
  const structural = can('org.manage') && !isSelf && (lowerRank || isAbove);
  // The Director on their own profile (any department): everything but pay, level and reporting line.
  // The CEO / Founder / Owner on their own profile: the same, since nobody sits above them to do it.
  const ownSelf = isSelf && ((manages && can('org.manage')) || isOwner);
  const personalRole = can('people.view_personal');
  const payRole = can('people.view_pay');
  const job = isSelf || isAbove || manages;

  return {
    isSelf,
    see: {
      basic: true,
      job,
      personal: isSelf || personalRole,
      pay: isSelf || payRole,
      documents: isSelf || personalRole,
      history: job,
    },
    edit: {
      basic: administers || ownSelf,
      job: administers || structural || ownSelf,
      personal: administers || ownSelf ? 'all' : isSelf ? 'contact' : 'none',
      pay: can('people.manage_pay') && !isSelf && (lowerRank || isAbove),
      documents: isSelf || administers,
    },
    revealCnic: isSelf || personalRole,
    revealPay: isSelf || payRole,
  };
}
