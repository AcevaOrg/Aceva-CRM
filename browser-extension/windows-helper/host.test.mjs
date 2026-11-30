// Tests of the Windows helper (Windows only). Builds it into a temporary folder first.
//   node --test windows-helper/host.test.mjs        (from the browser-extension folder)
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { appNameOf } from '../lib.js';

const here = dirname(fileURLToPath(import.meta.url));
const windows = process.platform === 'win32';
const skip = windows ? false : 'the helper is Windows only';
let dir;
let exe;

before(() => {
  if (!windows) return;
  dir = mkdtempSync(join(tmpdir(), 'aceva-helper-'));
  execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(here, 'build.ps1'), '-Output', dir], { stdio: 'pipe' });
  exe = join(dir, 'AcevaCompanionHost.exe');
});
after(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const run = (...args) => execFileSync(exe, args, { encoding: 'utf8' }).trim();

test('reduces any text to a plain program name: no path, address, title or marks', { skip }, () => {
  assert.equal(run('--plain', 'Microsoft Excel'), 'Microsoft Excel');
  assert.equal(run('--plain', '  Visual   Studio  Code  '), 'Visual Studio Code');
  assert.equal(run('--plain', "Notepad++ (64-bit)"), 'Notepad++ (64-bit)');
  assert.equal(run('--plain', 'C:\\Program Files\\App\\app.exe'), 'C Program Files App app.exe'); // slashes and colon become spaces
  assert.equal(run('--plain', 'Re: salary slip <someone@example.com>'), 'Re salary slip someone example.com');
  assert.equal(run('--plain', '***'), '(none)');
  assert.equal(run('--plain', '---Startup--'), 'Startup--');
  assert.equal(run('--plain', 'x'.repeat(80)).length, 60);
});

test('everything it can print is accepted by the extension (and so by the server): never a path or a title', { skip }, () => {
  for (const text of ['Microsoft Excel', 'C:\\Windows\\notepad.exe', 'Budget 2026.xlsx - Excel', 'Mail <a@b.c> "x"', 'Büro Manager 2']) {
    const out = run('--plain', text);
    assert.notEqual(appNameOf(out), null, `${text} -> ${out}`);
  }
});

test('names real programs by what they call themselves', { skip }, () => {
  assert.match(run('--name-of', String(process.pid)), /node/i); // this very test run
  assert.equal(run('--name-of', '4'), '(none)'); // the system process is not a program
  assert.equal(run('--name-of', '999999'), '(none)'); // a process that does not exist
});

test('speaks the browser protocol: hello, then the program in front, and stops when the pipe closes', { skip }, async () => {
  const child = spawn(exe, ['chrome-extension://abc/'], { stdio: ['pipe', 'pipe', 'ignore'] });
  const frames = [];
  let pending = Buffer.alloc(0);
  child.stdout.on('data', (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 4 && pending.length >= 4 + pending.readUInt32LE(0)) {
      const length = pending.readUInt32LE(0);
      frames.push(JSON.parse(pending.subarray(4, 4 + length).toString('utf8')));
      pending = pending.subarray(4 + length);
    }
  });
  const exited = new Promise((resolve) => child.on('exit', resolve));
  const start = Date.now();
  while (frames.length < 2 && Date.now() - start < 10_000) await new Promise((r) => setTimeout(r, 100));
  assert.equal(frames[0].type, 'hello');
  assert.equal(frames[1].type, 'app');
  assert.ok(frames[1].app === null || appNameOf(frames[1].app) !== null, JSON.stringify(frames[1]));
  // nothing but the type, the program name and (when there is one) the cleaned window title is ever sent
  assert.ok(Object.keys(frames[1]).every((k) => ['app', 'title', 'type'].includes(k)), JSON.stringify(frames[1]));
  if (frames[1].title !== undefined) {
    assert.ok(frames[1].title.length >= 1 && frames[1].title.length <= 150, frames[1].title);
    assert.doesNotMatch(frames[1].title, /@|https?:|[0-9]{8}|[\u0000-\u001f]/);
  }
  child.stdin.end(); // the browser closes the pipe
  const code = await Promise.race([exited, new Promise((r) => setTimeout(() => r('still running'), 5000))]);
  if (code === 'still running') child.kill();
  assert.equal(code, 0);
});

