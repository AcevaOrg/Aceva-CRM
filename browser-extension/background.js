/**
 * Aceva browser companion: background worker.
 *
 * Watches which website is in front (the active tab of the focused window) and hands its HOST NAME to an open, signed-in
 * Aceva tab, which sends it to the server over that person's own session. This extension holds no password, no token and no
 * server address, and it contacts no server itself. It sends nothing when no Aceva tab is signed in.
 *
 * Optionally, a small Windows helper (see windows-helper/) tells it which PROGRAM is in front ("Microsoft Excel") and that
 * program's window title (cleaned; never for browsers or password managers; it can be switched off when the helper is
 * installed). The helper is started by the browser only while a signed-in Aceva tab is open, and stopped again when there is
 * none.
 *
 * Only these leave the browser: never the page address, page title or content, never what is typed, and never anything
 * from private (incognito) windows.
 */
import { appNameOf, frontSite, isWorkApp, isWorkSite, SETTLE_MS, WORK_IDLE_SECONDS, windowTitleOf } from './lib.js';

/** The Aceva addresses this extension works with: the same list the manifest gives the content script. */
const ACEVA_PATTERNS = chrome.runtime.getManifest().content_scripts[0].matches;
/** The name the Windows helper registers with the browser (windows-helper/install.ps1). */
const HELPER = 'com.aceva.companion';
/** How often a running helper checks that a signed-in Aceva tab is still open (it is stopped when there is none). */
const HELPER_CHECK_MS = 30_000;
/** After the helper could not start (not installed), do not try again for this long unless the person's Aceva page just opened. */
const HELPER_RETRY_MS = 60_000;

let timer = null;
let appTimer = null;
let seq = 0;
let port = null; // the connection to the Windows helper, while it runs
let helperCheck = null;
let helperOn = false; // the helper has said hello (it is installed and running)
let helperTriedAt = 0;
let latestApp; // what the helper last said is in front: undefined = nothing yet, else { app, title } (app null = no program)

/** What was last reported ({ host, at }), kept in session storage so it survives the worker going to sleep. Undefined: nothing yet. */
const lastReport = async () => (await chrome.storage.session.get('last')).last;
const remember = (host) => chrome.storage.session.set({ last: { host, at: Date.now() } });
const lastAppReport = async () => (await chrome.storage.session.get('lastApp')).lastApp;
const rememberApp = (report) => chrome.storage.session.set({ lastApp: { app: report.app, title: report.title, at: Date.now() } });

/** The website in front right now (host name), or null when no ordinary website is. */
async function frontNow() {
  try {
    const win = await chrome.windows.getLastFocused();
    if (!win || !win.focused || win.incognito) return null;
    const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
    return frontSite({ windowFocused: win.focused, windowIncognito: win.incognito, tabIncognito: tab?.incognito, tabUrl: tab?.url });
  } catch {
    return null;
  }
}

/** The open Aceva tabs, oldest first (signed in or not). */
async function acevaTabs() {
  try {
    const tabs = await chrome.tabs.query({ url: ACEVA_PATTERNS });
    return tabs.sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  } catch {
    return [];
  }
}

/** Gives a message to the first open Aceva tab that is signed in (it answers { delivered: true }). */
async function deliver(message) {
  for (const tab of await acevaTabs()) {
    try {
      const reply = await chrome.tabs.sendMessage(tab.id, message);
      if (reply && reply.delivered) return true;
    } catch {
      // this tab has no listener (not loaded yet, or discarded): try the next one
    }
  }
  return false;
}

const newId = (prefix) => `${prefix}${Date.now().toString(36)}${++seq}`;
const signedInTab = () => deliver({ type: 'ping', id: newId('p') });

