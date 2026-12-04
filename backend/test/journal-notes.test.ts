import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../src/generated/prisma/client';
import { CARD_NUMBER_IN_NOTE_MESSAGE } from '@aceva/contracts';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Journal entries have a Notes box (migration 20261214090000_journal_entry_notes): a longer free-text note, saved with the
 * entry, changed only while it is a draft, found by the search, never copied into a reversal, at most 2000 characters
 * (the API and the database both check it).
 */
const DIRECTOR = 'ACV-0003';
const FINANCE = 'ACV-0010';
const DEV = 'ACV-0006';
const API = '/api/v1';

let t: TestApp;
let prisma: PrismaClient;
const acc: Record<string, string> = {};

const pair = (amount = '100.00') => [
  { accountId: acc['5200'], debit: amount },
  { accountId: acc['1100'], credit: amount },
];
const create = (body: Record<string, unknown> = {}, who = FINANCE) =>
  t.as(who).post(`${API}/journal-entries`).send({ date: '2026-10-15', description: 'Notes test entry', lines: pair(), ...body });
const savedNotes = async (id: string) => (await prisma.journalEntry.findUniqueOrThrow({ where: { id }, select: { notes: true } })).notes;
const read = async (id: string, who = FINANCE) => (await t.as(who).get(`${API}/journal-entries/${id}`).expect(200)).body as { notes: string | null; status: string };

beforeAll(async () => {
  t = await createTestApp();
  await t.signInAll();
  prisma = createTestPrisma();
  for (const a of await prisma.ledgerAccount.findMany()) acc[a.code] = a.id;
}, 180000);
afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('a journal entry keeps the note it was written with', () => {
  it('has no note when none is given (null, never an empty string)', async () => {
    const r = (await create().expect(201)).body;
    expect(r.notes).toBeNull();
    expect(await savedNotes(r.id)).toBeNull();
  });

  it('saves the note, trims it, and shows it on the entry, the single read and the list', async () => {
    const r = (await create({ notes: '   Hosting is prepaid for 12 months.   ' }).expect(201)).body;
    expect(r.notes).toBe('Hosting is prepaid for 12 months.');
    expect(await savedNotes(r.id)).toBe('Hosting is prepaid for 12 months.');
    expect((await read(r.id)).notes).toBe('Hosting is prepaid for 12 months.');
    const list = (await t.as(FINANCE).get(`${API}/journal-entries`).query({ pageSize: 100 }).expect(200)).body.items as Array<{ id: string; notes: string | null }>;
    expect(list.find((e) => e.id === r.id)?.notes).toBe('Hosting is prepaid for 12 months.');
  });

  it('keeps line breaks, accents and symbols exactly as written', async () => {
    const text = 'Line one\nLine two: PKR 25,000 — approved by the Director.\n\nÜmlaut & "quotes" <ok>';
    const r = (await create({ notes: text }).expect(201)).body;
    expect(r.notes).toBe(text);
    expect(await savedNotes(r.id)).toBe(text);
  });

  it('treats a blank or spaces-only note as no note', async () => {
    for (const notes of ['', '   ', '\n\n']) {
      const r = (await create({ notes }).expect(201)).body;
      expect(r.notes, JSON.stringify(notes)).toBeNull();
      expect(await savedNotes(r.id)).toBeNull();
    }
  });

  it('keeps the note when the entry is created and submitted in one step', async () => {
    const r = (await create({ notes: 'Sent straight for approval', submit: true }).expect(201)).body;
    expect(r.status).toBe('pending_approval');
    expect(r.notes).toBe('Sent straight for approval');
    expect(await savedNotes(r.id)).toBe('Sent straight for approval');
  });

  it('is visible to another person who may view finance', async () => {
    const r = (await create({ notes: 'The Director can read this' }).expect(201)).body;
    expect((await read(r.id, DIRECTOR)).notes).toBe('The Director can read this');
  });
});

describe('the note has a limit of 2000 characters', () => {
  it('accepts exactly 2000 and refuses 2001 (400, nothing saved)', async () => {
    const ok = (await create({ notes: 'a'.repeat(2000) }).expect(201)).body;
    expect(ok.notes).toHaveLength(2000);
    const before = await prisma.journalEntry.count();
    const res = await create({ notes: 'a'.repeat(2001) }).expect(400);
    expect(JSON.stringify(res.body)).toMatch(/notes/i);
    expect(await prisma.journalEntry.count()).toBe(before);
  });

  it('counts the characters after trimming, so spaces around a 2000-character note do not matter', async () => {
    const r = (await create({ notes: `  ${'b'.repeat(2000)}  ` }).expect(201)).body;
    expect(r.notes).toHaveLength(2000);
  });

  it('refuses a note that is not text', async () => {
    await create({ notes: 12345 }).expect(400);
    await create({ notes: ['a'] }).expect(400);
    await create({ notes: { a: 1 } }).expect(400);
  });

  it('is checked by the database too, even when the API is bypassed', async () => {
    const r = (await create({ notes: 'short' }).expect(201)).body;
    await expect(prisma.$executeRaw`UPDATE journal_entries SET notes = repeat('x', 2001) WHERE id = ${r.id}::uuid`).rejects.toThrow(/journal_entries_notes_length|check constraint/i);
    expect(await savedNotes(r.id)).toBe('short');
    await prisma.$executeRaw`UPDATE journal_entries SET notes = repeat('x', 2000) WHERE id = ${r.id}::uuid`;
    expect(await savedNotes(r.id)).toHaveLength(2000);
  });
});

