/**
 * Checks the off-site backup settings against the second server (Module 12). Run it from the backend folder after following
 * docs/VPS-BACKUP-SETUP.md:
 *
 *   npx tsx scripts/backup-offsite-check.ts
 *
 * It reads the BACKUP_OFFSITE_* lines of backend/.env (variables already set in the window win), checks them, finds ssh and scp, logs in
 * to the second server with the pinned host key and the backup key, looks at the backup folder and its free space, sends a tiny random
 * test file the way a backup is sent (temporary name, SHA-256 compared there, then the final name), and removes ONLY that test file.
 * It needs no database and changes no backup. It never prints a key, the content of a file or a host key fingerprint.
 *
 * Exit code: 0 everything works, 1 a check failed, 2 the settings are missing or not valid.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { offsiteRequested, offsiteSettingsFrom, offsiteSettingsProblems, readOffsiteConfig, OFFSITE_REQUIRED, type OffsiteConfig } from '../src/backup/offsite/offsite-config';
import { OffsiteError, scrubRemoteText, type OffsiteProblemCode } from '../src/backup/offsite/offsite-errors';
import { createProcessRunner, resolveOffsiteProgram, type RemoteRunner } from '../src/backup/offsite/offsite-runner';
import { DEFAULT_OFFSITE_TIMEOUTS, OffsiteRemote, inspectLocalFile, type OffsiteTimeouts } from '../src/backup/offsite/offsite-transfer';

export interface CheckIo {
  out: (line: string) => void;
  env: Readonly<Record<string, string | undefined>>;
}

export interface CheckOptions {
  runner?: RemoteRunner;
  timeouts?: OffsiteTimeouts;
  /** Where the small test file is written on this computer (default: the temporary folder). */
  tempDir?: string;
}

const HINTS: Partial<Record<OffsiteProblemCode, string>> = {
  program_missing: 'Install the "OpenSSH Client" feature of Windows, or set BACKUP_OFFSITE_SSH_BIN and BACKUP_OFFSITE_SCP_BIN to the full program paths.',
  connect: 'Check the address and port, that the server is on, and its firewall (docs/VPS-BACKUP-SETUP.md, "Firewall").',
  host_key: 'STOP. Compare the pinned host key with the fingerprint shown on the server console (docs/VPS-BACKUP-SETUP.md, "Pin the server host key"). Never "fix" this by trusting whatever the network shows.',
  auth: 'Check the user name, and that the PUBLIC key is one line in /etc/ssh/authorized_keys/<user> on the server (docs/VPS-BACKUP-SETUP.md, section 4; a from="..." rule must name the address this computer connects from).',
  key_file: 'The key file must be the PRIVATE key, made without a passphrase, and readable only by the account that runs the server (docs/VPS-BACKUP-SETUP.md, "Make a key pair").',
  remote_folder: 'On the server, the folder must exist and belong to the backup user: sudo chown <user>:<user> <folder>.',
  disk_full: 'Free space on the server, or use a bigger disk.',
  remote_write: 'Check the free space on the server (df -h).',
  timeout: 'The server answered too slowly. Check the connection and try again.',
};

function describe(error: unknown, config: OffsiteConfig | null, out: (line: string) => void): void {
  if (error instanceof OffsiteError) {
    out(`        ${error.message}`);
    const hint = HINTS[error.code];
    if (hint) out(`        What to check: ${hint}`);
    const said = config ? scrubRemoteText(error.remoteText, config) : '';
    if (said !== '') out(`        ssh said: ${said}`);
    return;
  }
  const code = (error as { code?: unknown })?.code;
  out(`        Unexpected error (${typeof code === 'string' ? code : ((error as Error)?.name ?? 'error')})`);
}