function showBadge(connected) {
  chrome.action.setBadgeText({ text: connected ? 'ON' : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#1f7a4d' });
}

// ---------------------------------------------------------------------------------------------- the website in front

async function evaluate() {
  timer = null;
  const host = await frontNow();
  const last = await lastReport();
  if (last && last.host === host) {
    await syncHelper();
    return;
  }
  if (await deliver({ type: 'site', id: newId('c'), host })) {
    await remember(host);
    showBadge(true);
    await syncHelper();
  } else {
    showBadge(false);
    await syncHelper(); // no signed-in Aceva tab: this stops the helper, which has nothing to report to
  }
}

/** Something may have changed: look again once things have settled for a few seconds. */
function schedule() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(evaluate, SETTLE_MS);
}

// ------------------------------------------------------------------------------------- the program in front (the helper)

async function evaluateApp() {
  appTimer = null;
  if (latestApp === undefined) return;
  const last = await lastAppReport();
  if (last && last.app === latestApp.app && (last.title ?? null) === latestApp.title) return;
  if (await deliver({ type: 'app', id: newId('a'), app: latestApp.app, ...(latestApp.title ? { title: latestApp.title } : {}) })) await rememberApp(latestApp);
}

/** The helper said what is in front: send it on once it has stayed that way for a few seconds. */
function scheduleApp() {
  if (appTimer) clearTimeout(appTimer);
  appTimer = setTimeout(evaluateApp, SETTLE_MS);
}

/**
 * Tells every open Aceva page whether the Windows helper is connected. Each page shows it for itself, so each one must hear
 * it: a site or program is handed to one signed-in tab only, but a tab at the sign-in screen would swallow this notice.
 */
async function tellHelper(on) {
  for (const tab of await acevaTabs()) {
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'helper', on });
    } catch {
      // this tab has no listener yet: it asks for the current state itself when it loads
    }
  }
}

function startHelper() {
  if (port) return;
  helperTriedAt = Date.now();
  let opened;
  try {
    opened = chrome.runtime.connectNative(HELPER);
  } catch {
    return;
  }
  port = opened;
  opened.onMessage.addListener((message) => {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'hello') {
      helperOn = true;
      tellHelper(true);
    }
    if (message.type === 'app') {
      // Anything that is not a plain program name becomes "no program", and then there is no title either.
      const app = message.app === null ? null : appNameOf(message.app);
      latestApp = { app, title: app === null ? null : windowTitleOf(message.title) };
      scheduleApp();
    }
  });
  opened.onDisconnect.addListener(() => {
    void chrome.runtime.lastError; // "host not found" when the helper is not installed: expected, and handled below
    if (port === opened) port = null;
    if (helperCheck) clearInterval(helperCheck);
    helperCheck = null;
    latestApp = undefined;
    helperOn = false;
    tellHelper(false);
  });
  if (helperCheck) clearInterval(helperCheck);
  helperCheck = setInterval(() => void syncHelper(), HELPER_CHECK_MS);
}

function stopHelper() {
  if (helperCheck) clearInterval(helperCheck);
  helperCheck = null;
  if (port) {
    const closing = port;
    port = null;
    try {
      closing.disconnect();
    } catch {
      // already closed
    }
  }
  latestApp = undefined;
  helperOn = false;
}

let syncRound = 0;

/**
 * Runs the helper while (and only while) a signed-in Aceva tab is open. Checks can overlap (a page that has just loaded asks
 * once before it is listening and once after), so only the newest check may start or stop the helper.
 */
async function syncHelper({ force = false } = {}) {
  const round = ++syncRound;
  const signedIn = await signedInTab();
  if (round !== syncRound) return; // a newer check has started: let it decide
  if (!signedIn) {
    stopHelper();
    return;
  }
  if (!port && (force || Date.now() - helperTriedAt > HELPER_RETRY_MS)) startHelper();
}

// ------------------------------------------------------------------------------------------------------ working elsewhere

/** The name of the once-a-minute alarm (an alarm, not a timer: the worker is put to sleep between events). */
const WORK_ALARM = 'aceva-working';

