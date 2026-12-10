/* eslint-disable no-undef, @typescript-eslint/no-require-imports */
'use strict';
/** The stand-in ssh of the off-site tests (see fake-remote.cjs). Run by Node; it never opens a network connection. */
const remote = require('./fake-remote.cjs');

const args = process.argv.slice(2);
remote.log({ program: 'ssh', args });
const parsed = remote.parse(args);
remote.checkOptions(parsed, '-p');
if (!parsed.flags.includes('-T') || !parsed.flags.includes('-n')) remote.refuse('ssh must not take a terminal or standard input');
const [destination, command, ...extra] = parsed.rest;
if (destination !== `${remote.config.user}@${remote.config.host}` || command === undefined || extra.length > 0) remote.refuse('wrong destination or more than one command');
if (remote.connect(remote.config.ssh)) remote.runCommand(command);
