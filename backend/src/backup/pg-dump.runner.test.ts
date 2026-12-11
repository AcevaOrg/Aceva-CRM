import { EventEmitter } from 'node:events';
import { PassThrough, type Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { encryptChunks } from './backup-crypto';
import {
  PgToolError,
  captureOutput,
  childEnv,
  parseDatabaseUrl,
  parsePgToolVersion,
  passwordForms,
  pgDumpArgs,
  pgRestoreListArgs,
  resolveBinary,
  runPgDump,
  scrubSecrets,
  type ChildLike,
  type SpawnFunction,
} from './pg-dump.runner';

const PASSWORD = 'p@ss:w/rd#?';
const URL_WITH_PASSWORD = 'postgresql://aceva:p%40ss%3Aw%2Frd%23%3F@db.internal:5433/aceva_prod?schema=public&sslmode=require';
const KEY_B64 = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 7)).toString('base64');

/** A stand-in for a child process: it prints what the test tells it to and closes when the test (or a kill) says so. */
class FakeChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly killed: Array<string | undefined> = [];
  /** When true, a kill ends the process as a real one would. */
  dieOnKill = true;

  kill(signal?: NodeJS.Signals): boolean {
    this.killed.push(signal);
    if (this.dieOnKill) this.finish(null, signal ?? 'SIGTERM');
    return true;
  }

  finish(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.stdout.end();
    this.stderr.end();
    setImmediate(() => this.emit('close', code, signal));
  }

  asChild(): ChildLike {
    return this as unknown as ChildLike;
  }
}

interface SpawnCall {
  command: string;
  args: readonly string[];
  options: Parameters<SpawnFunction>[2];
}

function fakeSpawn(child: FakeChild): { spawn: SpawnFunction; calls: SpawnCall[] } {
  const calls: SpawnCall[] = [];
  return {
    calls,
    spawn: (command, args, options) => {
      calls.push({ command, args, options });
      return child.asChild();
    },
  };
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

async function readAll(stream: Readable): Promise<{ data: Buffer; error: unknown }> {
  const chunks: Buffer[] = [];
  try {
    for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer));
    return { data: Buffer.concat(chunks), error: null };
  } catch (error) {
    return { data: Buffer.concat(chunks), error };
  }
}

describe('parseDatabaseUrl', () => {
  it('splits the address and decodes the user and the password', () => {
    expect(parseDatabaseUrl(URL_WITH_PASSWORD)).toEqual({ host: 'db.internal', port: '5433', database: 'aceva_prod', user: 'aceva', password: PASSWORD, sslmode: 'require' });
  });

  it('uses the standard port, accepts postgres:// and an address without a password', () => {
    expect(parseDatabaseUrl('postgres://u@localhost/db')).toEqual({ host: 'localhost', port: '5432', database: 'db', user: 'u', password: '', sslmode: null });
  });

  it('takes an IPv6 host without its brackets and ignores an ssl mode it does not know', () => {
    expect(parseDatabaseUrl('postgresql://u:p@[::1]:5432/db?sslmode=bogus')).toMatchObject({ host: '::1', sslmode: null });
  });

  it('refuses a bad address without repeating it', () => {
    for (const bad of ['', 'not a url', 'mysql://u:secret123@h/db', 'postgresql://u:secret123@/db', 'postgresql://u:secret123@h', 'postgresql://u:secret123@h/', 'postgresql://u:%E0%A4%A@h/db']) {
      let caught: unknown;
      try {
        parseDatabaseUrl(bad);
      } catch (error) {
        caught = error;
      }
      expect(caught, bad).toBeInstanceOf(PgToolError);
      expect((caught as PgToolError).code).toBe('invalid_database_url');
      expect((caught as Error).message).not.toContain('secret123');
      expect((caught as Error).message).not.toContain(bad || 'x-never');
    }
  });
});

