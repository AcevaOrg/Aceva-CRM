import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../config/env';
import {
  OFFSITE_REQUIRED,
  destinationId,
  hostProblem,
  localPathProblem,
  offsiteSettingsFrom,
  offsiteSettingsProblems,
  readOffsiteConfig,
  remotePathProblem,
  userProblem,
  type OffsiteSettings,
} from './offsite-config';

const GOOD: OffsiteSettings = {
  BACKUP_OFFSITE_SSH_HOST: '203.0.113.10',
  BACKUP_OFFSITE_SSH_PORT: 22,
  BACKUP_OFFSITE_SSH_USER: 'acevabackup',
  BACKUP_OFFSITE_SSH_PATH: '/srv/aceva-backups',
  BACKUP_OFFSITE_SSH_KEY_FILE: process.platform === 'win32' ? 'C:/Users/me/.ssh/aceva_backup_ed25519' : '/home/me/.ssh/aceva_backup_ed25519',
  BACKUP_OFFSITE_SSH_KNOWN_HOSTS_FILE: process.platform === 'win32' ? 'C:/Users/me/.ssh/aceva_backup_known_hosts' : '/home/me/.ssh/aceva_backup_known_hosts',
};

/** Things somebody could try to smuggle into a command line or a shell. */
const HOSTILE = [
  '-oProxyCommand=calc.exe',
  '-l',
  'a b',
  "a'b",
  'a"b',
  'a;rm -rf /',
  'a$(id)',
  'a`id`',
  'a\nb',
  'a\rb',
  'a\tb',
  'a|b',
  'a&b',
  'a>b',
  'a<b',
  'a*',
  'a?',
  'a\\b',
  'a(b)',
  'a{b}',
  'a#b',
  'a!b',
  'a%h',
  'user@host',
  'host:22',
  'ünicode.example',
  'a\u0000b',
  'a\u2028b',
];

describe('the host of the second server', () => {
  it('accepts names, IPv4 and IPv6 addresses', () => {
    for (const host of ['203.0.113.10', 'backup.example.com', 'my-vps', 'VPS1.Example.org', '2001:db8::7', 'fd00::1234:5678']) expect(hostProblem(host), host).toBeNull();
  });
  it('refuses options, spaces, quotes, shell characters, line breaks, ports and user names', () => {
    for (const host of [...HOSTILE, '', 'a'.repeat(254), '.example.com', 'example..com', 'example.com.', '[2001:db8::7]', '2001:db8::7%eth0', 'not:an:address:zz', '999.1.1.1', '1.2.3', '../etc']) {
      expect(hostProblem(host), JSON.stringify(host)).not.toBeNull();
    }
  });
  it('refuses this computer: a copy there is not off-site', () => {
    for (const host of ['localhost', 'LOCALHOST', 'localhost.localdomain', 'db.localhost', '127.0.0.1', '127.1.2.3', '0.0.0.0', '::1', '::', '::ffff:127.0.0.1']) {
      expect(hostProblem(host), host).toMatch(/this computer|not off-site/);
    }
  });
});

describe('the user on the second server', () => {
  it('accepts an ordinary Linux user name', () => {
    for (const user of ['acevabackup', 'aceva_backup', 'backup-1', '_svc', 'Backup2']) expect(userProblem(user), user).toBeNull();
  });
  it('refuses root, options and anything a shell could read', () => {
    for (const user of ['root', 'ROOT', ...HOSTILE, '1abc', 'a.b', 'a'.repeat(33), '']) expect(userProblem(user), JSON.stringify(user)).not.toBeNull();
  });
});

describe('the folder on the second server', () => {
  it('accepts an absolute POSIX path of plain parts', () => {
    for (const path of ['/srv/aceva-backups', '/home/acevabackup/backups', '/backups', '/srv/.hidden/x_1.2']) expect(remotePathProblem(path), path).toBeNull();
  });
  it('refuses relative paths, "..", ".", spaces, quotes, shell characters, options and a trailing or double slash', () => {
    const paths = ['relative/path', '~/backups', './x', '/', '', '/srv/', '//srv', '/srv//x', '/srv/../etc', '/srv/..', '/..', '/srv/./x', '/srv/a b', "/srv/a'b", '/srv/a"b', '/srv/a;b', '/srv/$(id)', '/srv/`id`', '/srv/a\nb', '/srv/*', '/srv/a|b', '/srv/a&b', '/srv/-rf', '-/srv', 'C:\\backups', '/srv/a\\b', `/${'a'.repeat(200)}`];
    for (const path of paths) expect(remotePathProblem(path), JSON.stringify(path)).not.toBeNull();
  });
});

describe('local file paths', () => {
  it('accepts full paths, with spaces', () => {
    for (const path of ['/home/me/.ssh/key', ...(process.platform === 'win32' ? ['C:/Users/John Smith/.ssh/aceva_backup', 'D:\\keys\\aceva'] : [])]) expect(localPathProblem(path), path).toBeNull();
  });
  it('refuses relative paths, options and characters ssh would expand or split', () => {
    for (const path of ['key', '.ssh/key', '~/key', '-oProxyCommand=x', '/k"ey', "/k'ey", '/k%h', '/k${HOME}', '/k`id`', '/k*', '/k?', '/k\ney', `/${'a'.repeat(401)}`]) {
      expect(localPathProblem(path), JSON.stringify(path)).not.toBeNull();
    }
  });
});

