// The "still working" signal: sent while a work website or program is in front and the computer is in use, and at no other time.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));

test('the Aceva page hears "still working" for the work websites and programs only, on a computer that is in use', async () => {
  const realSetTimeout = globalThis.setTimeout;
  const realSetInterval = globalThis.setInterval;
  globalThis.setTimeout = () => 0;
  globalThis.setInterval = () => 0;
  const wait = () => new Promise((resolve) => realSetTimeout(resolve, 15));
  const none = () => ({ addListener: () => {} });

  let onAlarm;
  let onMessage;
  let helperSays;
  let url = null; // the website in front; null: the browser is not the window in front
  let idle = 'active';
  const sent = [];
  globalThis.chrome = {
    runtime: {
      getManifest: () => manifest,
      onInstalled: none(),
      onStartup: none(),
      onMessage: { addListener: (l) => (onMessage = l) },
      connectNative: () => ({ onMessage: { addListener: (l) => (helperSays = l) }, onDisconnect: none(), disconnect: () => {} }),
      lastError: null,
    },
    tabs: {
      query: async (what) => (what.url ? [{ id: 1 }] : [{ url }]),
      update: async () => {},
      sendMessage: async (_id, message) => {
        if (message.type === 'working') sent.push(message);
        return { delivered: true };
      },
      onActivated: none(),
      onUpdated: none(),
      onRemoved: none(),
    },
    windows: { getLastFocused: async () => ({ id: 1, focused: url !== null }), onFocusChanged: none() },
    storage: { session: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
    scripting: { executeScript: async () => {} },
    alarms: { onAlarm: { addListener: (l) => (onAlarm = l) }, get: async () => undefined, create: () => {} },
    idle: { queryState: async () => idle },
  };
  const minute = async () => {
    sent.length = 0;
    onAlarm({ name: 'aceva-working' });
    await wait();
    return sent.length;
  };
  try {
    await import('./background.js');
    // A signed-in Aceva page asks what is in front: this also starts the helper.
    await new Promise((resolve) => onMessage({ type: 'snapshot' }, {}, resolve));
    await wait();

    for (const host of ['acme.lightning.force.com', 'login.salesforce.com', 'app.hubspot.com', 'app.apollo.io', 'privateemail.com', 'www.privatemail.com', 'github.com', 'claude.ai', 'vscode.dev']) {
      url = `https://${host}/inbox`;
      assert.equal(await minute(), 1, host);
    }
    url = 'https://www.youtube.com/watch';
    assert.equal(await minute(), 0, 'a site that is not a work tool');

    url = null; // another program is in front
    for (const app of ['Visual Studio Code', 'Microsoft Visual Studio 2022', 'Claude', 'Claude Code', 'GitHub Desktop', 'Microsoft Outlook']) {
      helperSays({ type: 'app', app });
      assert.equal(await minute(), 1, app);
    }
    helperSays({ type: 'app', app: 'VLC media player' });
    assert.equal(await minute(), 0, 'a program that is not a work tool');

    helperSays({ type: 'app', app: 'Visual Studio Code' });
    for (const state of ['idle', 'locked']) {
      idle = state;
      assert.equal(await minute(), 0, state);
    }
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.setInterval = realSetInterval;
    delete globalThis.chrome;
  }
});