describe('pgDumpArgs', () => {
  it('builds the argument list without the password and puts the password in the environment of the child only', () => {
    const { args, env } = pgDumpArgs(URL_WITH_PASSWORD);
    expect(args).toEqual(['--format=custom', '--no-owner', '--no-privileges', '--no-password', '--host=db.internal', '--port=5433', '--username=aceva', '--dbname=aceva_prod']);
    for (const form of passwordForms(PASSWORD)) for (const arg of args) expect(arg, form).not.toContain(form);
    expect(args.join(' ')).not.toContain('p%40ss');
    expect(args.join(' ')).not.toContain('@ss');
    expect(env).toEqual({ PGPASSWORD: PASSWORD, PGSSLMODE: 'require' });
  });

  it('decodes a password that holds @ and %40 and leaves it out of the arguments', () => {
    const { args, env } = pgDumpArgs('postgresql://aceva:a%40b%2540c@localhost:5432/aceva');
    expect(env.PGPASSWORD).toBe('a@b%40c');
    expect(args.join(' ')).not.toContain('a@b');
    expect(args.join(' ')).not.toContain('%40');
  });

  it('has no password and no ssl mode in the environment when the address has none', () => {
    expect(pgDumpArgs('postgresql://aceva@localhost/aceva').env).toEqual({});
    expect(pgDumpArgs('postgresql://@localhost/aceva').args).not.toContain('--username=');
  });

  it('never asks for a password and never uses a connection string', () => {
    const { args } = pgDumpArgs(URL_WITH_PASSWORD);
    expect(args).toContain('--no-password');
    expect(args.some((arg) => /postgres(ql)?:\/\//.test(arg))).toBe(false);
  });

  it('refuses a name that could be read as an option or a connection string', () => {
    for (const url of [
      'postgresql://u:p@host/-x',
      'postgresql://u:p@host/db%20dbname%3Dother',
      'postgresql://u:p@host/a%3Db',
      'postgresql://u:p@host/db%0Aname',
      'postgresql://%2D%2Dhelp:p@host/db',
      'postgresql://u:p@-host/db',
    ]) {
      let caught: unknown;
      try {
        pgDumpArgs(url);
      } catch (error) {
        caught = error;
      }
      expect(caught, url).toBeInstanceOf(PgToolError);
      expect((caught as PgToolError).message).not.toContain('p@');
    }
  });
});

describe('childEnv', () => {
  it('passes a short list and the command variables, and nothing else (no database address, no key)', () => {
    const base = {
      PATH: '/usr/bin',
      SystemRoot: 'C:\\Windows',
      TEMP: 'D:\\tmp',
      DATABASE_URL: URL_WITH_PASSWORD,
      DATA_ENCRYPTION_KEY: KEY_B64,
      BACKUP_ENCRYPTION_KEY: KEY_B64,
      SESSION_SECRET: 'x',
      PGPASSWORD: 'from-the-server-environment',
      REDIS_URL: 'redis://localhost',
    };
    expect(childEnv(base, { PGPASSWORD: PASSWORD })).toEqual({ PATH: '/usr/bin', SystemRoot: 'C:\\Windows', TEMP: 'D:\\tmp', PGPASSWORD: PASSWORD });
    expect(childEnv(base, {}).PGPASSWORD).toBeUndefined();
  });
});

describe('resolveBinary', () => {
  const present = (list: string[]) => (path: string) => list.includes(path);

  it('finds a program on the PATH (Linux)', () => {
    expect(resolveBinary({ defaultName: 'pg_dump', pathEnv: '/opt/none:/usr/bin:/usr/local/bin', platform: 'linux', exists: present(['/usr/bin/pg_dump', '/usr/local/bin/pg_dump']) })).toBe('/usr/bin/pg_dump');
  });

  it('finds a program on the PATH (Windows, with .exe)', () => {
    expect(
      resolveBinary({ defaultName: 'pg_dump', pathEnv: 'C:\\Windows;"D:\\pg17\\bin";', platform: 'win32', exists: present(['D:\\pg17\\bin\\pg_dump.exe']) }),
    ).toBe('D:\\pg17\\bin\\pg_dump.exe');
  });

  it('uses a configured full path as it is, and does not search the PATH when it is wrong', () => {
    expect(resolveBinary({ configured: '/opt/pg/bin/pg_dump', defaultName: 'pg_dump', pathEnv: '/usr/bin', platform: 'linux', exists: present(['/opt/pg/bin/pg_dump', '/usr/bin/pg_dump']) })).toBe('/opt/pg/bin/pg_dump');
    expect(resolveBinary({ configured: '/opt/pg/bin/pg_dump', defaultName: 'pg_dump', pathEnv: '/usr/bin', platform: 'linux', exists: present(['/usr/bin/pg_dump']) })).toBeNull();
    expect(resolveBinary({ configured: '"D:\\pg17\\bin\\pg_dump"', defaultName: 'pg_dump', platform: 'win32', exists: present(['D:\\pg17\\bin\\pg_dump.exe']) })).toBe('D:\\pg17\\bin\\pg_dump.exe');
  });

  it('treats a configured bare name like the default and an empty setting as the default', () => {
    expect(resolveBinary({ configured: 'pg_dump', defaultName: 'pg_dump', pathEnv: '/usr/bin', platform: 'linux', exists: present(['/usr/bin/pg_dump']) })).toBe('/usr/bin/pg_dump');
    expect(resolveBinary({ configured: '  ', defaultName: 'pg_restore', pathEnv: '/usr/bin', platform: 'linux', exists: present(['/usr/bin/pg_restore']) })).toBe('/usr/bin/pg_restore');
  });

  it('gives null when the program is nowhere', () => {
    expect(resolveBinary({ defaultName: 'pg_dump', pathEnv: '/usr/bin:/bin', platform: 'linux', exists: () => false })).toBeNull();
    expect(resolveBinary({ defaultName: 'pg_dump', pathEnv: '', platform: 'linux', exists: () => true })).toBeNull();
  });
});

describe('parsePgToolVersion', () => {
  it('reads the version out of the first line', () => {
    expect(parsePgToolVersion('pg_dump (PostgreSQL) 17.2\n')).toBe('17.2');
    expect(parsePgToolVersion('pg_restore (PostgreSQL) 16.4 (Debian 16.4-1)')).toBe('16.4');
    expect(parsePgToolVersion('pg_dump (PostgreSQL) 18')).toBe('18');
    expect(parsePgToolVersion('something else')).toBeNull();
    expect(parsePgToolVersion('')).toBeNull();
  });
});

describe('scrubSecrets', () => {
  it('removes the password in every form it may appear in', () => {
    for (const form of passwordForms(PASSWORD)) {
      const scrubbed = scrubSecrets(`connection to server failed: password "${form}" was refused (${form})`, [PASSWORD]);
      expect(scrubbed, form).not.toContain(form);
      expect(scrubbed).toContain('***');
    }
  });

  it('removes a password from an address and from password= and PGPASSWORD= text', () => {
    const text = [
      'could not connect using postgresql://aceva:topsecret1@db.internal:5432/aceva',
      'conninfo: host=db user=aceva password=topsecret2 dbname=aceva',
      'password = "quoted secret3"',
      'PGPASSWORD=topsecret4',
      "pwd: 'topsecret5'",
    ].join('\n');
    const scrubbed = scrubSecrets(text);
    for (const secret of ['topsecret1', 'topsecret2', 'quoted secret3', 'topsecret4', 'topsecret5']) expect(scrubbed, secret).not.toContain(secret);
    expect(scrubbed).toContain('postgresql://aceva:***@db.internal:5432/aceva');
  });

  it('keeps the rest of the message readable', () => {
    expect(scrubSecrets('pg_dump: error: connection refused (host db.internal, port 5433)', ['x1y2z3'])).toBe('pg_dump: error: connection refused (host db.internal, port 5433)');
    expect(scrubSecrets('password authentication failed for user "aceva"')).toBe('password authentication failed for user "aceva"');
  });

  it('ignores an empty secret', () => {
    expect(scrubSecrets('nothing to hide', [''])).toBe('nothing to hide');
    expect(passwordForms('')).toEqual([]);
  });
});

describe('runPgDump with a fake process', () => {
  const baseEnv = { PATH: '/usr/bin', BACKUP_ENCRYPTION_KEY: KEY_B64, DATABASE_URL: URL_WITH_PASSWORD };

  it('starts the program without a shell, with the arguments of pgDumpArgs and the short environment', async () => {
    const child = new FakeChild();
    const { spawn, calls } = fakeSpawn(child);
    const run = runPgDump({ databaseUrl: URL_WITH_PASSWORD, binaryPath: '/usr/bin/pg_dump', spawn, baseEnv });
    child.finish(0);
    await run.done;
    expect(calls).toHaveLength(1);
    expect(calls[0].command).toBe('/usr/bin/pg_dump');
    expect(calls[0].args).toEqual(pgDumpArgs(URL_WITH_PASSWORD).args);
    expect(calls[0].options.shell).toBe(false);
    expect(calls[0].options.stdio).toEqual(['ignore', 'pipe', 'pipe']);
    expect(calls[0].options.env).toEqual({ PATH: '/usr/bin', PGPASSWORD: PASSWORD, PGSSLMODE: 'require' });
    expect(JSON.stringify(calls[0].args)).not.toContain('ss:w');
  });

  it('streams the dump and ends it after exit code 0', async () => {
    const child = new FakeChild();
    const run = runPgDump({ databaseUrl: URL_WITH_PASSWORD, binaryPath: 'pg_dump', spawn: fakeSpawn(child).spawn, baseEnv });
    const reading = readAll(run.stream);
    child.stdout.write('PGDMP-first-');
    child.stdout.write('second-part');
    await tick();
    child.finish(0);
    const { data, error } = await reading;
    expect(error).toBeNull();
    expect(data.toString()).toBe('PGDMP-first-second-part');
    const result = await run.done;
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('destroys the stream and rejects when the exit code is not 0, with the password scrubbed from every place', async () => {
    const child = new FakeChild();
    const run = runPgDump({ databaseUrl: URL_WITH_PASSWORD, binaryPath: 'pg_dump', spawn: fakeSpawn(child).spawn, baseEnv });
    const reading = readAll(run.stream);
    child.stdout.write('PGDMP-partial');
    child.stderr.write(`pg_dump: error: connection to server at "db.internal" failed: FATAL: password authentication failed\nconninfo password=${PASSWORD} and ${encodeURIComponent(PASSWORD)}\n`);
    await tick();
    child.finish(1);
    const { error } = await reading;
    expect(error).toBeInstanceOf(PgToolError);
    expect((error as PgToolError).code).toBe('failed');
    const failure = await run.done.then(
      () => null,
      (caught: unknown) => caught as PgToolError,
    );
    expect(failure).toBeInstanceOf(PgToolError);
    expect(failure!.details.exitCode).toBe(1);
    const everything = `${failure!.message}\n${failure!.details.stderr}\n${failure!.stack}\n${JSON.stringify(failure)}\n${(error as Error).message}`;
    for (const form of passwordForms(PASSWORD)) expect(everything, form).not.toContain(form);
    expect(failure!.message).toContain('exit code 1');
    expect(failure!.message).toContain('password authentication failed');
  });

  it('never gives a cut-off dump to the encryption as a finished stream', async () => {
    const child = new FakeChild();
    const run = runPgDump({ databaseUrl: URL_WITH_PASSWORD, binaryPath: 'pg_dump', spawn: fakeSpawn(child).spawn, baseEnv });
    const key = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1));
    const encrypting = (async () => {
      const out: Buffer[] = [];
      for await (const piece of encryptChunks(run.stream, key)) out.push(piece);
      return out;
    })();
    child.stdout.write(Buffer.alloc(100_000, 1));
    await tick();
    child.finish(1);
    await expect(encrypting).rejects.toBeInstanceOf(PgToolError);
    await run.done.catch(() => undefined);
  });

  it('stops pg_dump at the time limit and destroys the stream', async () => {
    const child = new FakeChild();
    const run = runPgDump({ databaseUrl: URL_WITH_PASSWORD, binaryPath: 'pg_dump', spawn: fakeSpawn(child).spawn, baseEnv, timeoutMs: 30 });
    const reading = readAll(run.stream);
    child.stdout.write('PGDMP-started');
    const { error } = await reading;
    expect((error as PgToolError).code).toBe('timeout');
    expect(child.killed).toEqual(['SIGKILL']);
    const failure = await run.done.catch((caught: unknown) => caught as PgToolError);
    expect((failure as PgToolError).code).toBe('timeout');
    expect((failure as PgToolError).message).not.toContain(PASSWORD);
  });

  it('reports a program that cannot be started, without the password', async () => {
    const child = new FakeChild();
    const run = runPgDump({ databaseUrl: URL_WITH_PASSWORD, binaryPath: '/missing/pg_dump', spawn: fakeSpawn(child).spawn, baseEnv });
    const reading = readAll(run.stream);
    child.emit('error', Object.assign(new Error(`spawn /missing/pg_dump ENOENT with ${PASSWORD}`), { code: 'ENOENT' }));
    const { error } = await reading;
    expect((error as PgToolError).code).toBe('spawn_failed');
    expect((error as PgToolError).message).toBe('Could not start pg_dump: ENOENT');
    await expect(run.done).rejects.toMatchObject({ code: 'spawn_failed' });
  });

  it('reports a spawn that throws', async () => {
    const run = runPgDump({
      databaseUrl: URL_WITH_PASSWORD,
      binaryPath: 'pg_dump',
      spawn: () => {
        throw Object.assign(new Error('boom'), { code: 'EACCES' });
      },
      baseEnv,
    });
    const { error } = await readAll(run.stream);
    expect((error as PgToolError).message).toBe('Could not start pg_dump: EACCES');
    await expect(run.done).rejects.toMatchObject({ code: 'spawn_failed' });
  });

  it('refuses a bad database address before starting anything', async () => {
    let started = false;
    const run = runPgDump({
      databaseUrl: 'postgresql://u:secret123@host/-x',
      binaryPath: 'pg_dump',
      spawn: () => {
        started = true;
        return new FakeChild().asChild();
      },
    });
    const { error } = await readAll(run.stream);
    expect(error).toBeInstanceOf(PgToolError);
    expect(started).toBe(false);
    await expect(run.done).rejects.toMatchObject({ code: 'invalid_argument' });
    expect((error as Error).message).not.toContain('secret123');
  });

  it('stops a run that writes a flood of error output', async () => {
    const child = new FakeChild();
    const run = runPgDump({ databaseUrl: URL_WITH_PASSWORD, binaryPath: 'pg_dump', spawn: fakeSpawn(child).spawn, baseEnv, maxStderrBytes: 100 });
    const reading = readAll(run.stream);
    child.stderr.write('x'.repeat(500));
    const { error } = await reading;
    expect((error as PgToolError).code).toBe('stderr_overflow');
    expect(child.killed).toEqual(['SIGKILL']);
    await run.done.catch(() => undefined);
  });

  it('stops pg_dump when the reader gives up (for example the copy could not be stored)', async () => {
    const child = new FakeChild();
    const run = runPgDump({ databaseUrl: URL_WITH_PASSWORD, binaryPath: 'pg_dump', spawn: fakeSpawn(child).spawn, baseEnv });
    child.stdout.write('PGDMP-some');
    await tick();
    run.stream.destroy(new Error('the target is full'));
    await tick();
    await tick();
    expect(child.killed).toEqual(['SIGKILL']);
    await expect(run.done).rejects.toMatchObject({ code: 'aborted' });
  });

  it('does not crash the process when nobody reads a failed stream', async () => {
    const child = new FakeChild();
    const run = runPgDump({ databaseUrl: URL_WITH_PASSWORD, binaryPath: 'pg_dump', spawn: fakeSpawn(child).spawn, baseEnv });
    child.finish(2);
    await expect(run.done).rejects.toMatchObject({ code: 'failed' });
  });

  it('reports a process that was stopped by a signal', async () => {
    const child = new FakeChild();
    const run = runPgDump({ databaseUrl: URL_WITH_PASSWORD, binaryPath: 'pg_dump', spawn: fakeSpawn(child).spawn, baseEnv });
    child.finish(null, 'SIGTERM');
    await expect(run.done).rejects.toMatchObject({ code: 'failed', message: expect.stringContaining('SIGTERM') });
  });
});

describe('captureOutput', () => {
  it('returns what the program printed', async () => {
    const child = new FakeChild();
    const promise = captureOutput({ binaryPath: 'pg_restore', args: pgRestoreListArgs('D:/tmp/restore.pgdump'), spawn: fakeSpawn(child).spawn, baseEnv: { PATH: '/usr/bin' } });
    child.stdout.write('; Archive created\n');
    child.stdout.write('123; 1259 16384 TABLE public employees aceva\n');
    await tick();
    child.finish(0);
    expect((await promise).stdout).toBe('; Archive created\n123; 1259 16384 TABLE public employees aceva\n');
  });

  it('passes the arguments as they are, without a shell', async () => {
    const child = new FakeChild();
    const { spawn, calls } = fakeSpawn(child);
    const promise = captureOutput({ binaryPath: 'pg_restore', args: ['--list', 'D:/tmp/a file; rm -rf x.pgdump'], spawn });
    child.finish(0);
    await promise;
    expect(calls[0].args).toEqual(['--list', 'D:/tmp/a file; rm -rf x.pgdump']);
    expect(calls[0].options.shell).toBe(false);
  });

  it('rejects with a scrubbed message when the program fails, times out or prints too much', async () => {
    const failing = new FakeChild();
    const first = captureOutput({ binaryPath: 'pg_restore', args: ['--list', 'x'], spawn: fakeSpawn(failing).spawn, secrets: ['hunter22'] });
    failing.stderr.write('pg_restore: error: could not open input file with password=hunter22\n');
    await tick();
    failing.finish(1);
    const failure = await first.catch((caught: unknown) => caught as PgToolError);
    expect(failure).toBeInstanceOf(PgToolError);
    expect((failure as PgToolError).code).toBe('failed');
    expect((failure as PgToolError).message).not.toContain('hunter22');

    const slow = new FakeChild();
    await expect(captureOutput({ binaryPath: 'x', args: [], spawn: fakeSpawn(slow).spawn, timeoutMs: 20 })).rejects.toMatchObject({ code: 'timeout' });

    const noisy = new FakeChild();
    const third = captureOutput({ binaryPath: 'x', args: [], spawn: fakeSpawn(noisy).spawn, maxOutputBytes: 50 });
    noisy.stdout.write('y'.repeat(200));
    await expect(third).rejects.toMatchObject({ code: 'output_overflow' });
  });

  it('reports a program that cannot be started', async () => {
    const child = new FakeChild();
    const promise = captureOutput({ binaryPath: 'x', args: [], spawn: fakeSpawn(child).spawn });
    child.emit('error', Object.assign(new Error('nope'), { code: 'ENOENT' }));
    await expect(promise).rejects.toMatchObject({ code: 'spawn_failed' });
  });
});

describe('pgRestoreListArgs', () => {
  it('builds the list command and refuses a path that could be an option', () => {
    expect(pgRestoreListArgs('D:/tmp/restore.pgdump')).toEqual(['--list', 'D:/tmp/restore.pgdump']);
    for (const bad of ['', '-f', '--help', 'a\nb']) expect(() => pgRestoreListArgs(bad), JSON.stringify(bad)).toThrow(PgToolError);
  });
});
