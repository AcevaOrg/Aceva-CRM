/**
 * The settings of the off-site backup copy (Module 12): which second server, which user, which folder and which login key. Pure: values
 * go in, problems come out (a file is only looked at through the `isFile` function the caller gives).
 *
 * Every value that can reach a command line, or the shell of the second server, must match a strict pattern: nothing that starts with "-"
 * (it could be read as an option), no space, no quote, no shell character, and the remote folder is an absolute POSIX path. So a typing
 * mistake or a hostile value stops the server at start-up with a clear message instead of ever being run.
 */
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { isAbsolute } from 'node:path';

/** The five settings that switch the off-site copy on. All of them or none. */
export const OFFSITE_REQUIRED = [
  'BACKUP_OFFSITE_SSH_HOST',
  'BACKUP_OFFSITE_SSH_USER',
  'BACKUP_OFFSITE_SSH_PATH',
  'BACKUP_OFFSITE_SSH_KEY_FILE',
  'BACKUP_OFFSITE_SSH_KNOWN_HOSTS_FILE',
] as const;
export const DEFAULT_SSH_PORT = 22;
const MAX_REMOTE_PATH_CHARS = 200;
const MAX_LOCAL_PATH_CHARS = 400;

/** The part of the environment this feature reads (the names are the environment variable names). */
export interface OffsiteSettings {
  BACKUP_OFFSITE_SSH_HOST?: string;
  BACKUP_OFFSITE_SSH_PORT?: number;
  BACKUP_OFFSITE_SSH_USER?: string;
  BACKUP_OFFSITE_SSH_PATH?: string;
  BACKUP_OFFSITE_SSH_KEY_FILE?: string;
  BACKUP_OFFSITE_SSH_KNOWN_HOSTS_FILE?: string;
  BACKUP_OFFSITE_SSH_BIN?: string;
  BACKUP_OFFSITE_SCP_BIN?: string;
}

export interface OffsiteConfig {
  host: string;
  port: number;
  user: string;
  /** The folder on the second server (absolute, POSIX). The copy goes into its db/, files/ and manifest/ folders. */
  path: string;
  /** The private key file on this computer. Its content is never read by the program. */
  keyFile: string;
  /** The file that pins the second server's host key. */
  knownHostsFile: string;
  /** Program paths when given; otherwise the OpenSSH client of the system is used. */
  sshBin: string | null;
  scpBin: string | null;
}

export interface OffsiteProblem {
  /** The environment variable the problem is about. */
  name: string;
  /** Plain words; never a value of a setting and never anything of a key file. */
  message: string;
}

// ---------- one rule per kind of value ----------

const HOST_NAME = /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

/** True for an address or name of this computer: a copy there is not off-site. */
function isThisComputer(host: string): boolean {
  const lower = host.toLowerCase();
  if (lower === 'localhost' || lower === 'localhost.localdomain' || lower === 'ip6-localhost' || lower.endsWith('.localhost')) return true;
  if (isIP(lower) === 4) return lower.startsWith('127.') || lower === '0.0.0.0';
  if (isIP(lower) === 6) return /^[0:]+1?$/.test(lower) || lower.startsWith('::ffff:127.') || lower.startsWith('::ffff:7f');
  return false;
}

/** Why a host is refused, or null. A host name, an IPv4 address or an IPv6 address (without brackets and without a zone). */
export function hostProblem(value: string): string | null {
  const shape = 'must be a host name or an IP address (letters, digits, dots and dashes; or an IPv6 address without brackets), not starting with a dash';
  if (value.length === 0 || value.length > 253 || value.startsWith('-')) return shape;
  if (value.includes(':')) {
    if (isIP(value) !== 6 || !/^[0-9A-Fa-f:.]+$/.test(value)) return shape;
  } else {
    if (!HOST_NAME.test(value)) return shape;
    if (/^[0-9.]+$/.test(value) && isIP(value) !== 4) return 'looks like an IP address but is not a valid one';
  }
  return isThisComputer(value) ? 'points at this computer: a copy kept here is not off-site. Use the address of the second server' : null;
}

/** Why a user name is refused, or null. A Linux user name; never root. */
export function userProblem(value: string): string | null {
  if (!/^[A-Za-z_][A-Za-z0-9_-]{0,31}$/.test(value)) return 'must be a Linux user name: letters, digits, "_" and "-", starting with a letter or "_" (at most 32)';
  if (value.toLowerCase() === 'root') return 'must not be root: create a separate user without sudo for the backups (docs/VPS-BACKUP-SETUP.md)';
  return null;
}

