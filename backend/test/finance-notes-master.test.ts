import type request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Notes on the finance master records (migration 20261215090000_finance_notes): ledger accounts, bank accounts (a bank
 * account is a ledger account, so it has the account's note), clients and vendors, projects, and months of the close.
 * A note is free text of at most 2000 characters, blank means none, a payment card number is refused, the database checks
 * the length too, and saving a note never changes anything else (balances, status, history).
 *
 * The five kinds go through the same checks (describe.each); what is special about one of them has its own block below.
 */
const DIRECTOR = 'ACV-0003'; // may view finance, may not change it
const FINANCE = 'ACV-0010'; // creates and changes finance records, runs the month close
const DEV = 'ACV-0006'; // no finance access at all
const API = '/api/v1';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Notes = string | null;

let t: TestApp;
let prisma: PrismaClient;
let seq = 0;
let monthsUsed = 0;

const next = () => ++seq;
/**
 * A month that has no row yet: 2040-01, 2040-02, 2040-03 ... The periods list shows the latest 24 months, so each new month
 * is higher than the one before: the month a test has just made is always inside the list, however many months are used.
 */
function freshMonth(): string {
  const d = new Date(Date.UTC(2040, monthsUsed, 1));
  monthsUsed += 1;
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
const withoutNotes = (item: Json): Json => Object.fromEntries(Object.entries(item).filter(([name]) => name !== 'notes'));
const idOf = (item: Json) => (item.id ?? item.month) as string;
/** The record out of a single read, a list or a page of a list. */
function pick(body: Json, key: string): Json {
  const items = Array.isArray(body) ? body : body.items;
  return items ? (items.find((x: Json) => idOf(x) === key) as Json) : body;
}

interface Kind {
  label: string;
  table: string;
  /** Creates the record. A month has no create step: with notes it saves the note, without it only reads the month. */
  create: (extra: Json, who?: string) => request.Test;
  keyOf: (body: Json) => string;
  /** Changes the note afterwards (PATCH for a client or vendor and a project, PUT for an account, a bank account and a month). */
  change: (key: string, notes: unknown, who?: string) => request.Test;
  /** A route that shows the note as a single read, then every list that shows it too. */
  readUrl: (key: string) => string;
  listUrls: (key: string) => string[];
  saved: (key: string) => Promise<Notes>;
  count: () => Promise<number>;
  setRaw: (key: string, length: number) => Promise<unknown>;
  audit: (key: string) => Promise<Json[]>;
  /** The action the note route writes to the log (accounts, bank accounts and months). */
  noteAction?: string;
  /** A month with no row and no note is not in the periods list (the list shows months that have a row or an entry). */
  unlistedWhenEmpty?: boolean;
}

const accountCode = () => `5${400 + next()}`;
const bankCode = () => `1${400 + next()}`;

const kinds: Kind[] = [
  {
    label: 'account',
    table: 'ledger_accounts',
    create: (extra, who = FINANCE) => t.as(who).post(`${API}/accounts`).send({ code: accountCode(), name: `Notes account ${seq}`, group: 'expense', ...extra }),
    keyOf: (b) => b.id,
    change: (key, notes, who = FINANCE) => t.as(who).put(`${API}/accounts/${key}/notes`).send({ notes }),
    readUrl: () => `${API}/accounts`,
    listUrls: () => [],
    saved: async (key) => (await prisma.ledgerAccount.findUniqueOrThrow({ where: { id: key }, select: { notes: true } })).notes,
    count: () => prisma.ledgerAccount.count(),
    setRaw: (key, n) => prisma.$executeRaw`UPDATE ledger_accounts SET notes = repeat('x', ${n}::int) WHERE id = ${key}::uuid`,
    audit: async (key) => {
      const a = await prisma.ledgerAccount.findUniqueOrThrow({ where: { id: key } });
      return prisma.auditLog.findMany({ where: { targetType: 'ledger_account', targetId: a.code }, orderBy: { occurredAt: 'asc' } });
    },
    noteAction: 'finance.account.notes_updated',
  },
  {
    label: 'bank account',
    table: 'ledger_accounts',
    create: (extra, who = FINANCE) => t.as(who).post(`${API}/bank-accounts`).send({ code: bankCode(), name: `Notes bank ${seq}`, currency: 'PKR', bankName: 'Notes Bank', accountNumber: '1234-5678-9012', ...extra }),
    keyOf: (b) => b.id,
    // the note of a bank account is its ledger account's note, so it is saved through the account route
    change: (key, notes, who = FINANCE) => t.as(who).put(`${API}/accounts/${key}/notes`).send({ notes }),
    readUrl: () => `${API}/bank-accounts`,
    listUrls: () => [`${API}/accounts`],
    saved: async (key) => (await prisma.ledgerAccount.findUniqueOrThrow({ where: { id: key }, select: { notes: true } })).notes,
    count: () => prisma.ledgerAccount.count({ where: { isBank: true } }),
    setRaw: (key, n) => prisma.$executeRaw`UPDATE ledger_accounts SET notes = repeat('x', ${n}::int) WHERE id = ${key}::uuid`,
    audit: async (key) => {
      const a = await prisma.ledgerAccount.findUniqueOrThrow({ where: { id: key } });
      return prisma.auditLog.findMany({ where: { targetType: 'ledger_account', targetId: a.code }, orderBy: { occurredAt: 'asc' } });
    },
    noteAction: 'finance.account.notes_updated',
  },
  {
    label: 'client or vendor',
    table: 'parties',
    create: (extra, who = FINANCE) => t.as(who).post(`${API}/parties`).send({ kind: next() % 2 ? 'client' : 'vendor', name: `Notes party ${seq}`, ...extra }),
    keyOf: (b) => b.id,
    change: (key, notes, who = FINANCE) => t.as(who).patch(`${API}/parties/${key}`).send({ notes }),
    readUrl: (key) => `${API}/parties/${key}`,
    listUrls: () => [`${API}/parties?pageSize=200&includeArchived=true`],
    saved: async (key) => (await prisma.party.findUniqueOrThrow({ where: { id: key }, select: { notes: true } })).notes,
    count: () => prisma.party.count(),
    setRaw: (key, n) => prisma.$executeRaw`UPDATE parties SET notes = repeat('x', ${n}::int) WHERE id = ${key}::uuid`,
    audit: (key) => prisma.auditLog.findMany({ where: { targetType: 'party', targetId: key }, orderBy: { occurredAt: 'asc' } }),
  },
  {
    label: 'project',
    table: 'finance_projects',
    create: (extra, who = FINANCE) => t.as(who).post(`${API}/finance-projects`).send({ code: `NT-${next()}`, name: `Notes project ${seq}`, ...extra }),
    keyOf: (b) => b.id,
    change: (key, notes, who = FINANCE) => t.as(who).patch(`${API}/finance-projects/${key}`).send({ notes }),
    readUrl: () => `${API}/finance-projects?includeArchived=true`,
    listUrls: () => [],
    saved: async (key) => (await prisma.financeProject.findUniqueOrThrow({ where: { id: key }, select: { notes: true } })).notes,
    count: () => prisma.financeProject.count(),
    setRaw: (key, n) => prisma.$executeRaw`UPDATE finance_projects SET notes = repeat('x', ${n}::int) WHERE id = ${key}::uuid`,
    audit: async (key) => {
      const p = await prisma.financeProject.findUniqueOrThrow({ where: { id: key } });
      return prisma.auditLog.findMany({ where: { targetType: 'finance_project', targetId: p.code }, orderBy: { occurredAt: 'asc' } });
    },
  },
  {
    label: 'month',
    table: 'finance_periods',
    // A month is never "created": its row appears when the first note is saved. Without notes: only look at a month with no row.
    create: (extra, who = FINANCE) => {
      const month = freshMonth();
      return 'notes' in extra ? t.as(who).put(`${API}/periods/${month}/notes`).send(extra) : t.as(who).get(`${API}/periods/${month}`);
    },
    keyOf: (b) => b.month,
    change: (key, notes, who = FINANCE) => t.as(who).put(`${API}/periods/${key}/notes`).send({ notes }),
    readUrl: (key) => `${API}/periods/${key}`,
    listUrls: () => [`${API}/periods`],
    saved: async (key) => (await prisma.financePeriod.findUnique({ where: { month: key }, select: { notes: true } }))?.notes ?? null,
    count: () => prisma.financePeriod.count(),
    setRaw: (key, n) => prisma.$executeRaw`UPDATE finance_periods SET notes = repeat('x', ${n}::int) WHERE month = ${key}`,
    audit: (key) => prisma.auditLog.findMany({ where: { targetType: 'finance_period', targetId: key }, orderBy: { occurredAt: 'asc' } }),
    noteAction: 'finance.period.notes_updated',
    unlistedWhenEmpty: true,
  },
];

const view = async (k: Kind, key: string, who = FINANCE): Promise<Json> => pick((await t.as(who).get(k.readUrl(key)).expect(200)).body, key);
/** The note in every place it is shown: the single read first, then each list. */
const shown = async (k: Kind, key: string, who = FINANCE): Promise<Notes[]> =>
  Promise.all([k.readUrl(key), ...k.listUrls(key)].map(async (url) => pick((await t.as(who).get(url).expect(200)).body, key)?.notes as Notes));
const expectShown = async (k: Kind, key: string, expected: Notes, who = FINANCE) => {
  const all = await shown(k, key, who);
  expect(all.length).toBeGreaterThan(0);
  for (const n of all) {
    if (n === undefined && k.unlistedWhenEmpty && expected === null) continue;
    expect(n).toBe(expected);
  }
};
/** Creates a record and checks it was made (200 for a month, 201 for the others). */
const made = async (k: Kind, extra: Json = {}): Promise<{ key: string; body: Json }> => {
  const r = await k.create(extra);
  expect([200, 201], JSON.stringify(r.body)).toContain(r.status);
  return { key: k.keyOf(r.body), body: r.body };
};
const noText = (rows: Json[], text: string) => {
  expect(rows.length).toBeGreaterThan(0);
  expect(JSON.stringify(rows)).not.toContain(text);
};

beforeAll(async () => {
  t = await createTestApp();
  await t.signInAll();
  prisma = createTestPrisma();
}, 180000);
afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe.each(kinds)('the note of a $label', (k) => {
  describe('is saved with the record', () => {
    it('is empty when none is given (null, never an empty string)', async () => {
      const { key, body } = await made(k);
      expect(body.notes).toBeNull();
      expect(await k.saved(key)).toBeNull();
      await expectShown(k, key, null);
    });

    it('saves the note trimmed and shows it on create, on the read and in the list', async () => {
      const { key, body } = await made(k, { notes: '   Pays on the 5th, ask for Sana.   ' });
      expect(body.notes).toBe('Pays on the 5th, ask for Sana.');
      expect(await k.saved(key)).toBe('Pays on the 5th, ask for Sana.');
      await expectShown(k, key, 'Pays on the 5th, ask for Sana.');
    });

    it('keeps line breaks, accents and symbols exactly as written', async () => {
      const text = 'Line one\nLine two: PKR 25,000 — approved.\n\nÜmlaut & "quotes" <ok>';
      const { key, body } = await made(k, { notes: text });
      expect(body.notes).toBe(text);
      expect(await k.saved(key)).toBe(text);
    });

    it('accepts ordinary numbers that are not card numbers (a phone number, a reference)', async () => {
      const text = 'Call 0300 1234567, reference 2026-11-0042';
      const { key } = await made(k, { notes: text });
      expect(await k.saved(key)).toBe(text);
    });

    it('treats a blank or spaces-only note as no note', async () => {
      for (const notes of ['', '   ']) {
        const { key, body } = await made(k, { notes });
        expect(body.notes, JSON.stringify(notes)).toBeNull();
        expect(await k.saved(key)).toBeNull();
        await expectShown(k, key, null);
      }
    });

    it('is visible to another person who may view finance', async () => {
      const { key } = await made(k, { notes: 'The Director can read this' });
      await expectShown(k, key, 'The Director can read this', DIRECTOR);
    });
  });

  describe('has a limit of 2000 characters', () => {
    it('accepts exactly 2000 and refuses 2001 (400, nothing saved)', async () => {
      const ok = await made(k, { notes: 'a'.repeat(2000) });
      expect(ok.body.notes).toHaveLength(2000);
      const before = await k.count();
      const res = await k.create({ notes: 'a'.repeat(2001) });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toMatch(/notes/i);
      expect(await k.count()).toBe(before);
    });

    it('counts the characters after trimming, so spaces around a 2000-character note do not matter', async () => {
      const { body } = await made(k, { notes: `  ${'b'.repeat(2000)}  ` });
      expect(body.notes).toHaveLength(2000);
    });

    it('refuses a note that is not text', async () => {
      for (const notes of [12345, ['a'], { a: 1 }]) expect((await k.create({ notes })).status, JSON.stringify(notes)).toBe(400);
    });

    it('is checked by the database too, even when the API is bypassed', async () => {
      const { key } = await made(k, { notes: 'short' });
      await expect(k.setRaw(key, 2001)).rejects.toThrow(new RegExp(`${k.table}_notes_length|check constraint`, 'i'));
      expect(await k.saved(key)).toBe('short');
      await k.setRaw(key, 2000);
      expect(await k.saved(key)).toHaveLength(2000);
    });
  });

  describe('never holds a payment card number', () => {
    it('refuses a card number when the record is created (400, nothing saved)', async () => {
      const before = await k.count();
      const res = await k.create({ notes: 'Pay with card 4111 1111 1111 1111 please' });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toMatch(/card/i);
      expect(await k.count()).toBe(before);
    });

    it('refuses a card number when the note is changed, and keeps the old note', async () => {
      const { key } = await made(k, { notes: 'Old note' });
      for (const notes of ['4111 1111 1111 1111', 'card: 4111-1111-1111-1111.']) {
        expect((await k.change(key, notes)).status, notes).toBe(400);
      }
      expect(await k.saved(key)).toBe('Old note');
    });
  });

  describe('can be changed and cleared', () => {
    it('replaces the note, trims it, and shows the new text everywhere', async () => {
      const { key } = await made(k, { notes: 'First version' });
      const res = await k.change(key, '  Second version  ');
      expect(res.status).toBe(200);
      expect(res.body.notes).toBe('Second version');
      expect(await k.saved(key)).toBe('Second version');
      await expectShown(k, key, 'Second version');
    });

    it('clears the note when it is saved blank (spaces too)', async () => {
      for (const blank of ['', '   ', '\n']) {
        const { key } = await made(k, { notes: 'To be removed' });
        const res = await k.change(key, blank);
        expect(res.status, JSON.stringify(blank)).toBe(200);
        expect(res.body.notes).toBeNull();
        expect(await k.saved(key)).toBeNull();
        await expectShown(k, key, null);
      }
    });

    it('adds a note to a record that had none', async () => {
      const { key } = await made(k);
      expect((await k.change(key, 'Added later')).body.notes).toBe('Added later');
      expect(await k.saved(key)).toBe('Added later');
    });

    it('refuses 2001 characters and keeps the old note; accepts 2000', async () => {
      const { key } = await made(k, { notes: 'Keep me' });
      const res = await k.change(key, 'c'.repeat(2001));
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toMatch(/notes/i);
      expect(await k.saved(key)).toBe('Keep me');
      expect((await k.change(key, 'd'.repeat(2000))).status).toBe(200);
      expect(await k.saved(key)).toHaveLength(2000);
    });

    it('refuses a note that is not text and keeps the old note', async () => {
      const { key } = await made(k, { notes: 'Keep me too' });
      for (const notes of [12345, ['a'], { a: 1 }, null]) expect((await k.change(key, notes)).status, JSON.stringify(notes)).toBe(400);
      expect(await k.saved(key)).toBe('Keep me too');
    });

    it('changes nothing but the note (name, balance, status, history stay as they were)', async () => {
      const { key } = await made(k, { notes: 'Before' });
      const before = await view(k, key);
      expect((await k.change(key, 'After')).status).toBe(200);
      const after = await view(k, key);
      expect(after.notes).toBe('After');
      expect(withoutNotes(after)).toEqual(withoutNotes(before));
    });
  });

  describe('is protected like the rest of finance', () => {
    it('a person who may view finance but not change it can read the note and cannot change it (404, nothing saved)', async () => {
      const { key } = await made(k, { notes: 'Original' });
      const res = await k.change(key, 'Director edit', DIRECTOR);
      expect(res.status).toBe(404);
      expect(await k.saved(key)).toBe('Original');
      await t.as(DIRECTOR).get(k.readUrl(key)).expect(200);
    });

    it('a person without finance access cannot read, create or change a note (404, nothing saved)', async () => {
      const { key } = await made(k, { notes: 'Original' });
      expect((await k.change(key, 'Dev edit', DEV)).status).toBe(404);
      await t.as(DEV).get(k.readUrl(key)).expect(404);
      const before = await k.count();
      expect((await k.create({ notes: 'Sneaky' }, DEV)).status).toBe(404);
      expect((await k.create({ notes: 'Sneaky' }, DIRECTOR)).status).toBe(404);
      expect(await k.count()).toBe(before);
      expect(await k.saved(key)).toBe('Original');
    });
  });

  describe('is logged without its text', () => {
    it('writes audit rows that never contain the note', async () => {
      const text = `Secret terms ${next()}-zebra`;
      const { key } = await made(k, { notes: text });
      await k.change(key, `${text} changed`).expect(200);
      await k.change(key, '').expect(200);
      noText(await k.audit(key), text);
      if (k.noteAction) {
        // a month has no create step, so its first save counts too: the last two are always "text changed" and "cleared"
        const rows = (await k.audit(key)).filter((r) => r.action === k.noteAction);
        expect(rows.map((r) => r.details).slice(-2)).toEqual([{ cleared: false }, { cleared: true }]);
        expect(rows.every((r) => r.outcome === 'success' && r.reason === null)).toBe(true);
      }
    });
  });
});

describe('the note of an account and of a bank account', () => {
  const account = kinds[0];
  const bank = kinds[1];

  it('a bank account note is the ledger account note: shown in both lists, saved through the account route', async () => {
    const { key } = await made(bank, { notes: 'Salary account, Meezan branch Gulberg' });
    const inAccounts = pick((await t.as(FINANCE).get(`${API}/accounts`).expect(200)).body, key);
    expect(inAccounts).toMatchObject({ isBank: true, notes: 'Salary account, Meezan branch Gulberg' });
    expect((await bank.change(key, 'Moved to the Johar Town branch')).body).toMatchObject({ isBank: true, notes: 'Moved to the Johar Town branch' });
    expect(pick((await t.as(FINANCE).get(`${API}/bank-accounts`).expect(200)).body, key).notes).toBe('Moved to the Johar Town branch');
  });

  it('saving a note leaves the bank details alone (name, masked number) and needs no reason or "confirm again"', async () => {
    const { key } = await made(bank);
    const before = await prisma.bankAccountDetail.findUniqueOrThrow({ where: { accountId: key } });
    const res = await bank.change(key, 'No reason needed');
    expect(res.status).toBe(200);
    const after = await prisma.bankAccountDetail.findUniqueOrThrow({ where: { accountId: key } });
    expect(after).toEqual(before);
    expect(pick((await t.as(FINANCE).get(`${API}/bank-accounts`).expect(200)).body, key)).toMatchObject({ bankName: 'Notes Bank', accountNumberMasked: '•••• 9012' });
    expect((await prisma.auditLog.count({ where: { action: 'finance.bank_number.revealed' } }))).toBe(0);
  });

  it('a note on an account with a balance does not change the balance, and the entries are untouched', async () => {
    const accounts = (await t.as(FINANCE).get(`${API}/accounts`).expect(200)).body as Json[];
    const bankAccount = accounts.find((a) => a.code === '1100')!;
    const expense = accounts.find((a) => a.code === '5200')!;
    const entry = (await t.as(FINANCE).post(`${API}/journal-entries`).send({ date: '2026-10-15', description: 'Note test entry', lines: [{ accountId: expense.id, debit: '100.00' }, { accountId: bankAccount.id, credit: '100.00' }], submit: true }).expect(201)).body;
    await t.as(DIRECTOR).post(`${API}/journal-entries/${entry.id}/approve`).send({}).expect(200);
    const before = pick((await t.as(FINANCE).get(`${API}/accounts`).expect(200)).body, expense.id);
    expect(before.balance).not.toBe('0.00');
    const lines = await prisma.journalLine.count({ where: { accountId: expense.id } });
    const res = await account.change(expense.id, 'Office running costs');
    expect(res.body).toMatchObject({ id: expense.id, code: '5200', balance: before.balance, active: true, notes: 'Office running costs' });
    expect(await prisma.journalLine.count({ where: { accountId: expense.id } })).toBe(lines);
    expect(pick((await t.as(FINANCE).get(`${API}/accounts`).expect(200)).body, expense.id).balance).toBe(before.balance);
  });

  it('the account route refuses a body that is not exactly { notes } and an id that does not exist', async () => {
    const { key } = await made(account, { notes: 'Keep' });
    await t.as(FINANCE).put(`${API}/accounts/${key}/notes`).send({}).expect(400);
    await t.as(FINANCE).put(`${API}/accounts/${key}/notes`).send({ notes: 'x', reason: 'y' }).expect(400);
    await t.as(FINANCE).put(`${API}/accounts/${key}/notes`).send({ notes: 'x', name: 'Renamed' }).expect(400);
    await t.as(FINANCE).put(`${API}/accounts/not-a-uuid/notes`).send({ notes: 'x' }).expect(400);
    await t.as(FINANCE).put(`${API}/accounts/00000000-0000-4000-8000-000000000000/notes`).send({ notes: 'x' }).expect(404);
    expect(await account.saved(key)).toBe('Keep');
    expect(pick((await t.as(FINANCE).get(`${API}/accounts`).expect(200)).body, key).name).toMatch(/^Notes account/);
  });

  it('an archived account keeps its note, and the note can still be changed', async () => {
    const { key } = await made(account, { notes: 'Kept after archiving' });
    await t.as(FINANCE).patch(`${API}/accounts/${key}`).send({ archived: true, reason: 'Not needed any more' }).expect(200);
    expect(pick((await t.as(FINANCE).get(`${API}/accounts`).expect(200)).body, key)).toMatchObject({ active: false, notes: 'Kept after archiving' });
    expect((await account.change(key, 'Still editable')).body).toMatchObject({ active: false, notes: 'Still editable' });
  });

  it('a normal edit of the account (rename) keeps the note', async () => {
    const { key } = await made(account, { notes: 'Survives a rename' });
    const res = await t.as(FINANCE).patch(`${API}/accounts/${key}`).send({ name: 'Renamed account', reason: 'Clearer name' }).expect(200);
    expect(res.body).toMatchObject({ name: 'Renamed account', notes: 'Survives a rename' });
  });
});

describe.each([kinds[2], kinds[3]])('the note of a $label when the record is edited with PATCH', (k) => {
  const fieldChange = (key: string, body: Json, who = FINANCE) => (k.label === 'project' ? t.as(who).patch(`${API}/finance-projects/${key}`) : t.as(who).patch(`${API}/parties/${key}`)).send(body);

  it('stays as it was when the edit does not mention it', async () => {
    const { key } = await made(k, { notes: 'Stays put' });
    const res = await fieldChange(key, { name: 'Renamed' }).expect(200);
    expect(res.body).toMatchObject({ name: 'Renamed', notes: 'Stays put' });
    expect(await k.saved(key)).toBe('Stays put');
  });

  it('is replaced when the edit has text, cleared when it is blank, and the other fields change together with it', async () => {
    const { key } = await made(k, { notes: 'Old' });
    const replaced = await fieldChange(key, { name: 'Renamed again', notes: '  New text  ' }).expect(200);
    expect(replaced.body).toMatchObject({ name: 'Renamed again', notes: 'New text' });
    const cleared = await fieldChange(key, { notes: '   ' }).expect(200);
    expect(cleared.body).toMatchObject({ name: 'Renamed again', notes: null });
    expect(await k.saved(key)).toBeNull();
  });

  it('a refused note leaves the whole edit undone (name and note both as before)', async () => {
    const { key, body } = await made(k, { notes: 'Original note' });
    await fieldChange(key, { name: 'Should not apply', notes: 'e'.repeat(2001) }).expect(400);
    await fieldChange(key, { name: 'Should not apply', notes: 'card 4111 1111 1111 1111' }).expect(400);
    expect(await view(k, key)).toMatchObject({ name: body.name, notes: 'Original note' });
  });

  it('an archived record keeps its note, still shows it, and the note can be changed and survives bringing it back', async () => {
    const { key } = await made(k, { notes: 'Kept after archiving' });
    const archived = await fieldChange(key, { archived: true }).expect(200);
    expect(archived.body).toMatchObject({ active: false, notes: 'Kept after archiving' });
    expect(await k.saved(key)).toBe('Kept after archiving');
    await expectShown(k, key, 'Kept after archiving');
    expect((await k.change(key, 'Changed while archived')).body).toMatchObject({ active: false, notes: 'Changed while archived' });
    const back = await fieldChange(key, { archived: false }).expect(200);
    expect(back.body).toMatchObject({ active: true, notes: 'Changed while archived' });
  });

  it('is not in the log text of the edit (the log lists only the field names)', async () => {
    const text = `Private remark ${next()}-giraffe`;
    const { key } = await made(k, { notes: text });
    await fieldChange(key, { notes: `${text} v2` }).expect(200);
    const rows = await k.audit(key);
    noText(rows, text);
    expect(rows.some((r) => JSON.stringify(r.details).includes('notes'))).toBe(true); // "notes" as a field name is fine
  });
});

describe('the note of a month', () => {
  const month = kinds[4];
  const other = async (m: string) => (await t.as(FINANCE).get(`${API}/periods/${m}`).expect(200)).body as Json;
  const events = (m: string) => prisma.financePeriodEvent.count({ where: { month: m } });

  /** A closed month, set up directly (the database wants the "close_approved" event in the same transaction). */
  async function closedMonth(): Promise<string> {
    const m = freshMonth();
    const director = await prisma.employee.findUniqueOrThrow({ where: { empId: DIRECTOR } });
    const finance = await prisma.employee.findUniqueOrThrow({ where: { empId: FINANCE } });
    await prisma.$transaction([
      prisma.financePeriod.create({ data: { month: m, status: 'closed', closeRequestedBy: finance.id, closeRequestedAt: new Date('2026-01-05T09:00:00Z'), closedBy: director.id, closedAt: new Date('2026-01-06T09:00:00Z') } }),
      prisma.financePeriodEvent.create({ data: { month: m, action: 'close_approved', actorId: director.id } }),
    ]);
    return m;
  }

  it('a month without a row shows no note and stays without a row when the note is blank', async () => {
    const m = freshMonth();
    expect((await other(m)).notes).toBeNull();
    expect(await prisma.financePeriod.count({ where: { month: m } })).toBe(0);
    const res = await month.change(m, '   ').expect(200);
    expect(res.body).toMatchObject({ month: m, status: 'open', notes: null });
    expect(await prisma.financePeriod.count({ where: { month: m } })).toBe(0);
  });

  it('saving a note on a month with no row creates the row (open), writes no history event and does not change the status', async () => {
    const m = freshMonth();
    const res = await month.change(m, 'Audit visit planned for the 20th').expect(200);
    expect(res.body).toMatchObject({ month: m, status: 'open', notes: 'Audit visit planned for the 20th', events: [], closedAt: null, closedByEmpId: null, closeRequestedAt: null });
    const row = await prisma.financePeriod.findUniqueOrThrow({ where: { month: m } });
    expect(row).toMatchObject({ status: 'open', notes: 'Audit visit planned for the 20th', closeRequestedBy: null, closedBy: null });
    expect(await events(m)).toBe(0);
  });

  it('a month that only holds a note still goes through the normal close rules (the checklist is checked)', async () => {
    const m = freshMonth();
    await month.change(m, 'Only a note so far').expect(200);
    const res = await t.as(FINANCE).post(`${API}/periods/${m}/close`).expect(409);
    expect(res.body.code).toBe('checklist_incomplete');
    expect(await prisma.financePeriod.findUniqueOrThrow({ where: { month: m } })).toMatchObject({ status: 'open', notes: 'Only a note so far' });
  });

  it('refuses a month that is not a real month', async () => {
    for (const bad of ['2026-13', '2026-00', '26-10', 'abcd-ef']) {
      expect((await t.as(FINANCE).put(`${API}/periods/${bad}/notes`).send({ notes: 'x' })).status, bad).toBe(400);
    }
    expect(await prisma.financePeriod.count({ where: { month: { in: ['2026-13', '2026-00', '26-10', 'abcd-ef'] } } })).toBe(0);
  });

  it('a closed month: the note can be changed and cleared, and the status, people, times and history stay exactly as they were', async () => {
    const m = await closedMonth();
    const before = await other(m);
    expect(before).toMatchObject({ status: 'closed', closedByEmpId: DIRECTOR, notes: null });
    expect(before.events).toHaveLength(1);

    const set = (await month.change(m, 'Closed with a PKR 5,000 difference, see the file').expect(200)).body;
    expect(set).toMatchObject({ status: 'closed', closedByEmpId: DIRECTOR, notes: 'Closed with a PKR 5,000 difference, see the file' });
    expect(set.events).toEqual(before.events);
    expect(set.closedAt).toBe(before.closedAt);
    expect(set.closeRequestedAt).toBe(before.closeRequestedAt);

    const changed = (await month.change(m, 'Difference explained by the accountant').expect(200)).body;
    expect(changed.notes).toBe('Difference explained by the accountant');
    const cleared = (await month.change(m, '').expect(200)).body;
    expect(cleared).toMatchObject({ status: 'closed', notes: null });

    expect(withoutNotes(cleared)).toEqual(withoutNotes(before));
    expect(await events(m)).toBe(1);
    expect(await prisma.financePeriod.findUniqueOrThrow({ where: { month: m } })).toMatchObject({ status: 'closed' });
  });

  it('a month waiting for the close approval keeps its status and its request when a note is saved', async () => {
    const m = freshMonth();
    const finance = await prisma.employee.findUniqueOrThrow({ where: { empId: FINANCE } });
    await prisma.$transaction([
      prisma.financePeriod.create({ data: { month: m, status: 'closing', closeRequestedBy: finance.id, closeRequestedAt: new Date('2026-01-05T09:00:00Z') } }),
      prisma.financePeriodEvent.create({ data: { month: m, action: 'close_requested', actorId: finance.id } }),
    ]);
    const res = (await month.change(m, 'Waiting for the Director').expect(200)).body;
    expect(res).toMatchObject({ status: 'closing', closeRequestedByEmpId: FINANCE, notes: 'Waiting for the Director' });
    expect(res.events).toHaveLength(1);
    expect(await events(m)).toBe(1);
  });

  it('the Director can read the note of a closed month but cannot change it (they close it, they do not run the close)', async () => {
    const m = await closedMonth();
    await month.change(m, 'Finance wrote this').expect(200);
    expect((await t.as(DIRECTOR).get(`${API}/periods/${m}`).expect(200)).body.notes).toBe('Finance wrote this');
    expect((await month.change(m, 'Director edit', DIRECTOR)).status).toBe(404);
    expect(await month.saved(m)).toBe('Finance wrote this');
  });

  it('the note stays with the month after it is closed and reopened by the approval workflow (history grows only by the real steps)', async () => {
    const m = await closedMonth();
    await month.change(m, 'Remember the audit').expect(200);
    const director = await prisma.employee.findUniqueOrThrow({ where: { empId: DIRECTOR } });
    await prisma.$transaction([
      prisma.financePeriod.update({ where: { month: m }, data: { status: 'open', closedBy: null, closedAt: null } }),
      prisma.financePeriodEvent.create({ data: { month: m, action: 'reopened', actorId: director.id, reason: 'Missing supplier invoice' } }),
    ]);
    const res = (await other(m));
    expect(res).toMatchObject({ status: 'reopened', notes: 'Remember the audit' });
    expect(res.events.map((e: Json) => e.action)).toEqual(['close_approved', 'reopened']);
  });
});

describe('editing a client or vendor never changes its currency by accident', () => {
  it('a USD vendor stays USD when only the note, the name or the note is cleared, and changes only when asked', async () => {
    const vendor = (await t.as(FINANCE).post(`${API}/parties`).send({ kind: 'vendor', name: 'Currency keeper USD', currency: 'USD' }).expect(201)).body;
    expect(vendor.currency).toBe('USD');
    const edit = (body: Json) => t.as(FINANCE).patch(`${API}/parties/${vendor.id}`).send(body).expect(200);

    expect((await edit({ notes: 'Pays in dollars' })).body).toMatchObject({ currency: 'USD', notes: 'Pays in dollars', name: 'Currency keeper USD' });
    expect((await edit({ name: 'Currency keeper USD Ltd' })).body).toMatchObject({ currency: 'USD', notes: 'Pays in dollars', name: 'Currency keeper USD Ltd' });
    expect((await edit({ notes: '' })).body).toMatchObject({ currency: 'USD', notes: null });
    expect((await edit({ currency: 'PKR' })).body.currency).toBe('PKR');
    expect((await prisma.party.findUniqueOrThrow({ where: { id: vendor.id } })).currency).toBe('PKR');
  });
});
