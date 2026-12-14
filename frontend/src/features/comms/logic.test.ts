import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Module 14 rules the screens apply before asking the server: the retention notice and the file limits. The live limits
 * must be exactly the server's (PDF, PNG, JPEG, Word; 10 MB); the demo keeps its wider list.
 */
async function loadLogic(liveModules: string) {
  vi.resetModules();
  vi.stubEnv('NEXT_PUBLIC_LIVE_MODULES', liveModules);
  vi.stubEnv('NEXT_PUBLIC_API_MODE', 'mock');
  return import('./logic');
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('retentionNotice', () => {
  it('says plainly that nothing is set and everything is kept', async () => {
    const { retentionNotice } = await loadLogic('m14');
    expect(retentionNotice({ messageRetentionDays: null, fileRetentionDays: null })).toBe('Retention: management has not set the periods yet, so messages and files are kept.');
  });

  it('names the periods in years or days, says which is not set, and that nothing is removed automatically yet', async () => {
    const { retentionNotice } = await loadLogic('m14');
    expect(retentionNotice({ messageRetentionDays: 730, fileRetentionDays: 365 })).toBe(
      'Retention set by management: messages 2 years, files 1 year. Automatic removal is not switched on yet.',
    );
    expect(retentionNotice({ messageRetentionDays: 90, fileRetentionDays: null })).toBe(
      'Retention set by management: messages 90 days, files not set yet. Automatic removal is not switched on yet.',
    );
  });
});

describe('checkFile (live: the server rules)', () => {
  it('accepts PDF, PNG, JPEG, Word and ZIP files up to 10 MB', async () => {
    const { checkFile, FILE_LIMIT_BYTES, ALLOWED_EXTENSIONS } = await loadLogic('m1,m14');
    expect(FILE_LIMIT_BYTES).toBe(10 * 1024 * 1024);
    expect(ALLOWED_EXTENSIONS).toEqual(['pdf', 'png', 'jpg', 'jpeg', 'docx', 'zip']);
    for (const name of ['plan.pdf', 'screen.PNG', 'photo.jpg', 'photo.jpeg', 'notes.docx', 'designs.zip', 'BACKUP.ZIP']) expect(checkFile(name, 1000)).toBeNull();
    expect(checkFile('big.pdf', 10 * 1024 * 1024)).toBeNull();
  });

  it('refuses other types and anything over 10 MB, saying why', async () => {
    const { checkFile } = await loadLogic('m14');
    expect(checkFile('tool.exe', 10)).toMatch(/can't be shared/);
    expect(checkFile('sheet.xlsx', 10)).toMatch(/can't be shared/);
    expect(checkFile('noextension', 10)).toMatch(/can't be shared/);
    expect(checkFile('big.pdf', 10 * 1024 * 1024 + 1)).toBe('Files must be 10 MB or smaller.');
  });
});

describe('checkFile (demo)', () => {
  it('keeps the demo limits when Module 14 is not live', async () => {
    const { checkFile, FILE_LIMIT_BYTES } = await loadLogic('m1');
    expect(FILE_LIMIT_BYTES).toBe(25 * 1024 * 1024);
    expect(checkFile('sheet.xlsx', 10)).toBeNull();
    expect(checkFile('big.pdf', 25 * 1024 * 1024 + 1)).toBe('Files must be 25 MB or smaller.');
  });
});

/** A Pakistan wall-clock time (UTC+5) as an ISO instant, whatever the time zone of the computer running the tests. */
const pk = (day: string, time: string) => new Date(`${day}T${time}:00.000+05:00`).toISOString();

describe('conversationListTime', () => {
  const NOW = new Date(pk('2026-12-10', '19:30'));

  it('shows no time for a conversation with no messages yet, never "57 years"', async () => {
    const { conversationListTime } = await loadLogic('m14');
    expect(conversationListTime('1970-01-01T00:00:00.000Z', NOW)).toBe('');
    expect(conversationListTime('not a date', NOW)).toBe('');
  });

  it('shows the time for today and how long ago otherwise', async () => {
    const { conversationListTime } = await loadLogic('m14');
    expect(conversationListTime(pk('2026-12-10', '09:05'), NOW)).toMatch(/^9:05\s?AM$/i);
    expect(conversationListTime(pk('2026-12-07', '19:30'), NOW)).toBe('3 days');
  });

  it('the day changes at 2:00 AM, not midnight: at 1 AM, last night\'s messages still show their time', async () => {
    const { conversationListTime } = await loadLogic('m14');
    const oneAm = new Date(pk('2026-12-11', '01:00'));
    expect(conversationListTime(pk('2026-12-10', '23:00'), oneAm)).toMatch(/^11:00\s?PM$/i);
    expect(conversationListTime(pk('2026-12-10', '19:00'), oneAm)).toMatch(/^7:00\s?PM$/i);
    // After 2:00 AM it is a new day: a message from 1:30 AM is from "yesterday", so it shows how long ago.
    expect(conversationListTime(pk('2026-12-11', '01:30'), new Date(pk('2026-12-11', '02:30')))).toBe('1 hour');
  });
});

describe('the day labels in a conversation (Today, Yesterday, a date) change at 2:00 AM', () => {
  it('at 1 AM, the evening\'s messages are still "Today", and the night before is "Yesterday"', async () => {
    const { dayLabel } = await loadLogic('m14');
    const oneAm = new Date(pk('2026-12-11', '01:00'));
    expect(dayLabel(pk('2026-12-10', '19:15'), oneAm)).toBe('Today');
    expect(dayLabel(pk('2026-12-11', '00:30'), oneAm)).toBe('Today');
    expect(dayLabel(pk('2026-12-10', '01:45'), oneAm)).toBe('Yesterday'); // the end of the shift that started on the 9th
    expect(dayLabel(pk('2026-12-09', '20:00'), oneAm)).toBe('Yesterday');
  });

  it('from 2:00 AM it is a new day', async () => {
    const { dayLabel } = await loadLogic('m14');
    expect(dayLabel(pk('2026-12-11', '01:59'), new Date(pk('2026-12-11', '01:59')))).toBe('Today');
    expect(dayLabel(pk('2026-12-11', '01:59'), new Date(pk('2026-12-11', '02:00')))).toBe('Yesterday');
  });

  it('an older message is labelled with the day its shift started', async () => {
    const { dayLabel } = await loadLogic('m14');
    const now = new Date(pk('2026-12-11', '20:00'));
    expect(dayLabel(pk('2026-12-08', '21:00'), now)).toBe('Tuesday 8 December');
    expect(dayLabel(pk('2026-12-09', '01:30'), now)).toBe('Tuesday 8 December'); // 1:30 AM on the 9th: still the 8th's night
  });

  it('upcoming meetings: one at 1 AM tonight is "Today" (tonight\'s shift); later days show their date', async () => {
    const { dayLabel } = await loadLogic('m14');
    const evening = new Date(pk('2026-12-11', '19:30'));
    expect(dayLabel(pk('2026-12-12', '01:00'), evening)).toBe('Today');
    expect(dayLabel(pk('2026-12-12', '20:00'), evening)).toBe('Saturday 12 December');
    expect(dayLabel(pk('2026-12-14', '19:00'), evening)).toBe('Monday 14 December');
  });

  it('keeps one night\'s work (7 PM to 2 AM) in one group, and starts a new group after 2:00 AM', async () => {
    const { groupByDay } = await loadLogic('m14');
    const msg = (id: string, at: string) => ({ id, at, author: 'ACV-0002' }) as unknown as Parameters<typeof groupByDay>[0][number];
    const groups = groupByDay(
      [msg('a', pk('2026-12-10', '19:00')), msg('b', pk('2026-12-10', '23:59')), msg('c', pk('2026-12-11', '00:30')), msg('d', pk('2026-12-11', '01:59')), msg('e', pk('2026-12-11', '02:05'))],
      new Date(pk('2026-12-11', '02:10')),
    );
    expect(groups.map((g) => [g.label, g.items.map((m) => m.id).join('')])).toEqual([['Yesterday', 'abcd'], ['Today', 'e']]);
  });
});

describe('editing a meeting (only what changed is sent)', () => {
  // Built from the computer's own clock, which is what the date and time fields show.
  const meeting = {
    id: 'm1',
    title: 'Sprint review',
    start: new Date(2026, 11, 15, 19, 30).toISOString(),
    durationMin: 45,
    location: 'Online',
    agenda: '1. Demo',
    organizer: 'ACV-0006',
    participants: [],
    attachments: [],
    linkedTaskIds: [],
  };

  it('opens with the meeting as it is', async () => {
    const { meetingFormValues } = await loadLogic('m14');
    expect(meetingFormValues(meeting)).toEqual({ title: 'Sprint review', date: '2026-12-15', time: '19:30', duration: '45', location: 'Online', agenda: '1. Demo' });
  });

  it('sends nothing when nothing was changed, extra spaces and line breaks included', async () => {
    const { meetingChanges, meetingFormValues } = await loadLogic('m14');
    const values = meetingFormValues(meeting);
    expect(meetingChanges(meeting, values)).toEqual({});
    expect(meetingChanges({ ...meeting, agenda: '1. Demo\n' }, { ...values, agenda: '1. Demo' })).toEqual({});
  });

  it('a new agenda is sent alone: the start is not, so nobody is asked to reply again', async () => {
    const { meetingChanges, meetingFormValues } = await loadLogic('m14');
    expect(meetingChanges(meeting, { ...meetingFormValues(meeting), agenda: '1. Demo\n2. Plan' })).toEqual({ agenda: '1. Demo\n2. Plan' });
  });

  it('a new date or time is sent as the new start', async () => {
    const { meetingChanges, meetingFormValues } = await loadLogic('m14');
    const values = meetingFormValues(meeting);
    expect(meetingChanges(meeting, { ...values, time: '20:00' })).toEqual({ start: new Date(2026, 11, 15, 20, 0).toISOString() });
    expect(meetingChanges(meeting, { ...values, date: '2026-12-16', duration: '60' })).toEqual({ start: new Date(2026, 11, 16, 19, 30).toISOString(), durationMin: 60 });
  });
});

describe('isViewableImage', () => {
  it('opens PNG, JPEG, WebP and GIF pictures in the viewer', async () => {
    const { isViewableImage } = await loadLogic('m14');
    expect(isViewableImage('photo.png', 'image/png')).toBe(true);
    expect(isViewableImage('Photo.JPG', 'image/jpeg')).toBe(true);
    expect(isViewableImage('scan.jpeg', 'image/jpeg')).toBe(true);
    expect(isViewableImage('a.webp', 'image/webp')).toBe(true);
    expect(isViewableImage('a.gif', 'image/gif')).toBe(true);
  });

  it('downloads everything else, including SVG and files whose type is not an image', async () => {
    const { isViewableImage } = await loadLogic('m14');
    expect(isViewableImage('report.pdf', 'application/pdf')).toBe(false);
    expect(isViewableImage('drawing.svg', 'image/svg+xml')).toBe(false);
    expect(isViewableImage('fake.png', 'application/octet-stream')).toBe(false);
    expect(isViewableImage('letter.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe(false);
  });
});
