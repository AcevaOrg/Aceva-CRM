import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { OffsiteConfig } from './offsite-config';
import { OffsiteError } from './offsite-errors';
import type { RemoteRunner, RunRequest, RunResult } from './offsite-runner';
import { DEFAULT_OFFSITE_TIMEOUTS, OffsiteRemote, copyBackupObjects, hashFromOutput, inspectLocalFile, partialToken, removeBackupObjects, uploadTimeoutMs, type CopyObject } from './offsite-transfer';

/** The copy, check, rename and removal steps, run against a second server that lives in memory (no process and no network). */

const ROOT = '/srv/aceva-backups';
const CONFIG: OffsiteConfig = { host: 'backup.example.com', port: 22, user: 'acevabackup', path: ROOT, keyFile: '/k/key', knownHostsFile: '/k/hosts', sshBin: null, scpBin: null };
const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '', timedOut: false, startError: null });
const fail = (stderr: string, code = 1): RunResult => ({ code, stdout: '', stderr, timedOut: false, startError: null });

class MemoryServer implements RemoteRunner {
  readonly files = new Map<string, Buffer>();
  readonly folders = new Set<string>([ROOT]);
  readonly calls: Array<{ program: string; command: string; cwd?: string; timeoutMs: number }> = [];
  /** The value after "-S" of every scp call. */
  readonly sshGivenToScp: string[] = [];
  /** Changes the bytes while they are sent. */
  corrupt = false;
  /** A failure for every call whose command (or scp target) matches. */
  failWhen: { pattern: RegExp; result: RunResult } | null = null;
  /** Every upload is cut off half-way: half of the file arrives, then the time limit kills the transfer. */
  cutOff = false;
  /** Runs right before a rename: another server can put a file there first. */
  beforeCommit: ((final: string) => void) | null = null;

  async run(request: RunRequest): Promise<RunResult> {
    const isScp = request.program === 'scp';
    const command = isScp ? `scp ${request.args.at(-2)} ${request.args.at(-1)}` : String(request.args.at(-1));
    this.calls.push({ program: request.program, command, cwd: request.cwd, timeoutMs: request.timeoutMs });
    if (isScp) this.sshGivenToScp.push(String(request.args[request.args.indexOf('-S') + 1]));
    if (this.failWhen?.pattern.test(command)) return this.failWhen.result;
    if (isScp) {
      const local = String(request.args.at(-2));
      const target = String(request.args.at(-1)).split(':').slice(1).join(':');
      const bytes = Buffer.from(readFileSync(join(request.cwd!, local)));
      if (this.corrupt) bytes[0] ^= 0xff;
      if (!this.folders.has(target.slice(0, target.lastIndexOf('/')))) return fail(`scp: dest open "${target}": No such file or directory`);
      if (this.cutOff) {
        this.files.set(target, bytes.subarray(0, Math.floor(bytes.length / 2)));
        return { code: null, stdout: '', stderr: '', timedOut: true, startError: null };
      }
      this.files.set(target, bytes);
      return ok();
    }
    return this.shell(command);
  }

  private shell(command: string): RunResult {
    const paths = [...command.matchAll(/'([^']*)'/g)].map((m) => m[1]);
    if (/^test -d .* && mkdir -p -- /.test(command)) {
      if (!this.folders.has(paths[0])) return fail('', 1);
      for (const folder of paths.slice(2)) this.folders.add(folder);
      return ok();
    }
    if (command.startsWith('test -d ')) return this.folders.has(paths[0]) ? ok() : fail('', 1);
    if (command.startsWith('if test -e ')) {
      const file = this.files.get(paths[0]);
      return ok(file ? `Welcome to the server\n${sha(file)}  ${paths[0]}\n` : 'missing\n');
    }
    if (command.startsWith('sha256sum -- ')) {
      const file = this.files.get(paths[0]);
      return file ? ok(`${sha(file)}  ${paths[0]}\n`) : fail(`sha256sum: ${paths[0]}: No such file or directory`);
    }
    if (command.startsWith('ln -T -- ')) {
      const [partial, final] = paths;
      this.beforeCommit?.(final);
      if (this.files.has(final)) return fail('ln: failed to create hard link: File exists');
      this.files.set(final, this.files.get(partial)!);
      this.files.delete(partial);
      return ok();
    }
    if (command.startsWith('rm -f -- ')) {
      for (const path of paths) this.files.delete(path);
      return ok();
    }
    if (command.startsWith('df -Pk')) return ok('Filesystem     1024-blocks    Used Available Capacity Mounted on\n/dev/sda1         50000000 1000000  49000000       3% /\n');
    return fail(`unknown command: ${command}`, 127);
  }
}