describe('the settings together', () => {
  it('nothing set: the off-site copy is off (a port or program path alone does not switch it on)', () => {
    expect(offsiteSettingsProblems({})).toEqual([]);
    expect(offsiteSettingsProblems({ BACKUP_OFFSITE_SSH_PORT: 22 })).toEqual([]);
    expect(readOffsiteConfig({ BACKUP_OFFSITE_SSH_PORT: 2222 })).toBeNull();
  });

  it('a complete good set gives the configuration, port 22 by default', () => {
    expect(offsiteSettingsProblems(GOOD)).toEqual([]);
    expect(readOffsiteConfig({ ...GOOD, BACKUP_OFFSITE_SSH_PORT: undefined })).toMatchObject({ host: '203.0.113.10', port: 22, user: 'acevabackup', path: '/srv/aceva-backups', sshBin: null, scpBin: null });
  });

  it('each missing one of the five is named, and the message says how to fix it', () => {
    for (const name of OFFSITE_REQUIRED) {
      const problems = offsiteSettingsProblems({ ...GOOD, [name]: undefined });
      expect(problems).toHaveLength(1);
      expect(problems[0].message).toContain(`Missing: ${name}.`);
      expect(problems[0].message).toMatch(/partly set up.*Fill in all five/);
    }
    expect(offsiteSettingsProblems({ BACKUP_OFFSITE_SSH_HOST: 'x.example.com' })[0].message).toContain('BACKUP_OFFSITE_SSH_USER, BACKUP_OFFSITE_SSH_PATH');
  });

  it('every invalid value is reported by its name, and no message repeats the value', () => {
    const bad: OffsiteSettings = {
      BACKUP_OFFSITE_SSH_HOST: '-oProxyCommand=EVILVALUE',
      BACKUP_OFFSITE_SSH_PORT: 70000,
      BACKUP_OFFSITE_SSH_USER: 'EVILVALUE;id',
      BACKUP_OFFSITE_SSH_PATH: '/srv/../EVILVALUE',
      BACKUP_OFFSITE_SSH_KEY_FILE: 'EVILVALUE',
      BACKUP_OFFSITE_SSH_KNOWN_HOSTS_FILE: '/x/%EVILVALUE',
      BACKUP_OFFSITE_SSH_BIN: 'ssh',
      BACKUP_OFFSITE_SCP_BIN: '/usr/bin/"scp"',
    };
    const problems = offsiteSettingsProblems(bad);
    expect(problems.map((p) => p.name).sort()).toEqual(Object.keys(bad).sort());
    for (const p of problems) {
      expect(p.message.startsWith(p.name)).toBe(true);
      expect(p.message).not.toContain('EVILVALUE');
    }
    expect(() => readOffsiteConfig(bad)).toThrow(/not valid/);
  });

  it('the key and known-hosts files must exist, and the key must not be the public one', () => {
    const missing = offsiteSettingsProblems(GOOD, () => false);
    expect(missing.map((p) => p.name)).toEqual(['BACKUP_OFFSITE_SSH_KEY_FILE', 'BACKUP_OFFSITE_SSH_KNOWN_HOSTS_FILE']);
    expect(missing[0].message).toMatch(/does not point at a file/);
    expect(missing[0].message).not.toContain(GOOD.BACKUP_OFFSITE_SSH_KEY_FILE!);
    const publicKey = offsiteSettingsProblems({ ...GOOD, BACKUP_OFFSITE_SSH_KEY_FILE: `${GOOD.BACKUP_OFFSITE_SSH_KEY_FILE}.pub` }, () => true);
    expect(publicKey[0].message).toMatch(/PUBLIC key/);
  });

  it('reads an environment: blank means not set, a port that is not a number is refused', () => {
    expect(offsiteSettingsFrom({ BACKUP_OFFSITE_SSH_HOST: '  ', BACKUP_OFFSITE_SSH_PORT: '' })).toMatchObject({ BACKUP_OFFSITE_SSH_HOST: undefined, BACKUP_OFFSITE_SSH_PORT: 22 });
    expect(offsiteSettingsFrom({ BACKUP_OFFSITE_SSH_PORT: '2222' }).BACKUP_OFFSITE_SSH_PORT).toBe(2222);
    for (const port of ['22;id', '-22', '0x16', 'abc', '123456']) {
      expect(offsiteSettingsProblems(offsiteSettingsFrom({ BACKUP_OFFSITE_SSH_PORT: port })).map((p) => p.name), port).toEqual(['BACKUP_OFFSITE_SSH_PORT']);
    }
  });

  const PINNED = 'backup.example.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOld\n';

  it('the destination fingerprint changes with the server, port, user or folder, and shows none of them', () => {
    const base = { host: 'backup.example.com', port: 22, user: 'acevabackup', path: '/srv/aceva-backups' };
    const id = destinationId(base, PINNED);
    expect(id).toMatch(/^[0-9a-f]{16}$/);
    expect(destinationId({ ...base, host: 'BACKUP.example.com' }, PINNED)).toBe(id);
    for (const other of [{ host: 'other.example.com' }, { port: 23 }, { user: 'other' }, { path: '/srv/other' }]) expect(destinationId({ ...base, ...other }, PINNED)).not.toBe(id);
  });

  it('a newly pinned host key is a new place (what was verified on the old server may be gone); comments, spacing and order are not', () => {
    const base = { host: 'backup.example.com', port: 22, user: 'acevabackup', path: '/srv/aceva-backups' };
    const id = destinationId(base, PINNED);
    expect(destinationId(base, 'backup.example.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAINew\n')).not.toBe(id);
    expect(destinationId(base, `${PINNED}backup.example.com ssh-rsa AAAAB3NzaC1yc2E\n`)).not.toBe(id);
    expect(destinationId(base, '')).not.toBe(id);
    expect(destinationId(base, `\ufeff# written by ssh-keyscan\r\n\r\n  backup.example.com   ssh-ed25519  AAAAC3NzaC1lZDI1NTE5AAAAIOld \r\n`)).toBe(id);
    const two = 'a ssh-ed25519 K1\nb ssh-ed25519 K2\n';
    expect(destinationId(base, 'b ssh-ed25519 K2\na ssh-ed25519 K1')).toBe(destinationId(base, two));
  });
});