// ---------------------------------------------------------------------------------------------------- window titles

const report = (processName, name, title) => JSON.parse(run('--report', processName, name, title));

test('sends the title of a window cleaned: links, emails and long numbers hidden', { skip }, () => {
  assert.deepEqual(report('EXCEL', 'Microsoft Excel', 'Budget 2026.xlsx - Excel'), { type: 'app', app: 'Microsoft Excel', title: 'Budget 2026.xlsx - Excel' });
  assert.deepEqual(report('OUTLOOK', 'Microsoft Outlook', 'Re: salary slip - someone@example.com - 0300-1234567'), { type: 'app', app: 'Microsoft Outlook', title: 'Re: salary slip - [email] - [number]' });
  assert.deepEqual(report('notepad', 'Notepad', 'https://bank.example/login?token=abc'), { type: 'app', app: 'Notepad', title: '[link]' });
  assert.deepEqual(report('notepad', 'Notepad', 'x'.repeat(400)).title.length, 150);
  assert.deepEqual(report('notepad', 'Notepad', '   '), { type: 'app', app: 'Notepad' }); // nothing left: no title
});

test('never reads the title of a browser or a password manager', { skip }, () => {
  for (const [processName, name] of [['chrome', 'Google Chrome'], ['msedge', 'Microsoft Edge'], ['firefox', 'Mozilla Firefox'], ['brave', 'Brave Browser'], ['KeePassXC', 'KeePassXC'], ['1Password', '1Password'], ['Bitwarden', 'Bitwarden'], ['SomeTool', 'My Password Safe']]) {
    assert.deepEqual(report(processName, name, 'Inbox (3) - private mail'), { type: 'app', app: name }, name);
  }
  assert.ok(report('Code', 'Visual Studio Code', 'login.tsx - aceva').title); // an ordinary program keeps its title
  assert.ok(report('node', 'Knowledge Base Viewer', 'Article 7').title); // "edge" inside a longer word is not a browser
});

test('the "no-window-titles" file next to the helper switches every title off', { skip }, () => {
  const copy = mkdtempSync(join(tmpdir(), 'aceva-helper-off-'));
  try {
    execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Copy-Item '${exe}' '${copy}'`]);
    const off = join(copy, 'AcevaCompanionHost.exe');
    assert.ok(JSON.parse(execFileSync(off, ['--report', 'EXCEL', 'Microsoft Excel', 'Budget.xlsx'], { encoding: 'utf8' })).title);
    writeFileSync(join(copy, 'no-window-titles'), 'off');
    assert.deepEqual(JSON.parse(execFileSync(off, ['--report', 'EXCEL', 'Microsoft Excel', 'Budget.xlsx'], { encoding: 'utf8' })), { type: 'app', app: 'Microsoft Excel' });
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});

test('the helper and the server clean a title in exactly the same way', { skip }, () => {
  let contracts;
  try {
    contracts = createRequire(import.meta.url)('../../packages/contracts/dist/index.js');
  } catch {
    return; // the shared contract is not built: run "npm run build:contracts" first
  }
  const samples = [
    'Budget 2026.xlsx - Excel',
    'Re: salary slip - someone@example.com - Outlook',
    'Call 0300-1234567 about invoice',
    'Card 4111 1111 1111 1111 expires 12/28',
    'CNIC 42201-1234567-1',
    'Order 1234567 and 12 34',
    'Open https://bank.example/login?token=abc and www.example.com/x now',
    '  Notes today  ',
    'mail me: john.doe+tag@sub.example.org please',
    'File (1) [draft] - "quotes", semi;colon: ok',
    'a@b.co 99999999',
    '1 2 3 4 5 6 7 8 9',
    'Büro Rechnung 2026.xlsx - Excel',
    'x'.repeat(300),
  ];
  for (const raw of samples) {
    const fromHelper = report('EXCEL', 'Microsoft Excel', raw).title ?? null;
    assert.equal(fromHelper, contracts.usableWindowTitle('Microsoft Excel', raw), JSON.stringify(raw));
  }
});
