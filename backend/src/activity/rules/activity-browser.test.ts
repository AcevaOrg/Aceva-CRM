import { describe, expect, it } from 'vitest';
import { appNow, browserDay, browserDetails, browserWords, durationWords, NO_PROGRAM, NOT_A_WEBSITE, parseBrowserDetails, placeOf, siteNow, tabNow, type DayBeat, type DayEvent } from './activity-browser';

const T0 = Date.UTC(2026, 10, 20, 5, 0, 0); // 10:00 in Pakistan
const at = (minutes: number, seconds = 0) => new Date(T0 + minutes * 60_000 + seconds * 1000);

const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';

const screen = (minute: number, label: string, sessionId = S1): DayEvent => ({ at: at(minute), action: 'screen_view', target: label, sessionId, details: { screen: label } });
const away = (minute: number, label: string, how: 'tab' | 'window' = 'tab', sessionId = S1): DayEvent => ({ at: at(minute), action: 'browser', target: label, sessionId, details: { kind: 'away', how, screen: label } });
const back = (minute: number, label: string, awaySeconds: number, sessionId = S1): DayEvent => ({ at: at(minute), action: 'browser', target: label, sessionId, details: { kind: 'back', awaySeconds, screen: label } });
/** The companion says which website is in front now (host null: another app or a page that is not a website). */
const site = (minute: number, host: string | null, sessionId = S1, seconds = 0, own = false): DayEvent => ({ at: at(minute, seconds), action: 'browser', target: host, sessionId, details: { kind: 'site', host, ...(own ? { own: true } : {}) } });
/** The Windows helper says which program is in front now (app null: the screen is locked, or a system window). */
const program = (minute: number, app: string | null, sessionId = S1, seconds = 0, title?: string): DayEvent => ({ at: at(minute, seconds), action: 'browser', target: app, sessionId, details: { kind: 'app', app, ...(title ? { title } : {}) } });
const logout = (minute: number, sessionId = S1): DayEvent => ({ at: at(minute), action: 'logout', target: null, sessionId, details: null });
/** One heartbeat in each of the given minutes (30 seconds into the minute). */
const beats = (minutes: number[], sessionId = S1): DayBeat[] => minutes.map((m) => ({ at: at(m, 30), sessionId }));
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe('words and details of a browser signal', () => {
  it('writes the screen and the tab the way people read them', () => {
    expect(placeOf('Tasks')).toBe('Tasks');
    expect(placeOf('Tasks', 'Board')).toBe('Tasks › Board');
    expect(placeOf('Tasks', null)).toBe('Tasks');
  });

  it('says how long in plain words', () => {
    expect(durationWords(0)).toBe('0 seconds');
    expect(durationWords(1)).toBe('1 second');
    expect(durationWords(45)).toBe('45 seconds');
    expect(durationWords(60)).toBe('1 min');
    expect(durationWords(840)).toBe('14 min');
    expect(durationWords(3600)).toBe('1 h');
    expect(durationWords(3900)).toBe('1 h 05 min');
    expect(durationWords(-5)).toBe('0 seconds');
  });

  it('words each kind of signal; the server writes the sentence, the browser only gives labels', () => {
    expect(browserWords({ kind: 'away', how: 'tab', screen: 'Tasks', section: 'Board' })).toEqual({
      target: 'Tasks',
      description: 'Left the Aceva tab (another tab came to the front, or the window was minimised) on Tasks › Board',
    });
    expect(browserWords({ kind: 'away', how: 'window', screen: 'Ledger' }).description).toBe('Aceva lost focus (another window or app is in front) on Ledger');
    expect(browserWords({ kind: 'back', awaySeconds: 840, screen: 'Tasks', section: 'Board' }).description).toBe('Back on the Aceva tab after 14 min away (Tasks › Board)');
    expect(browserWords({ kind: 'section', section: 'Alerts', screen: 'Activity' })).toEqual({ target: 'Activity', description: 'Opened the Alerts tab on Activity' });
  });

  it('keeps only the small facts of the signal, with no empty keys', () => {
    expect(browserDetails({ kind: 'away', how: 'tab', screen: 'Tasks' }, '/tasks')).toEqual({ kind: 'away', screen: 'Tasks', path: '/tasks', how: 'tab' });
    expect(browserDetails({ kind: 'back', awaySeconds: 30, screen: 'Tasks', section: 'Board' }, null)).toEqual({ kind: 'back', screen: 'Tasks', awaySeconds: 30, section: 'Board' });
    expect(browserDetails({ kind: 'section', section: 'Alerts', screen: 'Activity' }, '/activity')).toEqual({ kind: 'section', screen: 'Activity', path: '/activity', section: 'Alerts' });
  });

  it('reads stored details defensively', () => {
    expect(parseBrowserDetails(null)).toBeNull();
    expect(parseBrowserDetails('away')).toBeNull();
    expect(parseBrowserDetails({ kind: 'teleport' })).toBeNull();
    expect(parseBrowserDetails({ kind: 'away', how: 'nonsense', awaySeconds: 'x', screen: 5 })).toEqual({ kind: 'away' });
    expect(parseBrowserDetails({ kind: 'back', how: 'window', awaySeconds: 90, screen: 'Tasks', section: 'Board' })).toEqual({ kind: 'back', how: 'window', awaySeconds: 90, screen: 'Tasks', section: 'Board' });
    expect(parseBrowserDetails({ kind: 'back', awaySeconds: Number.POSITIVE_INFINITY })).toEqual({ kind: 'back' });
  });
});

