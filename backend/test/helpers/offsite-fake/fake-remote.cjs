/* A plain CommonJS program, run by Node: */
/* eslint-disable no-undef, @typescript-eslint/no-require-imports */
'use strict';
/**
 * The stand-in "second server" of the off-site tests: fake-ssh.cjs and fake-scp.cjs use it. No network. It keeps the server's files in a
 * folder on this computer, understands only the fixed commands the application may send, and checks the options of every call. The test
 * copies these files next to a fake-remote.json (which says where the folder is and how to misbehave) and sets BACKUP_OFFSITE_SSH_BIN
 * and BACKUP_OFFSITE_SCP_BIN to the copies. Every call is written to the log named there.
 */
const { appendFileSync, existsSync, linkSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { join, resolve, sep } = require('node:path');

const config = JSON.parse(readFileSync(join(__dirname, 'fake-remote.json'), 'utf8'));

function log(entry) {
  appendFileSync(config.log, `${JSON.stringify(entry)}\n`);
}

function fail(code, text) {
  process.stderr.write(`${text}\n`);
  process.exit(code);
}

/** A usage problem of the application: exit 98 so a test sees it as a failing command (and finds the line in the log). */
function refuse(why) {
  log({ refused: why });
  fail(98, `fake: ${why}`);
}

/** "-o X", "-i X", "-p X", "-P X", "-F X", "-S X" take a value; "-T -n -q -B" do not; "--" ends the options. */
function parse(args) {
  const options = [];
  const values = {};
  const flags = [];
  let i = 0;
  for (; i < args.length && args[i] !== '--'; i++) {
    const a = args[i];
    if (a === '-o') options.push(args[++i]);
    else if (['-i', '-p', '-P', '-F', '-S'].includes(a)) values[a] = args[++i];
    else if (['-T', '-n', '-q', '-B'].includes(a)) flags.push(a);
    else refuse(`unknown option ${a}`);
  }
  if (args[i] !== '--') refuse('no "--" before the server');
  return { options, values, flags, rest: args.slice(i + 1) };
}

function checkOptions(parsed, portFlag) {
  const hosts = `"${config.knownHostsFile.replace(/\\/g, '/')}"`;
  const wanted = ['BatchMode=yes', 'StrictHostKeyChecking=yes', `UserKnownHostsFile=${hosts}`, `GlobalKnownHostsFile=${hosts}`, 'IdentitiesOnly=yes', 'IdentityAgent=none', 'PasswordAuthentication=no', 'ProxyCommand=none', 'ForwardAgent=no'];
  for (const option of wanted) if (!parsed.options.includes(option)) refuse(`missing option ${option}`);
  if (!parsed.options.some((o) => /^ConnectTimeout=\d+$/.test(o))) refuse('no connect timeout');
  if (parsed.values['-F'] !== 'none') refuse('a configuration file could be read');
  if (parsed.values['-i'] !== config.keyFile) refuse('another key');
  if (parsed.values[portFlag] !== String(config.port)) refuse('another port');
}

/** Failures before anything happens, with the kind of text the real client prints (key path, fingerprints and the key itself included). */
function connect(mode) {
  const keyContent = existsSync(config.keyFile) ? readFileSync(config.keyFile, 'utf8') : '';
  if (mode === 'refused') fail(255, `ssh: connect to host ${config.host} port ${config.port}: Connection refused`);
  if (mode === 'hostkey') {
    fail(255, `@@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@@\nThe fingerprint for the ED25519 key sent by the remote host is\nSHA256:${config.fingerprint}.\nOffending ED25519 key in ${config.knownHostsFile}:1\n${readFileSync(config.knownHostsFile, 'utf8')}Host key verification failed.`);
  }
  if (mode === 'auth') fail(255, `Offering public key: ${config.keyFile} ED25519 SHA256:${config.fingerprint}\n${config.user}@${config.host}: Permission denied (publickey).`);
  if (mode === 'keyfile') fail(255, `Load key "${config.keyFile}": invalid format\n${keyContent}\n${config.user}@${config.host}: Permission denied (publickey).`);
  if (mode === 'hang') {
    writeFileSync(config.pidFile, String(process.pid));
    setInterval(() => {}, 1000);
    setTimeout(() => process.exit(1), 60_000);
    return false;
  }
  return true;
}

/** The file of a remote path inside the folder that stands for the server's disk. */
function onDisk(remotePath) {
  if (!remotePath.startsWith('/') || remotePath.includes('..')) refuse('a bad remote path');
  const full = resolve(config.remoteDir, `.${remotePath}`);
  if (!full.startsWith(resolve(config.remoteDir) + sep)) refuse('a path outside the server');
  return full;
}

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const isDir = (path) => existsSync(path) && statSync(path).isDirectory();

/** Only the fixed commands of the application; each quoted path is one it may send. Anything else is refused. */
function runCommand(command) {
  const q = "'([^'\\\\]*)'";
  const match = (pattern) => new RegExp(`^${pattern}$`).exec(command);
  let m;
  if ((m = match(`test -d ${q} && test -w '\\1' && mkdir -p -- ((?:'[^']*' ?)+)`))) {
    if (!isDir(onDisk(m[1]))) process.exit(1);
    for (const folder of m[2].match(/'[^']*'/g)) mkdirSync(onDisk(folder.slice(1, -1)), { recursive: true });
    return;
  }
  if ((m = match(`test -d ${q} && test -w '\\1'`))) process.exit(isDir(onDisk(m[1])) ? 0 : 1);
  if ((m = match(`if test -e ${q} \\|\\| test -L '\\1'; then sha256sum -- '\\1'; else echo missing; fi`))) {
    const file = onDisk(m[1]);
    process.stdout.write(existsSync(file) ? `${sha256(file)}  ${m[1]}\n` : 'missing\n');
    return;
  }
  if ((m = match(`sha256sum -- ${q}`))) {
    const file = onDisk(m[1]);
    if (!existsSync(file)) fail(1, `sha256sum: ${m[1]}: No such file or directory`);
    process.stdout.write(`${sha256(file)}  ${m[1]}\n`);
    return;
  }
  // "-T": the final name is a file name even when a folder has that name, so anything already there makes it fail
  if ((m = match(`ln -T -- ${q} ${q} && rm -f -- '\\1'`))) {
    const final = onDisk(m[2]);
    if (existsSync(final)) fail(1, `ln: failed to create hard link '${m[2]}': File exists`);
    linkSync(onDisk(m[1]), final);
    unlinkSync(onDisk(m[1]));
    return;
  }
  if ((m = match(`rm -f -- ((?:'[^'\\\\]*' ?)+)`))) {
    const paths = m[1].match(/'[^']*'/g).map((p) => p.slice(1, -1));
    if (config.failRemove && paths.some((p) => !p.includes('.partial-'))) fail(1, `rm: cannot remove '${paths[0]}': Permission denied`);
    for (const path of paths) {
      if (/[*?[]/.test(path)) refuse('a wildcard in a removal');
      const file = onDisk(path);
      if (isDir(file)) fail(1, `rm: cannot remove '${path}': Is a directory`);
      if (existsSync(file)) unlinkSync(file);
    }
    return;
  }
  if (match(`df -Pk -- ${q}`)) {
    process.stdout.write('Filesystem     1024-blocks    Used Available Capacity Mounted on\n/dev/sda1       100000000  100000  99900000       1% /\n');
    return;
  }
  refuse(`unknown command: ${command}`);
}

module.exports = { config, log, fail, refuse, parse, checkOptions, connect, runCommand, onDisk };
