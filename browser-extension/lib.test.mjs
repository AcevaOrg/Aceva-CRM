import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appNameOf, frontSite, SETTLE_MS, siteOf } from './lib.js';

test('reports only the host name of an ordinary website', () => {
  assert.equal(siteOf('https://github.com/org/private-repo/pull/7?tab=files#diff'), 'github.com');
  assert.equal(siteOf('http://mail.google.com/mail/u/0/#inbox/FMfcgz'), 'mail.google.com');
  assert.equal(siteOf('https://User:Secret@Example.COM:8443/path'), 'example.com'); // no login, port, path or case
  assert.equal(siteOf('https://www.example.com./'), 'www.example.com'); // a trailing dot is dropped
  assert.equal(siteOf('http://192.168.1.20:3000/admin'), '192.168.1.20');
  assert.equal(siteOf('http://localhost:3000/tasks'), 'localhost');
  assert.equal(siteOf('https://bücher.example/'), 'xn--bcher-kva.example'); // the browser's own ASCII form
});

test('reports nothing for a page that is not an ordinary website', () => {
  for (const address of ['chrome://settings', 'edge://newtab', 'about:blank', 'file:///C:/secret.txt', 'chrome-extension://abc/popup.html', 'devtools://devtools/bundled/x.html', 'data:text/html,hi', 'javascript:alert(1)', 'view-source:https://github.com', 'http://[::1]:3000/', '', 'not a url', undefined, null]) {
    assert.equal(siteOf(address), null, `${address}`);
  }
});

test('the page title and the address path can never leak: the result is always a plain host name', () => {
  const host = siteOf('https://bank.example/accounts/12345678?pin=1234&title=Salary%20slip');
  assert.equal(host, 'bank.example');
  assert.match(host, /^[a-z0-9.-]+$/);
});

test('what is in front: another app, a private window or a browser page report nothing', () => {
  const tab = { tabUrl: 'https://github.com/x', windowFocused: true, windowIncognito: false, tabIncognito: false };
  assert.equal(frontSite(tab), 'github.com');
  assert.equal(frontSite({ ...tab, windowFocused: false }), null); // another app has the focus
  assert.equal(frontSite({ ...tab, windowIncognito: true }), null); // never from a private window
  assert.equal(frontSite({ ...tab, tabIncognito: true }), null);
  assert.equal(frontSite({ ...tab, tabUrl: 'chrome://extensions' }), null);
  assert.equal(frontSite({ ...tab, tabUrl: undefined }), null);
});

test('a quick look at another site is not reported (it must stay in front a few seconds)', () => {
  assert.ok(SETTLE_MS >= 3000 && SETTLE_MS <= 10_000);
});

test('a program name from the helper is reported only when it is a plain name', () => {
  assert.equal(appNameOf('Microsoft Excel'), 'Microsoft Excel');
  assert.equal(appNameOf('  Visual Studio Code '), 'Visual Studio Code');
  assert.equal(appNameOf("Notepad++ (64-bit)"), 'Notepad++ (64-bit)');
  for (const bad of ['C:\\Windows\\notepad.exe', 'https://example.com', 'Budget.xlsx / confidential', 'a@b.com', '', ' ', 'x'.repeat(61), null, undefined, 42, {}, 'Excel\nsecret']) {
    assert.equal(appNameOf(bad), null, String(bad));
  }
});

test('the work tools are recognised by website (with sub-addresses) and by program name, and nothing else is', async () => {
  const { isWorkApp, isWorkSite } = await import('./lib.js');
  for (const host of ['acme.lightning.force.com', 'login.salesforce.com', 'app.hubspot.com', 'app.apollo.io', 'privateemail.com', 'github.com', 'claude.ai']) assert.ok(isWorkSite(host), host);
  for (const host of [null, 'youtube.com', 'notgithub.com', 'github.com.example.org']) assert.ok(!isWorkSite(host), String(host));
  for (const app of ['Visual Studio Code', 'Microsoft Visual Studio 2022', 'Claude', 'GitHub Desktop']) assert.ok(isWorkApp(app), app);
  for (const app of [null, undefined, 'Google Chrome', 'VLC media player']) assert.ok(!isWorkApp(app), String(app));
});