describe('where a live session stands now (tabNow)', () => {
  it('is in front when nothing was ever reported', () => {
    expect(tabNow(null, 'Tasks')).toEqual({ tab: 'front' });
    expect(tabNow({ at: at(1), details: 'junk' }, 'Tasks')).toEqual({ tab: 'front' });
  });

  it('is away since the time of the newest "away" record', () => {
    expect(tabNow({ at: at(5), details: { kind: 'away', how: 'tab', screen: 'Tasks' } }, 'Tasks')).toEqual({ tab: 'away', awaySince: at(5) });
  });

  it('is back in front after a "back", and shows the open tab only for the screen it was opened on', () => {
    expect(tabNow({ at: at(9), details: { kind: 'back', awaySeconds: 240, screen: 'Tasks', section: 'Board' } }, 'Tasks')).toEqual({ tab: 'front', section: 'Board' });
    expect(tabNow({ at: at(9), details: { kind: 'section', screen: 'Activity', section: 'Alerts' } }, 'Tasks')).toEqual({ tab: 'front' });
    expect(tabNow({ at: at(9), details: { kind: 'section', screen: 'Activity', section: 'Alerts' } }, null)).toEqual({ tab: 'front' });
  });
});

describe('one day in the browser (browserDay)', () => {
  it('has nothing to say without signals or minutes', () => {
    expect(browserDay([], [])).toBeNull();
    expect(browserDay([screen(0, 'Tasks')], [])).toBeNull(); // a screen opened but no minute to give it
  });

  it('gives each minute to the screen the session was on', () => {
    const events = [screen(0, 'Tasks'), screen(3, 'Activity'), screen(5, 'Tasks')];
    const view = browserDay(events, beats(range(0, 6)));
    // Tasks had minutes 0, 1, 2 and 5, 6; Activity had 3 and 4
    expect(view).toEqual({
      awayMinutes: 0,
      awayCount: 0,
      longestAwayMinutes: 0,
      screens: [
        { screen: 'Tasks', minutes: 5 },
        { screen: 'Activity', minutes: 2 },
      ],
    });
  });

  it('counts two heartbeats in the same minute once (two tabs of one session)', () => {
    const doubled: DayBeat[] = [...beats([0, 1, 2]), ...beats([0, 1, 2]).map((b) => ({ ...b, at: new Date(b.at.getTime() + 5000) }))];
    expect(browserDay([screen(0, 'Tasks')], doubled)?.screens).toEqual([{ screen: 'Tasks', minutes: 3 }]);
  });

  it('takes away time from the browser\'s own count and gives those minutes to no screen', () => {
    const events = [screen(0, 'Tasks'), away(3, 'Tasks'), back(17, 'Tasks', 840)];
    const view = browserDay(events, beats(range(0, 20)));
    expect(view).toMatchObject({ awayMinutes: 14, awayCount: 1, longestAwayMinutes: 14 });
    // 21 heartbeats: 0-2 and 17-20 are in front (7), the 14 minutes from 3 to 16 are away
    expect(view?.screens).toEqual([{ screen: 'Tasks', minutes: 7 }]);
  });

  it('adds up several stretches and reports the longest', () => {
    const events = [screen(0, 'Tasks'), away(2, 'Tasks'), back(7, 'Tasks', 300), away(10, 'Tasks', 'window'), back(30, 'Tasks', 1200)];
    expect(browserDay(events, [])).toMatchObject({ awayMinutes: 25, awayCount: 2, longestAwayMinutes: 20, screens: [] });
  });

  it('counts a stretch that never ended (tab closed while away) from the heartbeats inside it', () => {
    const events = [screen(0, 'Ledger'), away(2, 'Ledger'), logout(9)];
    const view = browserDay(events, beats(range(0, 8)));
    // minutes 0-1 in front; 2-8 away (7 heartbeats) and the stretch ends at the logout
    expect(view).toMatchObject({ awayMinutes: 7, awayCount: 1, longestAwayMinutes: 7 });
    expect(view?.screens).toEqual([{ screen: 'Ledger', minutes: 2 }]);
  });

  it('keeps sessions apart: a minute belongs to the screen of its own session', () => {
    const events = [screen(0, 'Tasks', S1), screen(0, 'Ledger', S2)];
    const view = browserDay(events, [...beats([1, 2], S1), ...beats([1], S2)]);
    expect(view?.screens).toEqual([{ screen: 'Tasks', minutes: 2 }, { screen: 'Ledger', minutes: 1 }]);
  });

  it('a minute before the first screen of a session belongs to no screen', () => {
    expect(browserDay([screen(5, 'Tasks')], beats([0, 1, 2]))).toBeNull();
  });

  it('ignores tab-opened records when looking for where a stretch ends', () => {
    const events: DayEvent[] = [
      screen(0, 'Activity'),
      away(2, 'Activity'),
      { at: at(3), action: 'browser', target: 'Activity', sessionId: S1, details: { kind: 'section', screen: 'Activity', section: 'Alerts' } },
      back(6, 'Activity', 240),
    ];
    const view = browserDay(events, beats(range(0, 8)));
    expect(view).toMatchObject({ awayMinutes: 4, awayCount: 1 });
    expect(view?.screens).toEqual([{ screen: 'Activity', minutes: 5 }]); // 0, 1 before and 6, 7, 8 after
  });
});

