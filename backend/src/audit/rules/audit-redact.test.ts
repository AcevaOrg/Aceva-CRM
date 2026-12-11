import { describe, expect, it } from 'vitest';
import { DUTY_SEEDS, ROLE_SEEDS } from '../../../prisma/permission-catalogue';
import { HIDDEN_TEXT, NO_RIGHTS, keyClass, redactDetails, redactText, rightsFromPermissions, type RedactRights } from './audit-redact';

const PAY: RedactRights = { canSeePay: true, canSeeFinance: false };
const FINANCE: RedactRights = { canSeePay: false, canSeeFinance: true };
const ALL: RedactRights = { canSeePay: true, canSeeFinance: true };

describe('keyClass', () => {
  it('finds secrets whatever the spelling', () => {
    for (const key of [
      'password', 'Password', 'newPassword', 'current_password', 'passwordHash', 'password-hash', 'tokenHash', 'resetToken', 'accessToken', 'TOKEN',
      'secret', 'clientSecret', 'totpSecret', 'totp', 'otp', 'oneTimeOtp', 'apiKey', 'api_key', 'API-KEY', 'accessKey', 'privateKey', 'encryptionKey', 'signingKey',
      'credentials', 'authorization', 'cookie', 'sessionId', 'csrfToken', 'recoveryCode', 'backupCodes', 'verificationCode', 'twoFactorCode', 'seed', 'authenticatorSeed', 'pwd', 'pin',
      'key', 'Key', 'KEY', 'hmacKey', 'hmac_key', 'HMAC-KEY', 'backupHmacKey', 'salt', 'Salt', 'keySalt', 'hash_salt',
    ]) {
      expect(keyClass(key), key).toBe('secret');
    }
  });

  it('removes a bare key, an HMAC key and a salt at any depth, and keeps ordinary names that only end in "Key" or contain "salt"', () => {
    const result = redactDetails({ after: { key: 'k1', list: [{ hmacKey: 'k2', salt: 'k3' }], keyId: 'b2', dedupeKey: 'audit.chain:57', sectionKey: 'retention', basalt: 'stone' } }, ALL);
    expect(result.value).toEqual({ after: { list: [{}], keyId: 'b2', dedupeKey: 'audit.chain:57', sectionKey: 'retention', basalt: 'stone' } });
    expect(result.hidden.sort()).toEqual(['after.key', 'after.list.hmacKey', 'after.list.salt']);
    expect(JSON.stringify(result.value)).not.toMatch(/k1|k2|k3/);
  });

  it('finds identifiers: bank numbers, IBAN, card, CNIC', () => {
    for (const key of ['accountNumber', 'account_number', 'bankAccountNumber', 'accountNo', 'iban', 'IBAN', 'cardNumber', 'cvv', 'routingNumber', 'swiftCode', 'cnic', 'CNIC', 'nationalId', 'passportNumber']) {
      expect(keyClass(key), key).toBe('identifier');
    }
  });

  it('finds salary and pay keys by whole key or ending, but not an alert threshold', () => {
    for (const key of ['salary', 'basicSalary', 'netSalary', 'newSalary', 'oldSalary', 'monthlySalary', 'netPay', 'grossPay', 'basic_pay', 'pay', 'wage', 'ctc', 'allowance', 'bonus', 'deductions', 'incomeTax']) {
      expect(keyClass(key), key).toBe('pay');
    }
    expect(keyClass('salaryViewsPerHour')).toBeNull();
    expect(keyClass('payoutEntry')).toBeNull();
    expect(keyClass('paid')).toBeNull();
    expect(keyClass('payrollRun')).toBeNull();
  });

  it('finds finance amounts and thresholds', () => {
    for (const key of ['amount', 'totalAmount', 'creditAmount', 'debit', 'credit', 'balance', 'total', 'stepUpAbove', 'ownerNotifyAbove', 'ceoNotifiedAbove']) {
      expect(keyClass(key), key).toBe('finance');
    }
  });

  it('shows ordinary keys', () => {
    for (const key of ['before', 'after', 'status', 'name', 'bankName', 'currency', 'lines', 'rate', 'level', 'reportsTo', 'fields', 'section', 'field', 'sha256', 'entry', 'runNumber', 'empId', 'count', 'keyId', 'footprint', 'hotpot', 'spinner']) {
      expect(keyClass(key), key).toBeNull();
    }
    expect(keyClass('')).toBeNull();
    expect(keyClass('---')).toBeNull();
  });
});

