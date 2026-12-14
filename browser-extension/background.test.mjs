// The background worker's part in being newly added: it connects to the Aceva tabs that are already open.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));

test('it may only run its script on the Aceva addresses the content script already has', () => {
  assert.deepEqual(manifest.host_permissions, manifest.content_scripts[0].matches);
  assert.ok(manifest.permissions.includes('scripting'));
});

test('a newly added or updated companion puts its script into the open Aceva tabs; a browser update does not', async () => {
  const installed = [];
  const asked = [];
  const injected = [];
  const event = (keep) => ({ addListener: (listener) => keep?.push(listener) });
  globalThis.chrome = {
    runtime: { getManifest: () => manifest, onInstalled: event(installed), onStartup: event(), onMessage: event(), lastError: null },
    tabs: {
      query: async (what) => {
        asked.push(what);
        return what.url ? [{ id: 7 }, { id: 9 }] : [];
      },
      sendMessage: async () => ({ delivered: false }),
      onActivated: event(),
      onUpdated: event(),
      onRemoved: event(),
    },
    windows: { getLastFocused: async () => null, onFocusChanged: event() },
    storage: { session: { get: async () => ({}), set: async () => {} } },
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
    scripting: {
      executeScript: async (what) => {
        injected.push(what);
        if (what.target.tabId === 7) throw new Error('this tab is still loading');
      },
    },
  };
  // The worker also looks at the front tab a few seconds later; that timer is not part of this test.
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = () => 0;
  try {
    await import('./background.js');
    assert.equal(installed.length, 1);

    // Chrome starts its own pages again after updating itself, so nothing is needed then.
    installed[0]({ reason: 'chrome_update' });
    await new Promise((resolve) => realSetTimeout(resolve, 20));
    assert.equal(injected.length, 0);

    // After an install, and after an update (the old copy in an open tab stops working), the open tabs get the script.
    for (const reason of ['install', 'update']) {
      injected.length = 0;
      installed[0]({ reason });
      await new Promise((resolve) => realSetTimeout(resolve, 20));
      assert.deepEqual(asked.at(-1), { url: manifest.content_scripts[0].matches });
      // a tab that cannot take the script does not stop the next one
      assert.deepEqual(
        injected.map((i) => [i.target.tabId, i.files]),
        [[7, ['content.js']], [9, ['content.js']]],
        reason,
      );
    }
  } finally {
    globalThis.setTimeout = realSetTimeout;
    delete globalThis.chrome;
  }
});

test('every open Aceva page hears that the Windows helper is connected, not only the first tab', async () => {
  const realSetTimeout = globalThis.setTimeout;
  const realSetInterval = globalThis.setInterval;
  globalThis.setTimeout = () => 0;
  globalThis.setInterval = () => 0;
  const none = () => ({ addListener: () => {} });
  const heard = { 1: [], 2: [], 3: [] }; // what each tab was told about the helper
  let onMessage;
  let helperSays;
  let helperGone;
  globalThis.chrome = {
    runtime: {
      getManifest: () => manifest,
      onInstalled: none(),
      onStartup: none(),
      onMessage: { addListener: (listener) => (onMessage = listener) },
      lastError: null,
      connectNative: () => {
        const listeners = [];
        helperSays = (message) => listeners.forEach((listener) => listener(message));
        return { onMessage: { addListener: (l) => listeners.push(l) }, onDisconnect: { addListener: (l) => (helperGone = l) }, disconnect: () => {} };
      },
    },
    tabs: {
      query: async (what) => (what.url ? [{ id: 2 }, { id: 1 }, { id: 3 }] : []),
      // Tab 1 sits at the sign-in page: its content script takes the helper notice, but the page answers nothing else.
      sendMessage: async (tab, message) => {
        if (message.type === 'helper') {
          heard[tab].push(message.on);
          return { delivered: true };
        }
        return { delivered: tab !== 1 };
      },
      onActivated: none(),
      onUpdated: none(),
      onRemoved: none(),
    },
    windows: { getLastFocused: async () => null, onFocusChanged: none() },
    storage: { session: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
    scripting: { executeScript: async () => {} },
  };
  const tick = () => new Promise((resolve) => realSetTimeout(resolve, 5));
  try {
    await import('./background.js?every-tab');
    await new Promise((resolve) => onMessage({ type: 'snapshot' }, {}, resolve)); // a signed-in page opens: the helper starts
    helperSays({ type: 'hello' });
    await tick();
    assert.deepEqual(heard, { 1: [true], 2: [true], 3: [true] });

    helperGone(); // the helper stops
    await tick();
    assert.deepEqual(heard, { 1: [true, false], 2: [true, false], 3: [true, false] });
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.setInterval = realSetInterval;
    delete globalThis.chrome;
  }
});

test('whoever signs in next on the same browser is sent the program in front, even if it has not changed', async () => {
  const realSetTimeout = globalThis.setTimeout;
  const realSetInterval = globalThis.setInterval;
  const waitingTimers = [];
  globalThis.setTimeout = (fn) => waitingTimers.push(fn);
  globalThis.setInterval = () => 0;
  const none = () => ({ addListener: () => {} });
  const kept = {};
  const taken = []; // what the signed-in Aceva tab took
  let signedIn = false;
  let onMessage;
  let helperSays;
  globalThis.chrome = {
    runtime: {
      getManifest: () => manifest,
      onInstalled: none(),
      onStartup: none(),
      onMessage: { addListener: (listener) => (onMessage = listener) },
      lastError: null,
      connectNative: () => {
        const heard = [];
        helperSays = (message) => heard.forEach((listener) => listener(message));
        return { onMessage: { addListener: (l) => heard.push(l) }, onDisconnect: none(), disconnect: () => {} };
      },
    },
    tabs: {
      query: async (what) => (what.url ? [{ id: 1 }] : []),
      sendMessage: async (_tab, message) => {
        if (!signedIn) return { delivered: false };
        taken.push(message);
        return { delivered: true };
      },
      onActivated: none(),
      onUpdated: none(),
      onRemoved: none(),
    },
    windows: { getLastFocused: async () => null, onFocusChanged: none() },
    storage: {
      session: {
        get: async (key) => ({ [key]: kept[key] }),
        set: async (values) => void Object.assign(kept, values),
        remove: async (key) => void delete kept[key],
      },
    },
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
    scripting: { executeScript: async () => {} },
  };
  const tick = () => new Promise((resolve) => realSetTimeout(resolve, 5));
  const settle = async () => {
    await tick();
    while (waitingTimers.length) {
      await waitingTimers.shift()();
      await tick();
    }
  };
  /** What content.js does when the signed-in app says it is listening. */
  const appSaysReady = () => new Promise((resolve) => onMessage({ type: 'snapshot' }, {}, resolve));
  const programs = () => taken.filter((m) => m.type === 'app').map((m) => m.app);
  try {
    await import('./background.js?next-sign-in');
    signedIn = true; // the first person signs in: the helper starts
    await appSaysReady();
    helperSays({ type: 'app', app: 'Microsoft Excel' });
    await settle();
    assert.deepEqual(programs(), ['Microsoft Excel']);

    signedIn = false; // signs out
    signedIn = true; // the next person signs in; the same program is still in front
    await appSaysReady();
    await settle();
    assert.deepEqual(programs(), ['Microsoft Excel', 'Microsoft Excel']);
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.setInterval = realSetInterval;
    delete globalThis.chrome;
  }
});