/** Runs the checks and returns the exit code. Prints plain lines; never a secret. */
export async function runOffsiteCheck(io: CheckIo, options: CheckOptions = {}): Promise<number> {
  const { out } = io;
  const settings = offsiteSettingsFrom(io.env);
  out('Off-site backup check');
  if (!offsiteRequested(settings)) {
    out('  The off-site copy is not set up. Fill these lines in backend/.env first (docs/VPS-BACKUP-SETUP.md):');
    for (const name of OFFSITE_REQUIRED) out(`    ${name}`);
    return 2;
  }
  const isFile = (path: string): boolean => {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  };
  const problems = offsiteSettingsProblems(settings, isFile);
  if (problems.length > 0) {
    out('  FAILED  1. settings');
    for (const problem of problems) out(`        ${problem.message}`);
    return 2;
  }
  const config = readOffsiteConfig(settings)!;
  out(`  OK      1. settings: ${config.user}@${config.host}, port ${config.port}, folder ${config.path}`);

  const ssh = resolveOffsiteProgram('ssh', config.sshBin);
  const scp = resolveOffsiteProgram('scp', config.scpBin);
  if (!ssh || !scp) {
    out('  FAILED  2. programs');
    describe(new OffsiteError('program_missing'), config, out);
    return 1;
  }
  out(`  OK      2. programs: ${ssh} and ${scp}`);

  const runner = options.runner ?? createProcessRunner();
  const timeouts = options.timeouts ?? { ...DEFAULT_OFFSITE_TIMEOUTS, commandTimeoutMs: 120_000, uploadBaseMs: 120_000 };
  const remote = new OffsiteRemote({ config, runner, programs: { ssh, scp }, timeouts });

  try {
    await remote.checkRoot();
  } catch (error) {
    out('  FAILED  3. log in and find the backup folder (writable)');
    describe(error, config, out);
    return 1;
  }
  out('  OK      3. logged in with the pinned host key; the backup folder exists and can be written');

  try {
    const free = await remote.freeKilobytes();
    out(free === null ? '  --      4. free space on the server: could not be read' : `  OK      4. free space on the server's disk: ${(free / 1_048_576).toFixed(1)} GB`);
  } catch (error) {
    out('  --      4. free space on the server: could not be read');
    describe(error, config, out);
  }

  const name = `aceva-offsite-check-${randomBytes(6).toString('hex')}.tmp`;
  const finalPath = `${config.path}/${name}`;
  const folder = mkdtempSync(join(options.tempDir ?? tmpdir(), 'aceva-offsite-check-'));
  const file = join(folder, name);
  let sent = false;
  try {
    const content = Buffer.concat([Buffer.from('Aceva off-site test file (random bytes, safe to delete)\n'), randomBytes(256)]);
    writeFileSync(file, content);
    const seen = await inspectLocalFile(file);
    const expected = createHash('sha256').update(content).digest('hex');
    if (seen.sha256 !== expected) throw new OffsiteError('local_missing');
    await remote.sendVerified({ file, bytes: seen.bytes, sha256: seen.sha256 }, finalPath);
    sent = true;
    const there = await remote.probe(finalPath);
    if (there.state !== 'present' || there.sha256 !== expected) throw new OffsiteError('checksum');
    out('  OK      5. a test file was sent, its SHA-256 matched on the server, and it got its final name');
  } catch (error) {
    out('  FAILED  5. send a test file and compare its checksum');
    describe(error, config, out);
    return 1;
  } finally {
    try {
      rmSync(folder, { recursive: true, force: true });
    } catch {
      out(`        note: the local test folder could not be removed: ${folder}`);
    }
  }

  try {
    if (sent) {
      await remote.remove([finalPath]);
      const after = await remote.probe(finalPath);
      if (after.state !== 'missing') throw new OffsiteError('remote_command');
    }
  } catch (error) {
    out(`  FAILED  6. remove the test file (remove it by hand on the server: ${finalPath})`);
    describe(error, config, out);
    return 1;
  }
  out('  OK      6. the test file was removed again (nothing else was touched)');
  out('The off-site copy is ready. The next backup is sent after it succeeds (or press "Back up now").');
  return 0;
}

if (require.main === module) {
  const envFile = resolve(process.cwd(), '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile); // does not override variables already set in this window
  runOffsiteCheck({ out: (line) => console.log(line), env: process.env }).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.log(`ERROR: the check could not run (${(error as Error)?.name ?? 'error'})`);
      process.exit(1);
    },
  );
}
