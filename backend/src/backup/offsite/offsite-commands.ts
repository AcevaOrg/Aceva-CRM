/**
 * The exact command lines of the off-site copy (Module 12). Pure: no process is started here.
 *
 *  - ssh and scp always get an ARGUMENT ARRAY (never a line for a shell on this computer). scp is told which ssh to use (-S), so it never
 *    starts another one of its own.
 *  - The gate script of docs/VPS-BACKUP-SETUP.md lets the backup key run exactly the commands below. Change a command here and the gate
 *    there changes with it (offsite-gate-guide.test.ts).
 *  - The second server's shell sees only the few fixed commands below, built only from the checked remote folder and from object names
 *    that this program made (letters, digits, ".", "_" and "-"). Every part is checked again here and single-quoted.
 *  - Every connection is non-interactive (BatchMode), accepts only the pinned host key (StrictHostKeyChecking with the configured
 *    known-hosts file, used as the global file too, so no other file can add trust), logs in with the configured key only, and ignores any
 *    ssh configuration file of the user (-F none), so no ProxyCommand, forwarding or local command can be added from outside.
 */
import type { OffsiteConfig } from './offsite-config';
import { remotePathProblem } from './offsite-config';

export const REMOTE_FOLDERS = ['db', 'files', 'manifest'] as const;
export type RemoteFolder = (typeof REMOTE_FOLDERS)[number];

/** The marker of a half-sent file (the same one the local folder uses: such a name is never listed or restored). */
export const REMOTE_PARTIAL = '.partial-';

const OBJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,220}$/;

export class OffsiteCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OffsiteCommandError';
  }
}

/** Throws unless the name is one this program may send: letters, digits, ".", "_" and "-", not starting with "-" or ".". */
export function assertObjectName(name: string): void {
  if (typeof name !== 'string' || !OBJECT_NAME.test(name) || name.includes('..')) throw new OffsiteCommandError('Refused a file name for the second server');
}

/** "db/aceva-db-....pgdump.enc" as its folder and name; only the three backup folders. */
export function splitObjectKey(key: string): { folder: RemoteFolder; name: string } {
  const parts = typeof key === 'string' ? key.split('/') : [];
  const [folder, name] = parts;
  if (parts.length !== 2 || !(REMOTE_FOLDERS as readonly string[]).includes(folder)) throw new OffsiteCommandError('Refused a backup object outside the backup folders');
  assertObjectName(name);
  if (name.includes(REMOTE_PARTIAL)) throw new OffsiteCommandError('Refused the name of a half-sent file');
  return { folder: folder as RemoteFolder, name };
}

/** The full path of an object on the second server. */
export function remoteObjectPath(root: string, key: string): string {
  const { folder, name } = splitObjectKey(key);
  return assertRemotePath(`${root}/${folder}/${name}`);
}

/** The temporary name a file is sent under, next to its final name. */
export function partialPath(finalPath: string, token: string): string {
  if (!/^[0-9a-f]{12}$/.test(token)) throw new OffsiteCommandError('Refused a temporary name');
  return assertRemotePath(`${finalPath}${REMOTE_PARTIAL}${token}`);
}

/** Every path that goes to the second server passes this: absolute, no "..", no shell character. */
export function assertRemotePath(path: string): string {
  // a partial name is longer than a folder may be: check the parts, not the length rule of the setting
  if (typeof path !== 'string' || path.length > 600 || !/^(\/[A-Za-z0-9._-]+)+$/.test(path) || path.split('/').some((part) => part === '.' || part === '..' || part.startsWith('-'))) {
    throw new OffsiteCommandError('Refused a path for the second server');
  }
  return path;
}

/** Single quotes around a checked path (defence in depth: a checked path has no quote or shell character at all). */
function quoted(path: string): string {
  return `'${assertRemotePath(path)}'`;
}

function checkedRoot(root: string): string {
  if (remotePathProblem(root) !== null) throw new OffsiteCommandError('Refused the folder of the second server');
  return root;
}