/** Three files that look like a backup copy, in a folder like the local backup folder. */
function localCopy(): CopyObject[] {
  const root = mkdtempSync(join(tmpdir(), 'aceva-offsite-t-'));
  const keys = ['db/aceva-db-20261125T210000Z-0b1c3a52.pgdump.enc', 'files/aceva-files-20261125T210000Z-0b1c3a52.acvarc.enc', 'manifest/aceva-manifest-20261125T210000Z-0b1c3a52.json'];
  return keys.map((key, i) => {
    const bytes = randomBytes(2000 + i);
    mkdirSync(join(root, key.split('/')[0]), { recursive: true });
    writeFileSync(join(root, ...key.split('/')), bytes);
    return { key, file: join(root, ...key.split('/')), bytes: bytes.length, sha256: sha(bytes) };
  });
}

let tokens = 0;
function remoteOn(server: MemoryServer): OffsiteRemote {
  return new OffsiteRemote({ config: CONFIG, runner: server, programs: { ssh: 'ssh', scp: 'scp' }, timeouts: DEFAULT_OFFSITE_TIMEOUTS, token: () => (++tokens).toString(16).padStart(12, '0') });
}
const finalOf = (key: string): string => `${ROOT}/${key}`;
const partials = (server: MemoryServer): string[] => [...server.files.keys()].filter((k) => k.includes('.partial-'));

