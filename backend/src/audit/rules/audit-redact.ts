/**
 * What is NEVER shown in the audit screen, its search answers, the CSV export or an email: secrets, tokens, authenticator seeds, bank
 * account numbers, IBANs, CNICs, and (to people without the right) salary and finance figures. Pure: no Nest, no Prisma, no database.
 *
 * The writers of `audit_log` rows already keep secrets out of `details` (an `employee.pay.updated` row stores the NAMES of the changed
 * fields only, a password change stores nothing about the password), so this is defence in depth: one pass over the details and the
 * reason before anything leaves the server, so a future writer's slip does not become a leak.
 *
 * Rules, by the NAME of a key at any depth (case, camelCase, snake_case and dashes do not matter):
 *   secret      always removed: password, passwd, passphrase, secret, token, totp, otp, pwd, pin, seed, salt,
 *               api/access/private/encryption/signing/HMAC key, a field named just `key` (`keyId` or `dedupeKey` are shown),
 *               credential, authorization, cookie, session id, csrf, recovery/backup/verification/2fa codes
 *   identifier  always removed: bank account number, IBAN, card number, CVV, routing number, SWIFT, CNIC, national id, passport number
 *   pay         removed unless the viewer has the pay right (`people.view_pay` or `payroll.view`): salary, net pay, gross pay, basic pay,
 *               wage, CTC, compensation, allowance, bonus, deduction, income tax, ... (whole keys or key endings; `salaryViewsPerHour`,
 *               an alert threshold, is NOT a salary)
 *   finance     removed unless the viewer has `finance.view`: amount (and keys ending in amount), debit, credit, balance, total, and the
 *               approval thresholds (step-up above, notify Owner above)
 * A removed key is dropped together with its value; the list of dropped paths (key names only, never values) is returned so the
 * screen can say "2 fields hidden". Values are also scrubbed wherever they are text (details and reason): a CNIC written with dashes
 * (or after the word CNIC), an IBAN, a bearer token, a JSON web token and a private key block become `[hidden]`.
 *
 * Signature chosen where the design left it open: `redactDetails(details, rights)` returns `{ value, hidden }` (the design's was the
 * cleaned details only); `redactText(text)` is the same scrub for a free-text field such as the reason.
 */

/** What the viewer may see beyond the always-hidden things. */
export interface RedactRights {
  canSeePay: boolean;
  canSeeFinance: boolean;
}

/** The strictest reading: no pay, no finance figures. */
export const NO_RIGHTS: RedactRights = { canSeePay: false, canSeeFinance: false };

/** What replaces a scrubbed piece of text. */
export const HIDDEN_TEXT = '[hidden]';

type Permissions = ReadonlySet<string> | readonly string[];
const has = (perms: Permissions, key: string): boolean => (Array.isArray(perms) ? (perms as readonly string[]).includes(key) : (perms as ReadonlySet<string>).has(key));

/** The rights of a viewer with these permissions. */
export function rightsFromPermissions(perms: Permissions): RedactRights {
  return {
    canSeePay: has(perms, 'people.view_pay') || has(perms, 'payroll.view'),
    canSeeFinance: has(perms, 'finance.view'),
  };
}

export type KeyClass = 'secret' | 'identifier' | 'pay' | 'finance';

/** Lower case, letters and digits only: `apiKey`, `api_key` and `API-KEY` all give `apikey`. */
function compact(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** The words of a key: `bankAccountNumber` and `bank_account_number` give bank, account, number. */
function words(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w !== '');
}

const SECRET_SUBSTRINGS = [
  'password', 'passwd', 'passphrase', 'secret', 'token', 'totp', 'apikey', 'accesskey', 'privatekey', 'encryptionkey', 'signingkey', 'credential',
  'authorization', 'cookie', 'sessionid', 'csrf', 'recoverycode', 'backupcode', 'verificationcode', 'twofactorcode', 'mfacode', 'authcode',
  'hmackey',
];
const SECRET_WORDS = new Set(['otp', 'pwd', 'pin', 'seed', 'salt']);
/** Whole names only: a bare `key` may hold anything, while many ordinary names end in "Key". */
const SECRET_EXACT = new Set(['key']);