describe('redactDetails', () => {
  it('removes a secret at any depth and keeps the rest (the example of the design)', () => {
    const result = redactDetails({ before: { x: 1 }, after: { apiKey: 'a' } });
    expect(result.value).toEqual({ before: { x: 1 }, after: {} });
    expect(result.hidden).toEqual(['after.apiKey']);
  });

  it('removes secrets inside arrays of objects and deep objects', () => {
    const result = redactDetails({ list: [{ name: 'a', password: 'p' }, { name: 'b', nested: { totpSecret: 'x', keep: 1 } }], token: 't' });
    expect(result.value).toEqual({ list: [{ name: 'a' }, { name: 'b', nested: { keep: 1 } }] });
    expect(result.hidden.sort()).toEqual(['list.nested.totpSecret', 'list.password', 'token']);
  });

  it('always removes bank account numbers, IBANs and CNICs, even for a viewer with every right', () => {
    const details = { accountNumber: '0123456789', iban: 'PK36SCBL0000001123456702', cnic: '35202-1234567-1', bankName: 'HBL' };
    expect(redactDetails(details, ALL).value).toEqual({ bankName: 'HBL' });
    expect(redactDetails(details, NO_RIGHTS).value).toEqual({ bankName: 'HBL' });
  });

  it('removes salary figures unless the viewer has the pay right', () => {
    const details = { before: { salary: 100000, level: 5 }, after: { salary: 120000, level: 5 } };
    expect(redactDetails(details, NO_RIGHTS).value).toEqual({ before: { level: 5 }, after: { level: 5 } });
    expect(redactDetails(details, FINANCE).value).toEqual({ before: { level: 5 }, after: { level: 5 } });
    expect(redactDetails(details, PAY).value).toEqual(details);
    expect(redactDetails(details, NO_RIGHTS).hidden).toEqual(['before.salary', 'after.salary']);
  });

  it('removes finance amounts unless the viewer has finance.view', () => {
    const details = { before: { stepUpAbove: '50000.00' }, after: { stepUpAbove: '40000.00' }, amount: '1250.00', entry: 'JE-1' };
    expect(redactDetails(details, NO_RIGHTS).value).toEqual({ before: {}, after: {}, entry: 'JE-1' });
    expect(redactDetails(details, PAY).value).toEqual({ before: {}, after: {}, entry: 'JE-1' });
    expect(redactDetails(details, FINANCE).value).toEqual(details);
  });

  it('keeps the alert-rule thresholds that merely have "salary" in the name', () => {
    const details = { before: { salaryViewsPerHour: 5, largeExportRows: 500 }, after: { salaryViewsPerHour: 3, largeExportRows: 500 } };
    expect(redactDetails(details, NO_RIGHTS).value).toEqual(details);
  });

  it('keeps ordinary details exactly as they are (values, nulls, booleans, numbers, arrays)', () => {
    const details = { status: 'posted', level: 3, on: true, off: false, nothing: null, list: [1, 'two', null], nested: { a: { b: { c: 'd' } } }, fields: ['Phone', 'Address'] };
    const result = redactDetails(details);
    expect(result.value).toEqual(details);
    expect(result.hidden).toEqual([]);
  });

  it('passes null, undefined and plain values through', () => {
    expect(redactDetails(null).value).toBeNull();
    expect(redactDetails(undefined).value).toBeNull();
    expect(redactDetails('hello').value).toBe('hello');
    expect(redactDetails(5).value).toBe(5);
  });

  it('never changes the input', () => {
    const details = { after: { apiKey: 'a', keep: 'PK36SCBL0000001123456702' }, list: [{ password: 'p' }] };
    const copy = structuredClone(details);
    redactDetails(details, NO_RIGHTS);
    expect(details).toEqual(copy);
  });

  it('scrubs sensitive text inside values', () => {
    const result = redactDetails({ note: 'Paid to PK36SCBL0000001123456702 today', list: ['CNIC 35202-1234567-1'], fine: 'ACV-0003' });
    expect(result.value).toEqual({ note: `Paid to ${HIDDEN_TEXT} today`, list: [`CNIC ${HIDDEN_TEXT}`], fine: 'ACV-0003' });
  });

  it('stops at a depth limit instead of walking forever', () => {
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 30; i += 1) deep = { next: deep };
    const text = JSON.stringify(redactDetails(deep).value);
    expect(text).toContain('[too deep]');
    expect(text).not.toContain('leaf');
  });

  it('turns a date into text', () => {
    expect(redactDetails({ at: new Date('2026-11-20T09:05:07.123Z') }).value).toEqual({ at: '2026-11-20T09:05:07.123Z' });
  });

  it('shows the key names it removed and never a value', () => {
    const result = redactDetails({ password: 'hunter2-very-secret', after: { salary: 123456 } });
    expect(JSON.stringify(result)).not.toContain('hunter2');
    expect(JSON.stringify(result)).not.toContain('123456');
  });
});