describe('sending a backup copy', () => {
  it('prepares the folder, then for each file: look, send under a temporary name, check the SHA-256, rename; the manifest last', async () => {
    const server = new MemoryServer();
    const objects = localCopy();
    const result = await copyBackupObjects(remoteOn(server), [objects[2], objects[0], objects[1]]);
    expect(result).toEqual({ objects: 3, bytes: objects.reduce((sum, o) => sum + o.bytes, 0) });
    expect([...server.files.keys()].sort()).toEqual(objects.map((o) => finalOf(o.key)).sort());
    for (const o of objects) expect(sha(server.files.get(finalOf(o.key))!)).toBe(o.sha256);
    const steps = server.calls.map((c) => c.command.split(' ')[0]);
    expect(steps).toEqual(['test', ...['if', 'scp', 'sha256sum', 'ln'], ...['if', 'scp', 'sha256sum', 'ln'], ...['if', 'scp', 'sha256sum', 'ln']]);
    const scps = server.calls.filter((c) => c.program === 'scp');
    expect(server.sshGivenToScp).toEqual(['ssh', 'ssh', 'ssh']); // -S: scp uses the same ssh as every other command
    expect(scps.map((c) => c.command.split(':')[1].split('/').at(-2))).toEqual(['db', 'files', 'manifest']);
    for (const c of scps) expect(c.command).toMatch(/^scp \.\/aceva-[a-z]+-[0-9TZ]+-0b1c3a52\.[a-z.]+ acevabackup@backup\.example\.com:\/srv\/aceva-backups\/[a-z]+\/.+\.partial-[0-9a-f]{12}$/);
    expect(scps.map((c) => c.cwd)).toEqual(objects.map((o) => join(o.file, '..')));
  });

  it('the same bytes already there: nothing is sent again', async () => {
    const server = new MemoryServer();
    const objects = localCopy();
    await copyBackupObjects(remoteOn(server), objects);
    server.calls.length = 0;
    await copyBackupObjects(remoteOn(server), objects);
    expect(server.calls.filter((c) => c.program === 'scp')).toHaveLength(0);
  });

  it('a different file under the final name is never replaced', async () => {
    const server = new MemoryServer();
    const objects = localCopy();
    for (const folder of ['db', 'files', 'manifest']) server.folders.add(`${ROOT}/${folder}`);
    server.files.set(finalOf(objects[0].key), Buffer.from('somebody else wrote this'));
    await expect(copyBackupObjects(remoteOn(server), objects)).rejects.toMatchObject({ code: 'exists_different' });
    expect(server.files.get(finalOf(objects[0].key))!.toString()).toBe('somebody else wrote this');
    expect(server.calls.filter((c) => c.program === 'scp')).toHaveLength(0);
  });

  it('a checksum mismatch: the temporary file is removed, nothing gets a final name, later files are not sent', async () => {
    const server = new MemoryServer();
    server.corrupt = true;
    await expect(copyBackupObjects(remoteOn(server), localCopy())).rejects.toMatchObject({ code: 'checksum' });
    expect(server.files.size).toBe(0);
    expect(server.calls.filter((c) => c.program === 'scp')).toHaveLength(1);
    expect(server.calls.at(-1)!.command).toMatch(/^rm -f -- '\/srv\/aceva-backups\/db\/.+\.partial-[0-9a-f]{12}'$/);
  });

  it('somebody else finished the same copy meanwhile: the rename fails, the same bytes count, the temporary file goes', async () => {
    const server = new MemoryServer();
    const objects = localCopy();
    server.beforeCommit = (final) => {
      const object = objects.find((o) => finalOf(o.key) === final)!;
      server.files.set(final, readFileSync(object.file));
    };
    await copyBackupObjects(remoteOn(server), objects);
    expect(partials(server)).toEqual([]);
    expect(server.files.size).toBe(3);
  });

  it('another file appearing meanwhile is kept, and the copy fails', async () => {
    const server = new MemoryServer();
    server.beforeCommit = (final) => void server.files.set(final, Buffer.from('other'));
    await expect(copyBackupObjects(remoteOn(server), localCopy())).rejects.toMatchObject({ code: 'exists_different' });
    expect(partials(server)).toEqual([]);
    expect([...server.files.values()].map(String)).toEqual(['other']);
  });

  it('a lost connection: no second wait for a removal; the problem is a connection problem', async () => {
    const server = new MemoryServer();
    server.failWhen = { pattern: /^scp /, result: fail('ssh: connect to host backup.example.com port 22: Connection timed out\nscp: Connection closed', 255) };
    const error = await copyBackupObjects(remoteOn(server), localCopy()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OffsiteError);
    expect(error).toMatchObject({ code: 'connect', connectionProblem: true });
    expect(server.calls.at(-1)!.program).toBe('scp');
  });

  it('a stopped transfer is a timeout; a missing backup folder is reported before anything is sent', async () => {
    const slow = new MemoryServer();
    slow.failWhen = { pattern: /^scp /, result: { code: null, stdout: '', stderr: '', timedOut: true, startError: null } };
    await expect(copyBackupObjects(remoteOn(slow), localCopy())).rejects.toMatchObject({ code: 'timeout' });
    const empty = new MemoryServer();
    empty.folders.clear();
    await expect(copyBackupObjects(remoteOn(empty), localCopy())).rejects.toMatchObject({ code: 'remote_folder' });
    expect(empty.calls).toHaveLength(1);
  });

  it('gives a large file more time, up to the limit', () => {
    const t = { ...DEFAULT_OFFSITE_TIMEOUTS, uploadBaseMs: 1000, uploadMinBytesPerSecond: 1000, uploadMaxMs: 10_000 };
    expect(uploadTimeoutMs(t, 0)).toBe(1000);
    expect(uploadTimeoutMs(t, 5000)).toBe(6000);
    expect(uploadTimeoutMs(t, 10 ** 9)).toBe(10_000);
    expect(uploadTimeoutMs(DEFAULT_OFFSITE_TIMEOUTS, 2 ** 30)).toBeGreaterThan(60 * 60 * 1000);
  });
});