/**
 * Once a minute: while a work tool is in front (a website, or with the Windows helper a program) and the computer has been
 * used in the last few minutes, tells every open Aceva page "still working", so the person is not signed out or checked out
 * for working outside Aceva. The message says nothing about what is in front. A locked or untouched computer sends nothing.
 */
async function reportWorking() {
  // The browser may unload a background tab to save memory, and an unloaded Aceva tab hears nothing: ask it not to.
  for (const tab of await acevaTabs()) {
    try {
      await chrome.tabs.update(tab.id, { autoDiscardable: false });
    } catch {
      // the tab is closing
    }
  }
  const host = await frontNow();
  if (!isWorkSite(host) && !(host === null && isWorkApp(latestApp?.app))) return;
  if ((await chrome.idle.queryState(WORK_IDLE_SECONDS)) !== 'active') return;
  for (const tab of await acevaTabs()) {
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'working' });
    } catch {
      // this tab has no listener (not loaded yet, or discarded)
    }
  }
}

if (chrome.alarms) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== WORK_ALARM) return;
    void reportWorking();
    void syncHelper(); // the worker may have slept: the helper is started again, so programs are still seen
  });
  // Only when missing: creating it again on every wake would keep pushing the next minute away.
  void chrome.alarms.get(WORK_ALARM).then((alarm) => alarm || chrome.alarms.create(WORK_ALARM, { periodInMinutes: 1 }));
}

// -------------------------------------------------------------------------------------------------------------- events

chrome.tabs.onActivated.addListener(schedule);
chrome.tabs.onUpdated.addListener((_id, change, tab) => {
  if (tab.active && (change.url || change.status === 'complete')) schedule();
});
chrome.tabs.onRemoved.addListener(async () => {
  if (port) await syncHelper(); // the last Aceva tab may have been closed: this stops the helper
});
chrome.windows.onFocusChanged.addListener(schedule);
chrome.runtime.onStartup.addListener(schedule);
chrome.runtime.onInstalled.addListener((details) => {
  if (details && (details.reason === 'install' || details.reason === 'update')) void meetOpenAcevaTabs();
  schedule();
});

/**
 * The browser puts content.js only into pages loaded from now on. When the companion has just been added or updated (the
 * copy in an open page stops working then), put it into the Aceva tabs that are already open too, so an open page meets it
 * at once, without a reload. Only the Aceva addresses.
 */
async function meetOpenAcevaTabs() {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: ACEVA_PATTERNS });
  } catch {
    return;
  }
  for (const tab of tabs) {
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
    } catch {
      // this tab cannot take it now (still loading, or discarded): it gets the script when it is next loaded
    }
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;
  if (message.type === 'snapshot') {
    // An Aceva page just opened and asks what is in front now.
    (async () => {
      let host = null;
      try {
        host = await frontNow();
        await remember(host);
        showBadge(true);
        // This may be someone who has just signed in: send them the program in front too, even if it has not changed
        // since it was last sent (for example to the person who signed out a moment ago).
        await chrome.storage.session.remove('lastApp');
        if (latestApp !== undefined) scheduleApp();
        await syncHelper({ force: true });
      } catch (error) {
        console.warn('[Aceva companion] could not note the site in front:', error);
      }
      sendResponse({ host, helper: helperOn }); // always answer, so the page is never left waiting
    })();
    return true;
  }
  if (message.type === 'status') {
    // The toolbar popup asks: is a signed-in Aceva tab connected, and what is in front.
    (async () => {
      let reply = { host: null, connected: false, lastReportAt: null, helper: false, app: null };
      try {
        const [host, connected, last] = await Promise.all([frontNow(), signedInTab(), lastReport()]);
        showBadge(connected);
        reply = { host, connected, lastReportAt: last ? last.at : null, helper: helperOn, app: latestApp === undefined ? null : latestApp.app, title: latestApp === undefined ? null : latestApp.title };
      } catch (error) {
        console.warn('[Aceva companion] status failed:', error);
      }
      sendResponse(reply);
    })();
    return true;
  }
  return false;
});