/** Why a folder on the second server is refused, or null. Absolute, POSIX, no ".." and nothing a shell could read. */
export function remotePathProblem(value: string): string | null {
  const shape = 'must be a full Linux folder path such as /srv/aceva-backups: starts with "/", parts of letters, digits, ".", "_" and "-", no spaces, no trailing "/"';
  if (value.length > MAX_REMOTE_PATH_CHARS) return `is longer than ${MAX_REMOTE_PATH_CHARS} characters`;
  if (!/^(\/[A-Za-z0-9._-]+)+$/.test(value)) return shape;
  for (const part of value.slice(1).split('/')) {
    if (part === '.' || part === '..') return 'must not contain "." or ".." parts';
    if (part.startsWith('-')) return 'must not have a part that starts with a dash';
  }
  return null;
}

/** A control character (C0, DEL, C1) or a line or paragraph separator. */
function hasControlCharacter(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) return true;
  }
  return false;
}

/**
 * Why a file path on this computer is refused, or null. Absolute; spaces are fine (the programs get each path as one argument), but no
 * quote, "%", "$", backtick or wildcard, because ssh itself expands or splits those inside its options.
 */
export function localPathProblem(value: string): string | null {
  if (value.length > MAX_LOCAL_PATH_CHARS) return `is longer than ${MAX_LOCAL_PATH_CHARS} characters`;
  if (value.startsWith('-') || !isAbsolute(value)) return 'must be a full path (for example C:/Users/you/.ssh/aceva_backup_ed25519)';
  if (hasControlCharacter(value) || /["'%$`*?<>|]/.test(value)) return 'must not contain quotes, "%", "$", backticks, wildcards or control characters';
  return null;
}

// ---------- all of them together ----------

const given = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/** True when at least one of the five required settings is filled (the person meant to switch the off-site copy on). */
export function offsiteRequested(settings: OffsiteSettings): boolean {
  return OFFSITE_REQUIRED.some((name) => given(settings[name]));
}

/**
 * Everything that is wrong with the off-site settings; empty when they are all right or when the off-site copy is not set up at all.
 * `isFile` (when given) says whether a local path is a readable file; the key file and the known-hosts file must exist.
 */
export function offsiteSettingsProblems(settings: OffsiteSettings, isFile?: (path: string) => boolean): OffsiteProblem[] {
  const problems: OffsiteProblem[] = [];
  const add = (name: string, message: string | null): void => {
    if (message !== null) problems.push({ name, message: `${name} ${message}` });
  };

  const port = settings.BACKUP_OFFSITE_SSH_PORT;
  if (port !== undefined && !(Number.isInteger(port) && port >= 1 && port <= 65535)) add('BACKUP_OFFSITE_SSH_PORT', 'must be a port number from 1 to 65535');
  for (const name of ['BACKUP_OFFSITE_SSH_BIN', 'BACKUP_OFFSITE_SCP_BIN'] as const) {
    const value = settings[name];
    if (given(value)) add(name, localPathProblem(value));
  }
  if (!offsiteRequested(settings)) return problems;

  const missing = OFFSITE_REQUIRED.filter((name) => !given(settings[name]));
  if (missing.length > 0) {
    problems.push({
      name: missing[0],
      message: `The off-site backup copy is only partly set up. Missing: ${missing.join(', ')}. Fill in all five (${OFFSITE_REQUIRED.join(', ')}) or leave all five empty (the off-site copy is then off)`,
    });
    return problems;
  }

  add('BACKUP_OFFSITE_SSH_HOST', hostProblem(settings.BACKUP_OFFSITE_SSH_HOST!));
  add('BACKUP_OFFSITE_SSH_USER', userProblem(settings.BACKUP_OFFSITE_SSH_USER!));
  add('BACKUP_OFFSITE_SSH_PATH', remotePathProblem(settings.BACKUP_OFFSITE_SSH_PATH!));
  for (const name of ['BACKUP_OFFSITE_SSH_KEY_FILE', 'BACKUP_OFFSITE_SSH_KNOWN_HOSTS_FILE'] as const) {
    const value = settings[name]!;
    const problem = localPathProblem(value);
    if (problem !== null) add(name, problem);
    else if (name === 'BACKUP_OFFSITE_SSH_KEY_FILE' && value.toLowerCase().endsWith('.pub')) add(name, 'points at the PUBLIC key (".pub"). Give the private key file, the one without ".pub"');
    else if (isFile && !isFile(value)) add(name, 'does not point at a file that exists (check the path; the program never shows what is in the file)');
  }
  return problems;
}

/**
 * The off-site configuration, or null when the off-site copy is not set up. Throws for settings that are not right (the server checks
 * them at start-up, so this is only a second line of defence for a configuration built another way).
 */
export function readOffsiteConfig(settings: OffsiteSettings): OffsiteConfig | null {
  if (!offsiteRequested(settings)) return null;
  const problems = offsiteSettingsProblems(settings);
  if (problems.length > 0) throw new Error(`The off-site backup settings are not valid: ${problems.map((p) => p.message).join('; ')}`);
  return {
    host: settings.BACKUP_OFFSITE_SSH_HOST!,
    port: settings.BACKUP_OFFSITE_SSH_PORT ?? DEFAULT_SSH_PORT,
    user: settings.BACKUP_OFFSITE_SSH_USER!,
    path: settings.BACKUP_OFFSITE_SSH_PATH!,
    keyFile: settings.BACKUP_OFFSITE_SSH_KEY_FILE!,
    knownHostsFile: settings.BACKUP_OFFSITE_SSH_KNOWN_HOSTS_FILE!,
    sshBin: settings.BACKUP_OFFSITE_SSH_BIN || null,
    scpBin: settings.BACKUP_OFFSITE_SCP_BIN || null,
  };
}

/** The settings as they are written in an environment (a blank value means "not set"). Used by the check command, which reads .env alone. */
export function offsiteSettingsFrom(source: Readonly<Record<string, string | undefined>>): OffsiteSettings {
  const text = (name: keyof OffsiteSettings): string | undefined => {
    const value = source[name];
    return value === undefined || value.trim() === '' ? undefined : value;
  };
  const port = text('BACKUP_OFFSITE_SSH_PORT');
  return {
    BACKUP_OFFSITE_SSH_HOST: text('BACKUP_OFFSITE_SSH_HOST'),
    BACKUP_OFFSITE_SSH_PORT: port === undefined ? DEFAULT_SSH_PORT : /^\s*\d{1,5}\s*$/.test(port) ? Number(port) : Number.NaN,
    BACKUP_OFFSITE_SSH_USER: text('BACKUP_OFFSITE_SSH_USER'),
    BACKUP_OFFSITE_SSH_PATH: text('BACKUP_OFFSITE_SSH_PATH'),
    BACKUP_OFFSITE_SSH_KEY_FILE: text('BACKUP_OFFSITE_SSH_KEY_FILE'),
    BACKUP_OFFSITE_SSH_KNOWN_HOSTS_FILE: text('BACKUP_OFFSITE_SSH_KNOWN_HOSTS_FILE'),
    BACKUP_OFFSITE_SSH_BIN: text('BACKUP_OFFSITE_SSH_BIN'),
    BACKUP_OFFSITE_SCP_BIN: text('BACKUP_OFFSITE_SCP_BIN'),
  };
}

/** The pinned host keys of a known-hosts file, without what does not change which server is trusted: comments, blank lines, spacing, order. */
function pinnedKeys(knownHosts: string): string {
  return knownHosts
    .split('\n')
    .map((line) => line.trim().replace(/\s+/g, ' '))
    .filter((line) => line !== '' && !line.startsWith('#'))
    .sort()
    .join('\n');
}

/**
 * A fingerprint of where the copies go (16 hexadecimal characters of the server, port, user, folder and the PINNED HOST KEYS, given as the
 * content of the known-hosts file). Stored with every off-site record, so a copy only counts for the server it was really sent to: after
 * the destination is changed, or a new host key is pinned (the server was reinstalled, so what was "verified" there may be gone), the
 * recent copies are checked and, where missing, sent again.
 */
export function destinationId(config: Pick<OffsiteConfig, 'host' | 'port' | 'user' | 'path'>, knownHosts: string): string {
  const pinned = createHash('sha256').update(pinnedKeys(knownHosts)).digest('hex');
  return createHash('sha256').update(['aceva-offsite-v2', config.host.toLowerCase(), String(config.port), config.user, config.path, pinned].join('\n')).digest('hex').slice(0, 16);
}