describe('start-up (loadEnv)', () => {
  const folder = mkdtempSync(join(tmpdir(), 'aceva-offsite-env-'));
  const keyFile = join(folder, 'key');
  const hostsFile = join(folder, 'known_hosts');
  const SECRET_CONTENT = 'PRIVATE-KEY-CONTENT-MUST-NEVER-APPEAR';
  writeFileSync(keyFile, SECRET_CONTENT);
  writeFileSync(hostsFile, 'backup.example.com ssh-ed25519 AAAA');
  const base = { DATABASE_URL: 'postgresql://u:p@localhost:5432/db', REDIS_URL: 'redis://127.0.0.1:6379', DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') };
  const full = {
    ...base,
    BACKUP_OFFSITE_SSH_HOST: 'backup.example.com',
    BACKUP_OFFSITE_SSH_USER: 'acevabackup',
    BACKUP_OFFSITE_SSH_PATH: '/srv/aceva-backups',
    BACKUP_OFFSITE_SSH_KEY_FILE: keyFile,
    BACKUP_OFFSITE_SSH_KNOWN_HOSTS_FILE: hostsFile,
  };

  it('starts normally without the off-site settings, also with blank lines', () => {
    expect(loadEnv(base).BACKUP_OFFSITE_SSH_HOST).toBeUndefined();
    const blank = loadEnv({ ...base, BACKUP_OFFSITE_SSH_HOST: '', BACKUP_OFFSITE_SSH_USER: ' ', BACKUP_OFFSITE_SSH_PORT: '', BACKUP_OFFSITE_SSH_BIN: '' });
    expect(blank.BACKUP_OFFSITE_SSH_PORT).toBe(22);
    expect(readOffsiteConfig(blank)).toBeNull();
  });

  it('accepts a complete set', () => {
    expect(readOffsiteConfig(loadEnv({ ...full, BACKUP_OFFSITE_SSH_PORT: '2222' }))).toMatchObject({ host: 'backup.example.com', port: 2222 });
  });

  it('stops with a clear message for a partly set or invalid set, never showing the key content', () => {
    const cases: Array<[Record<string, string>, RegExp]> = [
      [{ ...base, BACKUP_OFFSITE_SSH_HOST: 'backup.example.com' }, /partly set up\. Missing: BACKUP_OFFSITE_SSH_USER/],
      [{ ...full, BACKUP_OFFSITE_SSH_HOST: '-oProxyCommand=x' }, /BACKUP_OFFSITE_SSH_HOST must be a host name/],
      [{ ...full, BACKUP_OFFSITE_SSH_USER: 'root' }, /must not be root/],
      [{ ...full, BACKUP_OFFSITE_SSH_PATH: 'backups' }, /BACKUP_OFFSITE_SSH_PATH must be a full Linux folder path/],
      [{ ...full, BACKUP_OFFSITE_SSH_PORT: '0' }, /BACKUP_OFFSITE_SSH_PORT/],
      [{ ...full, BACKUP_OFFSITE_SSH_PORT: 'abc' }, /BACKUP_OFFSITE_SSH_PORT/],
      [{ ...full, BACKUP_OFFSITE_SSH_KEY_FILE: join(folder, 'nope') }, /BACKUP_OFFSITE_SSH_KEY_FILE does not point at a file/],
      [{ ...full, BACKUP_OFFSITE_SSH_KEY_FILE: folder }, /BACKUP_OFFSITE_SSH_KEY_FILE does not point at a file/],
    ];
    for (const [values, expected] of cases) {
      let message = '';
      try {
        loadEnv(values);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message, JSON.stringify(values)).toMatch(expected);
      expect(message).not.toContain(SECRET_CONTENT);
    }
  });
});