describe('temporary names (security review L5)', () => {
  /** As the application runs: the temporary name is not given by the test. */
  const asTheServerRuns = (server: MemoryServer): OffsiteRemote => new OffsiteRemote({ config: CONFIG, runner: server, programs: { ssh: 'ssh', scp: 'scp' }, timeouts: DEFAULT_OFFSITE_TIMEOUTS });

  it('a transfer that is cut off again and again leaves ONE half-sent file, which the next good try writes over and finishes', async () => {
    const server = new MemoryServer();
    const objects = localCopy();
    server.cutOff = true;
    for (let attempt = 0; attempt < 3; attempt++) await expect(copyBackupObjects(asTheServerRuns(server), objects)).rejects.toMatchObject({ code: 'timeout' });
    expect(partials(server)).toEqual([`${finalOf(objects[0].key)}.partial-${partialToken(finalOf(objects[0].key))}`]);
    server.cutOff = false;
    await copyBackupObjects(asTheServerRuns(server), objects);
    expect(partials(server)).toEqual([]);
    for (const o of objects) expect(sha(server.files.get(finalOf(o.key))!)).toBe(o.sha256);
  });

  it('the name is 12 hex characters, the same every time for one place, and different for another', () => {
    expect(partialToken('/srv/b/db/x')).toMatch(/^[0-9a-f]{12}$/);
    expect(partialToken('/srv/b/db/x')).toBe(partialToken('/srv/b/db/x'));
    expect(new Set(['/srv/b/db/x', '/srv/b/db/y', '/srv/b/files/x', '/srv/c/db/x'].map(partialToken)).size).toBe(4);
  });

  it('removing a copy that never finished also removes its temporary names, and nothing of another copy', async () => {
    const server = new MemoryServer();
    const [db, files, manifest] = localCopy();
    server.cutOff = true;
    await expect(copyBackupObjects(asTheServerRuns(server), [db, files, manifest])).rejects.toMatchObject({ code: 'timeout' });
    const other = `${ROOT}/db/aceva-db-20261126T210000Z-ffffffff.pgdump.enc.partial-0123456789ab`;
    server.files.set(other, Buffer.from('another copy, half sent'));
    server.calls.length = 0;
    await removeBackupObjects(asTheServerRuns(server), [db.key, files.key, manifest.key], { partials: true });
    expect([...server.files.keys()]).toEqual([other]);
    const named = [manifest, files, db].map((o) => finalOf(o.key));
    expect(server.calls.map((c) => c.command)).toEqual([`rm -f -- ${[...named, ...named.map((path) => `${path}.partial-${partialToken(path)}`)].map((path) => `'${path}'`).join(' ')}`]);
  });
});

describe('removing a copy and checking the server', () => {
  it('removes exactly the names given, the manifest first, and leaves everything else', async () => {
    const server = new MemoryServer();
    const objects = localCopy();
    await copyBackupObjects(remoteOn(server), objects);
    server.files.set(`${ROOT}/db/notes.txt`, Buffer.from('keep'));
    server.files.set(`${ROOT}/db/aceva-db-20261125T210000Z-0b1c3a52.pgdump.enc.bak`, Buffer.from('keep'));
    server.calls.length = 0;
    await removeBackupObjects(remoteOn(server), objects.map((o) => o.key));
    expect(server.calls.map((c) => c.command)).toEqual([`rm -f -- '${finalOf(objects[2].key)}' '${finalOf(objects[1].key)}' '${finalOf(objects[0].key)}'`]);
    expect([...server.files.keys()].sort()).toEqual([`${ROOT}/db/aceva-db-20261125T210000Z-0b1c3a52.pgdump.enc.bak`, `${ROOT}/db/notes.txt`]);
    await expect(removeBackupObjects(remoteOn(server), ['db/../notes.txt'])).rejects.toThrow();
  });

  it('reads the free space, and only the SHA-256 printed for the asked path', async () => {
    expect(await remoteOn(new MemoryServer()).freeKilobytes()).toBe(49_000_000);
    const hash = 'a'.repeat(64);
    expect(hashFromOutput(`banner\n${hash}  /srv/x\n`, '/srv/x')).toBe(hash);
    expect(hashFromOutput(`${hash} */srv/x\r\n`, '/srv/x')).toBe(hash);
    expect(hashFromOutput(`${hash}  /srv/other\n`, '/srv/x')).toBeNull();
    expect(hashFromOutput(`${hash.slice(1)}  /srv/x\n`, '/srv/x')).toBeNull();
  });

  it('reads a local file once for its size, SHA-256 and first bytes', async () => {
    const [object] = localCopy();
    const seen = await inspectLocalFile(object.file);
    expect(seen).toMatchObject({ bytes: object.bytes, sha256: object.sha256 });
    expect(seen.head).toEqual(readFileSync(object.file).subarray(0, 16));
  });
});
