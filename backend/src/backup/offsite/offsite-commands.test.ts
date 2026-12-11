import { describe, expect, it } from 'vitest';
import type { OffsiteConfig } from './offsite-config';
import { OffsiteCommandError, assertObjectName, partialPath, remoteCommands, remoteObjectPath, scpArgs, splitObjectKey, sshArgs } from './offsite-commands';
import { CONNECTION_PROBLEMS, OFFSITE_REASONS, UNREACHABLE_PROBLEMS, classifyRemoteFailure, scrubRemoteText } from './offsite-errors';

const CONFIG: OffsiteConfig = {
  host: 'backup.example.com',
  port: 2222,
  user: 'acevabackup',
  path: '/srv/aceva-backups',
  keyFile: 'C:\\Users\\John Smith\\.ssh\\aceva_backup_ed25519',
  knownHostsFile: 'C:\\Users\\John Smith\\.ssh\\aceva_known_hosts',
  sshBin: null,
  scpBin: null,
};
const DB_KEY = 'db/aceva-db-20261125T210000Z-0b1c3a52.pgdump.enc';

/** The value after every "-o". */
const optionsOf = (args: readonly string[]): string[] => args.flatMap((arg, i) => (arg === '-o' ? [args[i + 1]] : []));

describe('names and paths', () => {
  it('accepts the three backup folders and plain names only', () => {
    expect(splitObjectKey(DB_KEY)).toEqual({ folder: 'db', name: 'aceva-db-20261125T210000Z-0b1c3a52.pgdump.enc' });
    for (const key of ['db/x', 'files/x', 'manifest/x']) expect(() => splitObjectKey(key)).not.toThrow();
    for (const key of ['other/x', 'db', 'db/a/b', '/db/x', 'db/', 'db/..', 'db/-x', 'db/.x', "db/a'b", 'db/a b', 'db/a;b', 'db/$(x)', 'db/a*', 'db/x.partial-abc', 'db/a\nb', '../db/x', '']) {
      expect(() => splitObjectKey(key), JSON.stringify(key)).toThrow(OffsiteCommandError);
    }
    for (const name of ['', '-x', '..', 'a/b', 'a b', 'a'.repeat(300)]) expect(() => assertObjectName(name), JSON.stringify(name)).toThrow(OffsiteCommandError);
  });

  it('builds the remote paths and the temporary names', () => {
    const final = remoteObjectPath('/srv/aceva-backups', DB_KEY);
    expect(final).toBe(`/srv/aceva-backups/${DB_KEY}`);
    expect(partialPath(final, '0123456789ab')).toBe(`${final}.partial-0123456789ab`);
    for (const token of ['', 'xyz', '0123456789AB', "0123456789a'", '0123456789ab ']) expect(() => partialPath(final, token)).toThrow(OffsiteCommandError);
  });

  it('refuses a bad folder or path in every remote command', () => {
    for (const root of ["/srv/a'; rm -rf /; '", '/srv/$(id)', 'relative', '/srv/..', '/srv/a b', '/-x']) {
      expect(() => remoteCommands.prepare(root), root).toThrow(OffsiteCommandError);
      expect(() => remoteCommands.checkRoot(root)).toThrow(OffsiteCommandError);
      expect(() => remoteCommands.freeSpace(root)).toThrow(OffsiteCommandError);
      expect(() => remoteCommands.probe(root)).toThrow(OffsiteCommandError);
      expect(() => remoteCommands.hash(root)).toThrow(OffsiteCommandError);
      expect(() => remoteCommands.commit(root, '/srv/x')).toThrow(OffsiteCommandError);
      expect(() => remoteCommands.commit('/srv/x', root)).toThrow(OffsiteCommandError);
      expect(() => remoteCommands.remove([root])).toThrow(OffsiteCommandError);
    }
    expect(() => remoteCommands.remove([])).toThrow(OffsiteCommandError);
    expect(() => remoteCommands.remove(['/srv/*'])).toThrow(OffsiteCommandError);
  });

  it('the commands are these fixed ones, every path quoted, no wildcard and no recursive removal', () => {
    expect(remoteCommands.prepare('/srv/b')).toBe("test -d '/srv/b' && test -w '/srv/b' && mkdir -p -- '/srv/b/db' '/srv/b/files' '/srv/b/manifest'");
    expect(remoteCommands.checkRoot('/srv/b')).toBe("test -d '/srv/b' && test -w '/srv/b'");
    expect(remoteCommands.probe('/srv/b/db/x')).toBe("if test -e '/srv/b/db/x' || test -L '/srv/b/db/x'; then sha256sum -- '/srv/b/db/x'; else echo missing; fi");
    expect(remoteCommands.hash('/srv/b/db/x')).toBe("sha256sum -- '/srv/b/db/x'");
    // -T: a folder under the final name makes it fail, instead of the file landing inside the folder
    expect(remoteCommands.commit('/srv/b/db/x.partial-0123456789ab', '/srv/b/db/x')).toBe("ln -T -- '/srv/b/db/x.partial-0123456789ab' '/srv/b/db/x' && rm -f -- '/srv/b/db/x.partial-0123456789ab'");
    expect(remoteCommands.remove(['/srv/b/manifest/m', '/srv/b/db/x'])).toBe("rm -f -- '/srv/b/manifest/m' '/srv/b/db/x'");
    expect(remoteCommands.freeSpace('/srv/b')).toBe("df -Pk -- '/srv/b'");
    const all = [remoteCommands.prepare('/srv/b'), remoteCommands.remove(['/srv/b/db/x']), remoteCommands.commit('/srv/b/db/x.partial-0123456789ab', '/srv/b/db/x')].join(' ');
    expect(all).not.toMatch(/\*|rm -r|rm -rf|--recursive/);
  });
});