describe('the note can be changed only while the entry is a draft', () => {
  const edit = (id: string, body: Record<string, unknown>, who = FINANCE) =>
    t.as(who).patch(`${API}/journal-entries/${id}`).send({ date: '2026-10-15', description: 'Notes test entry', lines: pair(), ...body });

  it('changes the note of a draft', async () => {
    const d = (await create({ notes: 'First version' }).expect(201)).body;
    const r = (await edit(d.id, { notes: 'Second version' }).expect(200)).body;
    expect(r.notes).toBe('Second version');
    expect(await savedNotes(d.id)).toBe('Second version');
  });

  it('clears the note when the edit leaves it out (an edit replaces the whole draft)', async () => {
    const d = (await create({ notes: 'To be removed' }).expect(201)).body;
    const r = (await edit(d.id, {}).expect(200)).body;
    expect(r.notes).toBeNull();
    expect(await savedNotes(d.id)).toBeNull();
  });

  it('adds a note to a draft that had none', async () => {
    const d = (await create().expect(201)).body;
    expect((await edit(d.id, { notes: 'Added later' }).expect(200)).body.notes).toBe('Added later');
  });

  it('refuses a note over 2000 characters on an edit and keeps the old one', async () => {
    const d = (await create({ notes: 'Keep me' }).expect(201)).body;
    await edit(d.id, { notes: 'c'.repeat(2001) }).expect(400);
    expect(await savedNotes(d.id)).toBe('Keep me');
  });

  it('only the maker can change it', async () => {
    const d = (await create({ notes: 'Mine' }).expect(201)).body;
    const res = await edit(d.id, { notes: 'Not yours' }, DIRECTOR);
    expect(res.status).toBeGreaterThanOrEqual(403);
    expect(await savedNotes(d.id)).toBe('Mine');
  });

  it('a person without finance access cannot create an entry with a note', async () => {
    const res = await create({ notes: 'Sneaky' }, DEV);
    expect([403, 404]).toContain(res.status);
  });

  it('keeps the note through submit, and an entry waiting for approval can no longer be edited', async () => {
    const d = (await create({ notes: 'Stays put' }).expect(201)).body;
    await t.as(FINANCE).post(`${API}/journal-entries/${d.id}/submit`).send({}).expect(200);
    expect((await read(d.id)).notes).toBe('Stays put');
    expect((await edit(d.id, { notes: 'Too late' }).expect(409)).body.code).toBe('invalid_transition');
    expect(await savedNotes(d.id)).toBe('Stays put');
  });
});

describe('a posted entry keeps its note for good', () => {
  async function posted(notes: string) {
    const d = (await create({ notes }).expect(201)).body;
    await t.as(FINANCE).post(`${API}/journal-entries/${d.id}/submit`).send({}).expect(200);
    await t.as(DIRECTOR).post(`${API}/journal-entries/${d.id}/approve`).send({}).expect(200);
    return d.id as string;
  }

  it('shows the note after posting, and neither the API nor the database lets it change', async () => {
    const id = await posted('Booked on the Director’s word');
    const e = await read(id);
    expect(e.status).toBe('posted');
    expect(e.notes).toBe('Booked on the Director’s word');
    await t.as(FINANCE).patch(`${API}/journal-entries/${id}`).send({ date: '2026-10-15', description: 'x', notes: 'Edited', lines: pair() }).expect(409);
    await expect(prisma.journalEntry.update({ where: { id }, data: { notes: 'Edited at the database' } })).rejects.toThrow(/can never be edited|reverse it instead/i);
    expect(await savedNotes(id)).toBe('Booked on the Director’s word');
  });

  it('does not copy the note into a reversal, and the original keeps it', async () => {
    const id = await posted('Note on the original only');
    const rev = (await t.as(FINANCE).post(`${API}/journal-entries/${id}/reverse`).send({ reason: 'Booked to the wrong account' }).expect(201)).body;
    expect(rev.notes).toBeNull();
    expect((await read(id)).notes).toBe('Note on the original only');
  });
});

describe('a note that looks like a card number', () => {
  it('is refused with a message that says what to do instead (400 with the issue on "notes")', async () => {
    const res = await create({ notes: 'Customer paid with card 4111 1111 1111 1111' }).expect(400);
    expect(res.body.issues).toEqual([{ path: 'notes', message: CARD_NUMBER_IN_NOTE_MESSAGE }]);
    expect(res.body.issues[0].message).toMatch(/last 4 digits/);
  });

  it('a long reference number that does not pass the card check is accepted as it is', async () => {
    const r = (await create({ notes: 'Bank reference 4111111111111112' }).expect(201)).body;
    expect(r.notes).toBe('Bank reference 4111111111111112');
  });
});

describe('the search finds a note', () => {
  it('matches words in the note, in any letter case, as well as the number and description', async () => {
    // Letters only: a long run of digits (such as a timestamp) can look like a card number to the note check and be refused.
    const word = 'zebracrossingquartz';
    const withNote = (await create({ notes: `Paid through the ${word} account`, description: 'Plain description' }).expect(201)).body;
    const without = (await create({ description: 'Another plain description' }).expect(201)).body;
    const search = async (q: string) => ((await t.as(FINANCE).get(`${API}/journal-entries`).query({ q }).expect(200)).body.items as Array<{ id: string }>).map((e) => e.id);
    expect(await search(word)).toEqual([withNote.id]);
    expect(await search(word.toUpperCase())).toEqual([withNote.id]);
    expect(await search(withNote.number)).toContain(withNote.id);
    expect(await search('Another plain')).toContain(without.id);
    expect(await search('Another plain')).not.toContain(withNote.id);
  });
});

describe('entries the system creates have no note', () => {
  it('every entry that is not manual has a null note', async () => {
    const n = await prisma.journalEntry.count({ where: { source: { not: 'manual' }, notes: { not: null } } });
    expect(n).toBe(0);
  });
});
