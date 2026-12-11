/**
 * What went wrong with the off-site copy, in fixed words (Module 12). Pure.
 *
 * What is stored, shown on the Backups screen, audited, sent in a notice or logged is ALWAYS one of the sentences below: never a line
 * printed by ssh or scp (it can name the key file, a host key fingerprint or the address), never a path, never a secret. The text ssh
 * printed is only used here to choose the sentence; the check command may show it, after `scrubRemoteText`.
 */
import type { OffsiteConfig } from './offsite-config';

export const OFFSITE_REASONS = {
  program_missing: 'The ssh or scp program was not found on this server (see BACKUP_OFFSITE_SSH_BIN and BACKUP_OFFSITE_SCP_BIN)',
  program_failed: 'The ssh or scp program could not be started',
  timeout: 'The second server did not finish in time, so the transfer was stopped',
  connect: 'Could not connect to the second server (it is unreachable, refused the connection, or its name was not found)',
  host_key: "The second server's host key does not match the pinned one, so nothing was sent",
  auth: 'The second server did not accept the login key',
  key_file: 'The login key file could not be used (missing, damaged, protected by a passphrase, or open to other users of this computer)',
  remote_folder: 'The backup folder on the second server does not exist or cannot be written',
  disk_full: "The second server's disk is full",
  remote_write: 'The file could not be written on the second server (its disk may be full)',
  remote_command: 'A command on the second server failed',
  checksum: 'The copy on the second server did not match the checksum of the local copy, so it was removed',
  exists_different: 'A different file with the same name is already on the second server; it is never replaced',
  local_missing: 'The local copy of this backup could not be read',
  local_damaged: 'The local copy no longer matches its recorded checksum, so it was not sent',
  not_encrypted: 'A local file is not an encrypted backup file, so it was not sent',
  manifest_invalid: 'The local manifest does not match this backup, so it was not sent',
  unexpected: 'The off-site copy failed for an unexpected reason (see the server log)',
} as const;

export type OffsiteProblemCode = keyof typeof OFFSITE_REASONS;

/** Problems that mean "the server cannot be reached or used at all": trying another run right away would fail the same way. */
export const CONNECTION_PROBLEMS: ReadonlySet<OffsiteProblemCode> = new Set<OffsiteProblemCode>(['program_missing', 'program_failed', 'timeout', 'connect', 'host_key', 'auth', 'key_file']);

/**
 * The connection problems after which nothing at all can be done on the second server, so even the removals of old copies are not tried.
 * A timeout is not one of them: the server was reached, and a file that is too big or a line that is too slow must not also stop the
 * removals (the disk there would only fill up).
 */
export const UNREACHABLE_PROBLEMS: ReadonlySet<OffsiteProblemCode> = new Set<OffsiteProblemCode>([...CONNECTION_PROBLEMS].filter((code) => code !== 'timeout'));

export class OffsiteError extends Error {
  constructor(
    readonly code: OffsiteProblemCode,
    /** What the program printed, kept only for the check command (which scrubs it before showing it). Never stored or logged. */
    readonly remoteText: string = '',
  ) {
    super(OFFSITE_REASONS[code]);
    this.name = 'OffsiteError';
  }

  get connectionProblem(): boolean {
    return CONNECTION_PROBLEMS.has(this.code);
  }
}

/** What step was running when ssh or scp failed (it decides what a plain "No such file" means). */
export type OffsiteStep = 'prepare' | 'probe' | 'upload' | 'verify' | 'commit' | 'remove' | 'check';

export interface FailedRun {
  code: number | null;
  stderr: string;
  timedOut: boolean;
  startError: string | null;
}

/** The first rule that matches wins; the order matters (a refused login also says "Permission denied" and "Connection closed"). */
const RULES: ReadonlyArray<readonly [OffsiteProblemCode, RegExp]> = [
  ['host_key', /host key verification failed|remote host identification has changed|no \S+ host key is known|host key for .* has changed|offending (\S+ )?key/i],
  ['key_file', /unprotected private key file|bad permissions|permissions for .* are too open|load key |identity file .* not accessible|no such identity|invalid format|incorrect passphrase/i],
  ['auth', /permission denied \((publickey|password|keyboard-interactive|hostbased|gssapi)[^)]*\)|too many authentication failures|no more authentication methods/i],
  ['connect', /ssh: connect to host|could not resolve hostname|connection refused|connection timed out|operation timed out|no route to host|network is unreachable|connection reset|kex_exchange_identification|banner exchange|connection to \S+ port \d+ timed out|broken pipe|connection closed by (remote host|\S+ port)/i],
  ['disk_full', /no space left on device|disk quota exceeded/i],
  ['remote_write', /write remote .*failure|remote write .*failed|failed to upload/i],
];

/** The problem behind a failed ssh or scp call. */
export function classifyRemoteFailure(run: FailedRun, step: OffsiteStep): OffsiteError {
  if (run.startError !== null) return new OffsiteError(run.startError === 'ENOENT' ? 'program_missing' : 'program_failed');
  if (run.timedOut) return new OffsiteError('timeout', run.stderr);
  for (const [code, pattern] of RULES) if (pattern.test(run.stderr)) return new OffsiteError(code, run.stderr);
  if (/connection closed/i.test(run.stderr) || run.code === 255) return new OffsiteError('connect', run.stderr);
  if ((step === 'prepare' || step === 'check' || step === 'upload') && (run.stderr === '' || /no such file or directory|permission denied|read-only file system|not a directory/i.test(run.stderr))) {
    return new OffsiteError('remote_folder', run.stderr);
  }
  return new OffsiteError('remote_command', run.stderr);
}

/**
 * The text ssh or scp printed, made safe to show to the person who runs the check command: no path or name of the key or known-hosts
 * file, no host key fingerprint, no long encoded blob; only the last three lines, at most 400 characters.
 */
export function scrubRemoteText(text: string, config: Pick<OffsiteConfig, 'keyFile' | 'knownHostsFile'>): string {
  let out = text;
  for (const path of [config.keyFile, config.knownHostsFile]) {
    for (const form of [path, path.replace(/\\/g, '/'), path.replace(/\//g, '\\')]) out = out.split(form).join('<file>');
    const name = path.split(/[\\/]/).pop();
    if (name && name.length > 3) out = out.split(name).join('<file>');
  }
  out = out
    .replace(/-----BEGIN [^-]*-----[\s\S]*?(-----END [^-]*-----|$)/g, '<key>')
    .replace(/\b(SHA256|SHA1|MD5):[A-Za-z0-9+/=:]+/g, '$1:<fingerprint>')
    .replace(/\b([0-9a-f]{2}:){15,}[0-9a-f]{2}\b/gi, '<fingerprint>')
    .replace(/[A-Za-z0-9+/]{32,}={0,2}/g, '<long text>');
  const lines = out
    .split(/\r?\n/)
    // control characters are dropped, so nothing the other side printed can move the cursor or hide a line
    .map((line) => Array.from(line).filter((char) => (char.codePointAt(0) ?? 0) >= 0x20 && (char.codePointAt(0) ?? 0) !== 0x7f).join('').trim())
    .filter((line) => line !== '');
  const tail = lines.slice(-3).join(' | ');
  return tail.length > 400 ? `${tail.slice(0, 397)}...` : tail;
}