describe('the ssh and scp argument arrays', () => {
  const REQUIRED = [
    'BatchMode=yes',
    'StrictHostKeyChecking=yes',
    'UserKnownHostsFile="C:/Users/John Smith/.ssh/aceva_known_hosts"',
    'GlobalKnownHostsFile="C:/Users/John Smith/.ssh/aceva_known_hosts"',
    'IdentitiesOnly=yes',
    'IdentityAgent=none',
    'PasswordAuthentication=no',
    'KbdInteractiveAuthentication=no',
    'ForwardAgent=no',
    'ClearAllForwardings=yes',
    'ProxyCommand=none',
    'PermitLocalCommand=no',
    'UpdateHostKeys=no',
    'VerifyHostKeyDNS=no',
    'ConnectTimeout=20',
  ];

  it('ssh: no user configuration file, the pinned host key, the configured key only, a connect limit, one command after "--"', () => {
    const args = sshArgs(CONFIG, "test -d '/srv/aceva-backups'", 20);
    for (const option of REQUIRED) expect(optionsOf(args), option).toContain(option);
    expect(args.slice(0, 2)).toEqual(['-F', 'none']);
    expect(args[args.indexOf('-i') + 1]).toBe(CONFIG.keyFile); // one argument, spaces and all
    expect(args[args.indexOf('-p') + 1]).toBe('2222');
    expect(args).toContain('-T');
    expect(args).toContain('-n');
    expect(args.slice(-3)).toEqual(['--', 'acevabackup@backup.example.com', "test -d '/srv/aceva-backups'"]);
    expect(() => sshArgs(CONFIG, '-oProxyCommand=x', 20)).toThrow(OffsiteCommandError);
  });

  it('scp: the same options, -P for the port, the local file as "./name" and the server after "--"', () => {
    const remote = '/srv/aceva-backups/db/x.partial-0123456789ab';
    const args = scpArgs(CONFIG, 'aceva-db.enc', remote, 20, 'C:/Tools/ssh/ssh.exe');
    // scp starts the SAME ssh as every other command, never one it finds itself
    expect(args[args.indexOf('-S') + 1]).toBe('C:/Tools/ssh/ssh.exe');
    expect(args.indexOf('-S')).toBeLessThan(args.indexOf('--'));
    for (const program of ['', '-oProxyCommand=x']) expect(() => scpArgs(CONFIG, 'x', remote, 20, program), program).toThrow(OffsiteCommandError);
    for (const option of REQUIRED) expect(optionsOf(args), option).toContain(option);
    expect(args.slice(0, 4)).toEqual(['-q', '-B', '-F', 'none']);
    expect(args[args.indexOf('-P') + 1]).toBe('2222');
    expect(args.slice(-3)).toEqual(['--', './aceva-db.enc', `acevabackup@backup.example.com:${remote}`]);
    expect(args).not.toContain('-r');
    expect(scpArgs({ ...CONFIG, host: '2001:db8::7' }, 'x', remote, 20, 'ssh').at(-1)).toBe(`acevabackup@[2001:db8::7]:${remote}`);
    for (const name of ['../x', '-x', 'C:x', 'a/b']) expect(() => scpArgs(CONFIG, name, remote, 20, 'ssh'), name).toThrow(OffsiteCommandError);
    expect(() => scpArgs(CONFIG, 'x', '/srv/a b', 20, 'ssh')).toThrow(OffsiteCommandError);
  });

  it('a known-hosts path with a quote is refused rather than split', () => {
    expect(() => sshArgs({ ...CONFIG, knownHostsFile: '/a" -oProxyCommand=x' }, 'true', 20)).toThrow(OffsiteCommandError);
  });
});