describe('websites in front, from the browser companion', () => {
  it('words a site signal with the host only, and says so when no website is in front', () => {
    expect(browserWords({ kind: 'site', host: 'github.com' })).toEqual({ target: 'github.com', description: 'In front: github.com' });
    expect(browserWords({ kind: 'site', host: 'localhost', own: true })).toEqual({ target: 'Aceva', description: 'In front: the Aceva tab' });
    expect(browserWords({ kind: 'site', host: null })).toEqual({ target: NOT_A_WEBSITE, description: 'In front: another app, or a page that is not a website' });
  });

  it('keeps only the host (and own) with the record', () => {
    expect(browserDetails({ kind: 'site', host: 'github.com' }, null)).toEqual({ kind: 'site', host: 'github.com' });
    expect(browserDetails({ kind: 'site', host: 'localhost', own: true }, null)).toEqual({ kind: 'site', host: 'localhost', own: true });
    expect(browserDetails({ kind: 'site', host: null }, null)).toEqual({ kind: 'site', host: null });
  });

  it('reads a stored site record defensively', () => {
    expect(parseBrowserDetails({ kind: 'site', host: 'github.com' })).toEqual({ kind: 'site', host: 'github.com' });
    expect(parseBrowserDetails({ kind: 'site', host: 5 })).toEqual({ kind: 'site', host: null });
    expect(parseBrowserDetails({ kind: 'site', host: 'a.com', own: 'yes' })).toEqual({ kind: 'site', host: 'a.com' });
  });

  it('says which website is in front now, or nothing when no companion ever reported', () => {
    expect(siteNow(null)).toBeNull();
    expect(siteNow({ at: at(1), details: { kind: 'away', how: 'tab', screen: 'Tasks' } })).toBeNull();
    expect(siteNow({ at: at(2), details: { kind: 'site', host: 'github.com' } })).toEqual({ host: 'github.com', since: at(2) });
    expect(siteNow({ at: at(2), details: { kind: 'site', host: 'localhost', own: true } })).toEqual({ host: 'localhost', own: true, since: at(2) });
    expect(siteNow({ at: at(2), details: { kind: 'site', host: null } })).toEqual({ host: null, since: at(2) });
  });

  it('adds up the time each site was in front: a stretch lasts until the next site record', () => {
    const events = [screen(0, 'Tasks'), site(0, 'localhost', S1, 0, true), site(10, 'github.com'), site(25, 'localhost', S1, 0, true), site(27, 'github.com'), site(30, null), site(33, 'localhost', S1, 0, true), logout(40)];
    const view = browserDay(events, beats(range(0, 39)));
    // localhost 10 + 2 + 7 = 19 min, github.com 15 + 3 = 18 min, elsewhere 3 min
    expect(view?.sites).toEqual([
      { host: 'localhost', minutes: 19, own: true },
      { host: 'github.com', minutes: 18 },
    ]);
    expect(view?.elsewhereMinutes).toBe(3);
  });

  it('the last stretch runs to the last heartbeat of its session; a site report without any minute after it counts as zero', () => {
    const events = [screen(0, 'Tasks'), site(0, 'github.com'), site(8, 'youtube.com')];
    expect(browserDay(events, beats(range(0, 12)))?.sites).toEqual([
      { host: 'github.com', minutes: 8 },
      { host: 'youtube.com', minutes: 5 }, // 08:00 until the last heartbeat at 12:30 (4.5 min, rounded)
    ]);
    const lone = browserDay([screen(0, 'Tasks'), site(5, 'github.com')], beats([0, 1]));
    expect(lone?.sites).toEqual([{ host: 'github.com', minutes: 0 }]);
  });

  it('does not let a site record end an away stretch, and keeps sessions apart', () => {
    const events = [screen(0, 'Tasks'), away(2, 'Tasks'), site(3, 'github.com'), back(6, 'Tasks', 240), site(0, 'a.example', S2), site(5, 'b.example', S2)];
    const view = browserDay(events, beats(range(0, 8)));
    expect(view).toMatchObject({ awayMinutes: 4, awayCount: 1 });
    expect(view?.sites?.find((x) => x.host === 'github.com')?.minutes).toBe(6); // 03:00 until the last heartbeat at 08:30 (5.5 min, rounded)
    expect(view?.sites?.find((x) => x.host === 'a.example')?.minutes).toBe(5); // S2 has no heartbeats, so it ends at its next record
    expect(view?.sites?.find((x) => x.host === 'b.example')?.minutes).toBe(0);
  });

  it('has no program fields at all without the Windows helper', () => {
    const view = browserDay([screen(0, 'Tasks'), site(2, 'github.com')], beats(range(0, 8)));
    expect(view).not.toHaveProperty('apps');
  });

  it('has no site fields at all without the companion', () => {
    const view = browserDay([screen(0, 'Tasks'), away(2, 'Tasks'), back(6, 'Tasks', 240)], beats(range(0, 8)));
    expect(view).not.toBeNull();
    expect(view).not.toHaveProperty('sites');
    expect(view).not.toHaveProperty('elsewhereMinutes');
  });
});