/** The fixed commands run on the second server (POSIX sh; GNU coreutils on Linux). */
export const remoteCommands = {
  /** The folder must exist and be writable; its three sub-folders are made when missing. */
  prepare(root: string): string {
    const base = checkedRoot(root);
    return `test -d ${quoted(base)} && test -w ${quoted(base)} && mkdir -p -- ${REMOTE_FOLDERS.map((folder) => quoted(`${base}/${folder}`)).join(' ')}`;
  },
  checkRoot(root: string): string {
    const base = checkedRoot(root);
    return `test -d ${quoted(base)} && test -w ${quoted(base)}`;
  },
  /** Prints "missing", or the SHA-256 line of what is there. */
  probe(path: string): string {
    return `if test -e ${quoted(path)} || test -L ${quoted(path)}; then sha256sum -- ${quoted(path)}; else echo missing; fi`;
  },
  hash(path: string): string {
    return `sha256sum -- ${quoted(path)}`;
  },
  /**
   * Gives a checked temporary file its final name. `ln` fails when the final name exists, so nothing is ever replaced. `-T` (GNU) takes the
   * final name as a file name even when a folder has that name: without it `ln` would put the file INSIDE the folder and report success.
   */
  commit(partial: string, final: string): string {
    return `ln -T -- ${quoted(partial)} ${quoted(final)} && rm -f -- ${quoted(partial)}`;
  },
  /** Removes exactly these files (never a wildcard, never a folder: `rm` without -r refuses a folder). */
  remove(paths: readonly string[]): string {
    if (paths.length === 0 || paths.length > 10) throw new OffsiteCommandError('Refused a removal list');
    return `rm -f -- ${paths.map(quoted).join(' ')}`;
  },
  freeSpace(root: string): string {
    return `df -Pk -- ${quoted(checkedRoot(root))}`;
  },
};

/** ssh's own option parser splits on spaces: a path is given in double quotes, with forward slashes (Windows accepts them). */
function optionPath(path: string): string {
  if (/["\r\n]/.test(path)) throw new OffsiteCommandError('Refused a local path');
  return `"${path.replace(/\\/g, '/')}"`;
}

/** The options both programs get. */
export function commonOptions(config: OffsiteConfig, connectTimeoutSec: number): string[] {
  const options = [
    'BatchMode=yes',
    'StrictHostKeyChecking=yes',
    `UserKnownHostsFile=${optionPath(config.knownHostsFile)}`,
    `GlobalKnownHostsFile=${optionPath(config.knownHostsFile)}`,
    'UpdateHostKeys=no',
    'VerifyHostKeyDNS=no',
    'IdentitiesOnly=yes',
    'IdentityAgent=none',
    'PreferredAuthentications=publickey',
    'PubkeyAuthentication=yes',
    'PasswordAuthentication=no',
    'KbdInteractiveAuthentication=no',
    'ForwardAgent=no',
    'ForwardX11=no',
    'ClearAllForwardings=yes',
    'PermitLocalCommand=no',
    'ProxyCommand=none',
    `ConnectTimeout=${Math.max(1, Math.floor(connectTimeoutSec))}`,
    'ConnectionAttempts=1',
    'ServerAliveInterval=15',
    'ServerAliveCountMax=4',
    'LogLevel=ERROR',
  ];
  return ['-F', 'none', ...options.flatMap((option) => ['-o', option]), '-i', config.keyFile];
}

/** `ssh [options] -- user@host "<one fixed command>"` as an argument array. No terminal, nothing read from this computer. */
export function sshArgs(config: OffsiteConfig, command: string, connectTimeoutSec: number): string[] {
  if (command.startsWith('-')) throw new OffsiteCommandError('Refused a command');
  return [...commonOptions(config, connectTimeoutSec), '-p', String(config.port), '-T', '-n', '--', `${config.user}@${config.host}`, command];
}

/**
 * `scp [options] -S <ssh> -- ./<file> user@host:<path>` as an argument array. `sshProgram` is the same ssh the other commands use: without
 * -S, scp starts the ssh it finds itself, not the configured one. The program is started in the file's own folder and the file is given
 * as "./name", so a drive letter or a colon can never be read as "another computer".
 */
export function scpArgs(config: OffsiteConfig, localName: string, remotePath: string, connectTimeoutSec: number, sshProgram: string): string[] {
  assertObjectName(localName);
  if (!sshProgram || sshProgram.startsWith('-')) throw new OffsiteCommandError('Refused an ssh program');
  const host = config.host.includes(':') ? `[${config.host}]` : config.host;
  return ['-q', '-B', ...commonOptions(config, connectTimeoutSec), '-P', String(config.port), '-S', sshProgram, '--', `./${localName}`, `${config.user}@${host}:${assertRemotePath(remotePath)}`];
}