describe('what went wrong, in fixed words', () => {
  const failed = (stderr: string, code = 255) => ({ code, stderr, timedOut: false, startError: null });

  it.each([
    ['Host key verification failed.', 'host_key'],
    ['@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@', 'host_key'],
    ['No ED25519 host key is known for backup.example.com and you have requested strict checking.', 'host_key'],
    ['acevabackup@203.0.113.10: Permission denied (publickey).\r\nscp: Connection closed', 'auth'],
    ['Received disconnect: Too many authentication failures', 'auth'],
    ['@ WARNING: UNPROTECTED PRIVATE KEY FILE! @\r\nPermissions for C:/k are too open.', 'key_file'],
    ['Load key "C:/k": invalid format', 'key_file'],
    ['ssh: connect to host 203.0.113.10 port 22: Connection refused', 'connect'],
    ['ssh: connect to host 203.0.113.10 port 22: Connection timed out\r\nscp: Connection closed', 'connect'],
    ['ssh: Could not resolve hostname nope.example: No such host is known.', 'connect'],
    ['kex_exchange_identification: read: Connection reset', 'connect'],
    ['scp: Connection closed', 'connect'],
    ['sha256sum: write error: No space left on device', 'disk_full'],
    ['scp: write remote "/srv/x": Failure', 'remote_write'],
  ])('%s', (stderr, code) => {
    expect(classifyRemoteFailure(failed(stderr), 'upload').code).toBe(code);
  });

  it('tells a missing or locked folder from another failing command', () => {
    expect(classifyRemoteFailure(failed('', 1), 'prepare').code).toBe('remote_folder');
    expect(classifyRemoteFailure(failed('mkdir: cannot create directory: Permission denied', 1), 'prepare').code).toBe('remote_folder');
    expect(classifyRemoteFailure(failed('scp: dest open "/srv/x": Permission denied', 1), 'upload').code).toBe('remote_folder');
    expect(classifyRemoteFailure(failed('ln: failed to create hard link: File exists', 1), 'commit').code).toBe('remote_command');
    expect(classifyRemoteFailure({ code: null, stderr: '', timedOut: true, startError: null }, 'upload').code).toBe('timeout');
    expect(classifyRemoteFailure({ code: null, stderr: '', timedOut: false, startError: 'ENOENT' }, 'upload').code).toBe('program_missing');
    expect(classifyRemoteFailure({ code: null, stderr: '', timedOut: false, startError: 'EACCES' }, 'upload').code).toBe('program_failed');
  });

  it('every sentence is short, one line, and holds nothing from the other side', () => {
    for (const text of Object.values(OFFSITE_REASONS)) {
      expect(text.length).toBeLessThan(160);
      expect(text).not.toMatch(/[\r\n]/);
    }
    const error = classifyRemoteFailure(failed(`${CONFIG.keyFile}: Permission denied (publickey). SHA256:abcdef`), 'probe');
    expect(error.message).toBe(OFFSITE_REASONS.auth);
    expect([...CONNECTION_PROBLEMS]).toEqual(expect.arrayContaining(['connect', 'timeout', 'host_key', 'auth', 'key_file', 'program_missing']));
    expect(CONNECTION_PROBLEMS.has('checksum')).toBe(false);
  });

  it('after a timeout the removals still run; after a server that cannot be reached or logged in to, they do not', () => {
    expect([...UNREACHABLE_PROBLEMS].sort()).toEqual(['auth', 'connect', 'host_key', 'key_file', 'program_failed', 'program_missing']);
    expect(UNREACHABLE_PROBLEMS.has('timeout')).toBe(false);
    expect(CONNECTION_PROBLEMS.has('timeout')).toBe(true);
  });

  it('the check command shows ssh text only after removing key paths, fingerprints and long encoded text', () => {
    const blob = 'AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl';
    const text = [
      'line one that is dropped',
      `Load key "${CONFIG.keyFile}": bad permissions`,
      `Offending ED25519 key in C:/Users/John Smith/.ssh/aceva_known_hosts:1`,
      `The fingerprint for the ED25519 key sent by the remote host is SHA256:q1w2e3r4t5y6u7i8o9p0aAbBcCdD+/=`,
      `ssh-ed25519 ${blob}`,
      '-----BEGIN OPENSSH PRIVATE KEY-----',
      'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ==',
    ].join('\r\n');
    const out = scrubRemoteText(text, CONFIG);
    for (const leak of [CONFIG.keyFile, 'aceva_backup_ed25519', 'aceva_known_hosts', 'q1w2e3r4', blob, 'b3BlbnNz', 'line one']) expect(out, leak).not.toContain(leak);
    expect(out.length).toBeLessThanOrEqual(400);
    expect(out).toContain('<fingerprint>');
  });
});
