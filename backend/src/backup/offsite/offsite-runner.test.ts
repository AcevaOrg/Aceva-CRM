import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createProcessRunner, offsiteChildEnv, resolveOffsiteProgram, startCommand } from './offsite-runner';

/** The program runner, with small stand-in programs run by this Node (no ssh, no network). */

const folder = mkdtempSync(join(tmpdir(), 'aceva-offsite-r-'));
function script(name: string, body: string): string {
  const path = join(folder, name);
  writeFileSync(path, body);
  return path;
}
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('the program runner', () => {
  const runner = createProcessRunner(undefined, 500);

  it('gives the arguments exactly as they are: no shell reads them', async () => {
    const echo = script('echo.cjs', 'process.stdout.write(JSON.stringify(process.argv.slice(2))); process.stderr.write("warn");');
    const args = ['a b', "';id;'", '$(id)', '`id`', '&& echo x', '| more', '%PATH%', '"quoted"', '*'];
    const result = await runner.run({ program: echo, args, timeoutMs: 30_000 });
    expect(result).toMatchObject({ code: 0, timedOut: false, startError: null, stderr: 'warn' });
    expect(JSON.parse(result.stdout)).toEqual(args);
  });

  it('does not give the child the server\'s secrets in its environment', async () => {
    const env = script('env.cjs', 'process.stdout.write(JSON.stringify(process.env));');
    process.env.BACKUP_ENCRYPTION_KEY_TEST_ONLY = 'secret-in-env';
    try {
      const result = await runner.run({ program: env, args: [], timeoutMs: 30_000 });
      expect(result.stdout).not.toContain('secret-in-env');
      expect(offsiteChildEnv({ PATH: '/bin', DATABASE_URL: 'postgresql://u:p@h/d', DATA_ENCRYPTION_KEY: 'k', BACKUP_ENCRYPTION_KEY: 'k2', ProgramData: 'C:/ProgramData' })).toEqual({ PATH: '/bin', ProgramData: 'C:/ProgramData' });
    } finally {
      delete process.env.BACKUP_ENCRYPTION_KEY_TEST_ONLY;
    }
  });

  it('kills a program that runs too long, and says so', async () => {
    const pidFile = join(folder, 'pid');
    const hang = script('hang.cjs', `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000); setTimeout(() => process.exit(0), 60000);`);
    const started = Date.now();
    const result = await runner.run({ program: hang, args: [], timeoutMs: 2_000 });
    expect(result).toMatchObject({ timedOut: true, code: null, startError: null });
    expect(Date.now() - started).toBeLessThan(15_000);
    const pid = Number(readFileSync(pidFile, 'utf8'));
    for (let i = 0; i < 50 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100));
    expect(alive(pid)).toBe(false);
  });

  it('does not wait for ever when a helper process of a killed program keeps the output open (scp starts ssh)', async () => {
    const parent = script(
      'parent.cjs',
      `require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'], { stdio: ['ignore', 'inherit', 'inherit'], detached: true }).unref(); setInterval(() => {}, 1000); setTimeout(() => process.exit(0), 60000);`,
    );
    const started = Date.now();
    const result = await runner.run({ program: parent, args: [], timeoutMs: 1_500 });
    expect(result.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(6_000);
  });

  it('keeps only a limited amount of output and reports the exit code', async () => {
    const noisy = script('noisy.cjs', 'process.stdout.write("x".repeat(500000)); process.exitCode = 7;');
    const result = await runner.run({ program: noisy, args: [], timeoutMs: 30_000 });
    expect(result.code).toBe(7);
    expect(result.stdout.length).toBeLessThanOrEqual(64 * 1024);
  });

  it('reports a program that cannot be started instead of throwing', async () => {
    const result = await runner.run({ program: join(folder, 'missing-program.exe'), args: [], timeoutMs: 5_000 });
    expect(result.startError).toBe('ENOENT');
    expect(result.code).toBeNull();
  });

  it('runs a script with this Node and any other program as it is', () => {
    expect(startCommand('/x/fake-ssh.cjs', ['-o', 'a'])).toEqual({ file: process.execPath, args: ['/x/fake-ssh.cjs', '-o', 'a'] });
    expect(startCommand('C:/Windows/System32/OpenSSH/ssh.exe', ['-V'])).toEqual({ file: 'C:/Windows/System32/OpenSSH/ssh.exe', args: ['-V'] });
  });

  it('finds ssh and scp: the configured path only, else the Windows client, else the PATH', () => {
    const win = { platform: 'win32' as const, env: { SystemRoot: 'C:\\Windows', PATH: 'C:\\Git\\usr\\bin' } };
    expect(resolveOffsiteProgram('ssh', 'D:/x/ssh.exe', { ...win, exists: () => false })).toBeNull();
    expect(resolveOffsiteProgram('ssh', 'D:/x/ssh.exe', { ...win, exists: () => true })).toBe('D:/x/ssh.exe');
    expect(resolveOffsiteProgram('scp', null, { ...win, exists: () => true })).toBe('C:\\Windows\\System32\\OpenSSH\\scp.exe');
    expect(resolveOffsiteProgram('scp', null, { ...win, exists: (p) => p === 'C:\\Git\\usr\\bin\\scp.exe' })).toBe('C:\\Git\\usr\\bin\\scp.exe');
    expect(resolveOffsiteProgram('ssh', null, { platform: 'linux', env: { PATH: '/usr/local/bin:/usr/bin' }, exists: (p) => p === '/usr/bin/ssh' })).toBe('/usr/bin/ssh');
    expect(resolveOffsiteProgram('ssh', null, { platform: 'linux', env: { PATH: '' }, exists: () => false })).toBeNull();
  });
});
