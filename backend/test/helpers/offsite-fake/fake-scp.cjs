/* eslint-disable no-undef, @typescript-eslint/no-require-imports */
'use strict';
/** The stand-in scp of the off-site tests (see fake-remote.cjs). Run by Node; it never opens a network connection. */
const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const { dirname, join, resolve } = require('node:path');
const remote = require('./fake-remote.cjs');

const args = process.argv.slice(2);
remote.log({ program: 'scp', args, cwd: process.cwd() });
const parsed = remote.parse(args);
remote.checkOptions(parsed, '-P');
// scp must be told to use the configured ssh (here the stand-in next to this file), never left to find one of its own
if (!parsed.values['-S'] || resolve(parsed.values['-S']).toLowerCase() !== join(__dirname, 'fake-ssh.cjs').toLowerCase()) remote.refuse('scp was not given the configured ssh');
const [local, target, ...extra] = parsed.rest;
if (extra.length > 0 || !/^\.\/[A-Za-z0-9._-]+$/.test(local ?? '')) remote.refuse('the local file must be "./name"');
const prefix = `${remote.config.user}@${remote.config.host}:`;
if (!target || !target.startsWith(prefix)) remote.refuse('wrong destination');
const path = target.slice(prefix.length);
// the application must never send straight to a final name (a real scp would replace what is there)
if (!/\.partial-[0-9a-f]{12}$/.test(path)) remote.refuse('a file sent straight to a final name');
const mode = remote.config.scp;
// a slow link: wait before the file arrives
if (remote.config.delayMs > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, remote.config.delayMs);
if (remote.connect(mode === 'corrupt' || mode === 'diskfull' ? 'ok' : mode)) {
  const bytes = readFileSync(join(process.cwd(), local));
  const file = remote.onDisk(path);
  if (!existsSync(dirname(file))) remote.fail(1, `scp: dest open "${path}": No such file or directory`);
  if (mode === 'diskfull') {
    writeFileSync(file, bytes.subarray(0, Math.floor(bytes.length / 2)));
    remote.fail(1, `scp: write remote "${path}": Failure`);
  }
  if (mode === 'corrupt') bytes[bytes.length - 1] ^= 0xff;
  writeFileSync(file, bytes);
}