describe('redactText', () => {
  it('passes null, undefined and ordinary text', () => {
    expect(redactText(null)).toBeNull();
    expect(redactText(undefined)).toBeNull();
    expect(redactText('')).toBe('');
    expect(redactText('Checked the invoice with ACV-0003 on 2026-11-20')).toBe('Checked the invoice with ACV-0003 on 2026-11-20');
  });

  it('scrubs a CNIC with dashes, or after the word CNIC', () => {
    expect(redactText('CNIC 35202-1234567-1 checked')).toBe(`CNIC ${HIDDEN_TEXT} checked`);
    expect(redactText('cnic: 3520212345671')).toBe(HIDDEN_TEXT);
    expect(redactText('ID card 3520212345671')).toBe(HIDDEN_TEXT);
  });

  it('keeps a bare 13-digit number such as a timestamp', () => {
    expect(redactText('at 1763629507123 ms')).toBe('at 1763629507123 ms');
  });

  it('scrubs an IBAN, a bearer token, a web token and a private key block', () => {
    expect(redactText('to PK36SCBL0000001123456702.')).toBe(`to ${HIDDEN_TEXT}.`);
    expect(redactText('Authorization: Bearer abc123.def-456_ghi')).toBe(`Authorization: ${HIDDEN_TEXT}`);
    expect(redactText('jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U end')).toBe(`jwt ${HIDDEN_TEXT} end`);
    expect(redactText('-----BEGIN PRIVATE KEY-----\nMIIEvQIBADAN\n-----END PRIVATE KEY-----')).toBe(HIDDEN_TEXT);
    expect(redactText('-----BEGIN RSA PRIVATE KEY-----\nMIIEvQ')).toBe(HIDDEN_TEXT);
  });

  it('scrubs more than one match', () => {
    expect(redactText('35202-1234567-1 and 35202-7654321-9')).toBe(`${HIDDEN_TEXT} and ${HIDDEN_TEXT}`);
  });
});

describe('rightsFromPermissions', () => {
  const persona = (role: string, duties: string[] = []): Set<string> =>
    new Set([...ROLE_SEEDS.find((r) => r.key === role)!.permissions, ...duties.flatMap((d) => DUTY_SEEDS.find((x) => x.key === d)!.permissions)]);

  it('gives the Owner and the Director both rights, the finance person both, the CTO and a developer neither', () => {
    expect(rightsFromPermissions(persona('owner'))).toEqual(ALL);
    expect(rightsFromPermissions(persona('director', ['hr', 'sales_manager']))).toEqual(ALL);
    expect(rightsFromPermissions(persona('finance', ['finance']))).toEqual(ALL);
    expect(rightsFromPermissions(persona('cto'))).toEqual(NO_RIGHTS);
    expect(rightsFromPermissions(persona('employee'))).toEqual(NO_RIGHTS);
    expect(rightsFromPermissions(persona('sales'))).toEqual(NO_RIGHTS);
  });

  it('takes an array too and each right on its own', () => {
    expect(rightsFromPermissions(['people.view_pay'])).toEqual(PAY);
    expect(rightsFromPermissions(['payroll.view'])).toEqual(PAY);
    expect(rightsFromPermissions(['finance.view'])).toEqual(FINANCE);
    expect(rightsFromPermissions([])).toEqual(NO_RIGHTS);
  });
});