const IDENTIFIER_SUBSTRINGS = ['accountnumber', 'accountno', 'acctno', 'bankaccount', 'iban', 'cardnumber', 'cvv', 'cvc', 'routingnumber', 'swiftcode', 'cnic', 'nationalid', 'passportnumber'];

const PAY_EXACT = new Set([
  'salary', 'salaries', 'salaryamount', 'basicsalary', 'netsalary', 'grosssalary', 'pay', 'payamount', 'netpay', 'grosspay', 'basicpay', 'monthlypay',
  'wage', 'wages', 'ctc', 'compensation', 'allowance', 'allowances', 'bonus', 'deduction', 'deductions', 'incometax', 'taxamount', 'netamount',
]);
const PAY_ENDINGS = ['salary', 'netpay', 'grosspay', 'basicpay', 'wage', 'compensation', 'allowance', 'bonus', 'deduction'];

const FINANCE_EXACT = new Set(['amount', 'amounts', 'debit', 'credit', 'balance', 'total', 'stepupabove', 'ownernotifyabove', 'ceonotifiedabove', 'confirmagainabove']);

/** Which rule a key falls under, or null when it is shown. */
export function keyClass(key: string): KeyClass | null {
  const c = compact(key);
  if (c === '') return null;
  if (SECRET_EXACT.has(c) || SECRET_SUBSTRINGS.some((s) => c.includes(s)) || words(key).some((w) => SECRET_WORDS.has(w))) return 'secret';
  if (IDENTIFIER_SUBSTRINGS.some((s) => c.includes(s))) return 'identifier';
  if (PAY_EXACT.has(c) || PAY_ENDINGS.some((e) => c.endsWith(e))) return 'pay';
  if (FINANCE_EXACT.has(c) || c.endsWith('amount')) return 'finance';
  return null;
}

/** True when the viewer may not see a key of this class. Secrets and identifiers are never shown. */
function hiddenFrom(klass: KeyClass, rights: RedactRights): boolean {
  if (klass === 'secret' || klass === 'identifier') return true;
  return klass === 'pay' ? !rights.canSeePay : !rights.canSeeFinance;
}

/* ------------------------------------------------------------------ text */

const SCRUBS: ReadonlyArray<RegExp> = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/g,
  /\bPK\d{2}[A-Z]{4}\d{16}\b/g,
  /\b\d{5}-\d{7}-\d\b/g,
  /\b(cnic|nic|id card)\b[^0-9\n]{0,8}\d{13}\b/gi,
];

/** A text with every CNIC, IBAN, bearer token, JSON web token and private key replaced by `[hidden]`. Null and empty pass through. */
export function redactText(text: string | null | undefined): string | null {
  if (text === null || text === undefined) return null;
  let out = text;
  for (const pattern of SCRUBS) out = out.replace(pattern, HIDDEN_TEXT);
  return out;
}

/* ------------------------------------------------------------------ details */

export interface RedactedDetails {
  /** The details without the removed keys, with scrubbed text. null stays null. */
  value: unknown;
  /** Paths of the keys that were removed ("after.apiKey"); key names only. */
  hidden: string[];
}

const MAX_DEPTH = 12;

/** The details as the viewer may see them. Never changes its input. */
export function redactDetails(details: unknown, rights: RedactRights = NO_RIGHTS): RedactedDetails {
  const hidden: string[] = [];
  const walk = (value: unknown, path: string, depth: number): unknown => {
    if (value === null || value === undefined) return value ?? null;
    if (typeof value === 'string') return redactText(value);
    if (typeof value !== 'object') return value;
    if (value instanceof Date) return value.toISOString();
    if (depth >= MAX_DEPTH) return '[too deep]';
    if (Array.isArray(value)) return value.map((item) => walk(item, path, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const klass = keyClass(key);
      if (klass !== null && hiddenFrom(klass, rights)) {
        hidden.push(path === '' ? key : `${path}.${key}`);
        continue;
      }
      out[key] = walk(item, path === '' ? key : `${path}.${key}`, depth + 1);
    }
    return out;
  };
  return { value: walk(details, '', 0), hidden };
}