describe('programs in front, from the Windows helper', () => {
  it('words a program report with its name only, and says so when no program is in front', () => {
    expect(browserWords({ kind: 'app', app: 'Microsoft Excel' })).toEqual({ target: 'Microsoft Excel', description: 'In front: Microsoft Excel (a program on the computer)' });
    expect(browserWords({ kind: 'app', app: null })).toEqual({ target: NO_PROGRAM, description: 'In front: no program (the screen is locked, or a system window)' });
  });

  it('keeps only the name with the record, and reads it back defensively', () => {
    expect(browserDetails({ kind: 'app', app: 'Visual Studio Code' }, null)).toEqual({ kind: 'app', app: 'Visual Studio Code' });
    expect(browserDetails({ kind: 'app', app: null }, null)).toEqual({ kind: 'app', app: null });
    expect(parseBrowserDetails({ kind: 'app', app: 'Notepad' })).toEqual({ kind: 'app', app: 'Notepad' });
    expect(parseBrowserDetails({ kind: 'app', app: 7 })).toEqual({ kind: 'app', app: null });
  });

  it('says which program is in front now, or nothing when the helper never reported', () => {
    expect(appNow(null)).toBeNull();
    expect(appNow({ at: at(1), details: { kind: 'site', host: 'github.com' } })).toBeNull();
    expect(appNow({ at: at(3), details: { kind: 'app', app: 'Microsoft Excel' } })).toEqual({ name: 'Microsoft Excel', since: at(3) });
    expect(appNow({ at: at(3), details: { kind: 'app', app: null } })).toEqual({ name: null, since: at(3) });
  });

  it('adds up the time each program was in front, apart from the websites', () => {
    const events = [
      screen(0, 'Tasks'),
      program(0, 'Google Chrome'),
      site(0, 'localhost', S1, 0, true),
      program(10, 'Microsoft Excel'),
      site(10, null),
      program(25, 'Google Chrome'),
      site(25, 'github.com'),
      program(27, null),
      program(30, 'Microsoft Excel'),
      logout(40),
    ];
    const view = browserDay(events, beats(range(0, 39)));
    // Chrome 10 + 2 = 12 min, Excel 15 + 10 = 25 min; the 3 minutes of "no program" are not listed
    expect(view?.apps).toEqual([
      { app: 'Microsoft Excel', minutes: 25 },
      { app: 'Google Chrome', minutes: 12 },
    ]);
    // the websites are worked out on their own: localhost 10 min, another app 15 min, github.com 15 min
    expect(view?.sites?.map((x) => x.host).sort()).toEqual(['github.com', 'localhost']);
    expect(view?.elsewhereMinutes).toBe(15);
  });

  it('words the window title after the program, cleaned: links, emails and long numbers hidden', () => {
    expect(browserWords({ kind: 'app', app: 'Microsoft Excel', title: 'Budget 2026.xlsx - Excel' })).toEqual({
      target: 'Microsoft Excel',
      description: 'In front: Microsoft Excel (a program on the computer), window title: Budget 2026.xlsx - Excel',
    });
    expect(browserWords({ kind: 'app', app: 'Microsoft Outlook', title: 'Re: invoice - someone@example.com 0300-1234567' }).description).toBe(
      'In front: Microsoft Outlook (a program on the computer), window title: Re: invoice - [email] [number]',
    );
    expect(browserDetails({ kind: 'app', app: 'Notepad', title: 'notes  \u0000 todo' }, null)).toEqual({ kind: 'app', app: 'Notepad', title: 'notes todo' });
  });

  it('never keeps a title for a browser or a password manager, nor for "no program", nor an empty one', () => {
    for (const app of ['Google Chrome', 'Microsoft Edge', 'Mozilla Firefox', 'KeePassXC', '1Password']) {
      expect(browserWords({ kind: 'app', app, title: 'Inbox (3) - private' }).description).toBe(`In front: ${app} (a program on the computer)`);
      expect(browserDetails({ kind: 'app', app, title: 'Inbox (3) - private' }, null)).toEqual({ kind: 'app', app });
    }
    expect(browserWords({ kind: 'app', app: null, title: 'Lock screen' }).description).toBe('In front: no program (the screen is locked, or a system window)');
    expect(browserDetails({ kind: 'app', app: 'Notepad', title: '   ' }, null)).toEqual({ kind: 'app', app: 'Notepad' });
  });

  it('reads the title back, and shows it for the program in front now', () => {
    expect(parseBrowserDetails({ kind: 'app', app: 'Notepad', title: 'todo' })).toEqual({ kind: 'app', app: 'Notepad', title: 'todo' });
    expect(parseBrowserDetails({ kind: 'app', app: 'Notepad', title: 5 })).toEqual({ kind: 'app', app: 'Notepad' });
    expect(appNow({ at: at(3), details: { kind: 'app', app: 'Notepad', title: 'todo' } })).toEqual({ name: 'Notepad', title: 'todo', since: at(3) });
  });

  it('adds up the time per window title inside each program, longest first, at most five', () => {
    const events = [
      screen(0, 'Tasks'),
      program(0, 'Microsoft Excel', S1, 0, 'Budget.xlsx'),
      program(10, 'Microsoft Excel', S1, 0, 'Payroll.xlsx'),
      program(12, 'Microsoft Word', S1, 0, 'Letter.docx'),
      program(20, 'Microsoft Excel', S1, 0, 'Budget.xlsx'),
      program(25, 'Microsoft Excel'),
      logout(30),
    ];
    const view = browserDay(events, beats(range(0, 29)));
    // Excel: Budget 10 + 5 = 15, Payroll 2, no title 5 (not listed) = 22 min; Word 8 min
    expect(view?.apps).toEqual([
      { app: 'Microsoft Excel', minutes: 22, titles: [{ title: 'Budget.xlsx', minutes: 15 }, { title: 'Payroll.xlsx', minutes: 2 }] },
      { app: 'Microsoft Word', minutes: 8, titles: [{ title: 'Letter.docx', minutes: 8 }] },
    ]);
    const many = [screen(0, 'Tasks'), ...range(0, 6).map((i) => program(i * 2, 'Notepad', S1, 0, `File ${i}.txt`)), logout(20)];
    expect(browserDay(many, beats(range(0, 19)))?.apps?.[0].titles).toHaveLength(5);
  });

  it('keeps sessions apart, and a program report is never a tab signal', () => {
    const events = [screen(0, 'Tasks'), away(2, 'Tasks'), program(3, 'Microsoft Excel'), back(6, 'Tasks', 240), program(0, 'Notepad', S2), program(5, 'Calculator', S2)];
    const view = browserDay(events, beats(range(0, 8)));
    expect(view).toMatchObject({ awayMinutes: 4, awayCount: 1 }); // the program report did not end the away stretch
    expect(view?.apps?.find((x) => x.app === 'Microsoft Excel')?.minutes).toBe(6); // 03:00 until the last heartbeat at 08:30 (5.5 rounded)
    expect(view?.apps?.find((x) => x.app === 'Notepad')?.minutes).toBe(5);
    expect(view?.apps?.find((x) => x.app === 'Calculator')?.minutes).toBe(0);
  });
});
