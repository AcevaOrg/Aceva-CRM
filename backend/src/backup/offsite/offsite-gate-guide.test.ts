import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { REMOTE_FOLDERS, partialPath, remoteCommands, remoteObjectPath } from './offsite-commands';
import { partialToken } from './offsite-transfer';

/**
 * The gate script of docs/VPS-BACKUP-SETUP.md is all that stands between a stolen backup key and a shell on the second server
 * (security review M2). It is read out of the guide here and RUN by bash against every command the program builds, so the guide and
 * `offsite-commands.ts` cannot drift apart, and against commands it must refuse. The two lines that would really run something are
 * replaced by lines that only say what they would have run. This checks the script's own decisions, never a real SSH server.
 */
const ROOT = '/srv/aceva-backups';
const SFTP = '/usr/lib/openssh/sftp-server';
const RUN_LINE = 'then exec /bin/sh -c "$1"; fi';
const SFTP_LINE = 'then exec "$SFTP_SERVER"; fi';

const guide = readFileSync(resolve(__dirname, '../../../../docs/VPS-BACKUP-SETUP.md'), 'utf8').replace(/\r\n/g, '\n');
const script = /```bash\n(#!\/bin\/bash -p\n# aceva-backup-gate[\s\S]*?\n)```/.exec(guide)?.[1] ?? '';

/** bash of this computer: /bin/bash on Linux and macOS, the one of Git on Windows (never the WSL launcher in System32). */
const BASH = (process.platform === 'win32' ? ['C:/Program Files/Git/bin/bash.exe', 'C:/Program Files (x86)/Git/bin/bash.exe'] : ['/bin/bash', '/usr/bin/bash']).find((path) => existsSync(path));

const objects = ['db/aceva-db-20261125T210000Z-0b1c3a52.pgdump.enc', 'files/aceva-files-20261125T210000Z-0b1c3a52.acvarc.enc', 'manifest/aceva-manifest-20261125T210000Z-0b1c3a52.json'];
const finals = objects.map((key) => remoteObjectPath(ROOT, key));
const partials = finals.map((path) => partialPath(path, partialToken(path)));
const checkFile = `${ROOT}/aceva-offsite-check-0123456789ab.tmp`;
const checkPartial = partialPath(checkFile, partialToken(checkFile));

/** Every kind of command the program sends, for a backup object and for the test file of the check command. */
const SENT: string[] = [
  remoteCommands.prepare(ROOT),
  remoteCommands.checkRoot(ROOT),
  remoteCommands.freeSpace(ROOT),
  ...[finals[0], partials[0], checkFile, checkPartial].flatMap((path) => [remoteCommands.probe(path), remoteCommands.hash(path)]),
  ...finals.map((path, i) => remoteCommands.commit(partials[i], path)),
  remoteCommands.commit(checkPartial, checkFile),
  remoteCommands.remove([partials[0]]),
  remoteCommands.remove([checkFile]),
  remoteCommands.remove([...finals].reverse()),
  remoteCommands.remove([...finals, ...partials]),
];

const db = finals[0];
const REFUSED: Array<[string, string]> = [
  ['no command at all (somebody asks for a shell)', ''],
  ['a program', 'id'],
  ['a shell', '/bin/bash -i'],
  ['the old copy protocol of scp', `scp -t ${partials[0]}`],
  ['another program as the file server', `${SFTP} -d /`],
  ['something after a good command', `${remoteCommands.hash(db)}; id`],
  ['something before a good command', `id; ${remoteCommands.hash(db)}`],
  ['a second line', `${remoteCommands.hash(db)}\nid`],
  ['a second line first', `id\n${remoteCommands.checkRoot(ROOT)}`],
  ['a command substitution instead of a name', `sha256sum -- '${ROOT}/db/$(id)'`],
  ['a closing quote inside a name', `sha256sum -- '${ROOT}/db/x'; id; '${ROOT}/db/x'`],
  ['a file outside the folder', "sha256sum -- '/etc/passwd'"],
  ['a removal outside the folder', "rm -f -- '/etc/hostname'"],
  ['one good and one outside file', `rm -f -- '${db}' '/etc/hostname'`],
  ['a way out with ".."', `rm -f -- '${ROOT}/db/../../etc/hostname'`],
  ['a folder with a similar name', `rm -f -- '${ROOT}-other/db/x'`],
  ['a deeper folder', `rm -f -- '${ROOT}/db/sub/x'`],
  ['another file in the top folder', `rm -f -- '${ROOT}/notes.txt'`],
  ['a hidden file', `rm -f -- '${ROOT}/db/.bashrc'`],
  ['the folder itself', `rm -f -- '${ROOT}'`],
  ['a wildcard', `rm -f -- '${ROOT}/db/*'`],
  ['a recursive removal', `rm -rf -- '${db}'`],
  ['an unquoted extra path', `rm -f -- '${db}' /etc/hostname`],
  ['eleven files', `rm -f -- ${Array.from({ length: 11 }, (_, i) => `'${ROOT}/db/x${i}'`).join(' ')}`],
  ['a rename of an unrelated file', `ln -T -- '${partials[1]}' '${db}' && rm -f -- '${partials[1]}'`],
  ['a rename to outside', `ln -T -- '${ROOT}/db/x.partial-0123456789ab' '/tmp/x' && rm -f -- '${ROOT}/db/x.partial-0123456789ab'`],
  ['the rename without -T', `ln -- '${partials[0]}' '${db}' && rm -f -- '${partials[0]}'`],
  ['a link of another kind', `ln -s -- '${partials[0]}' '${db}' && rm -f -- '${partials[0]}'`],
  ['a probe of two different files', `if test -e '${db}' || test -L '${db}'; then sha256sum -- '${finals[1]}'; else echo missing; fi`],
  ['a probe with another else part', `if test -e '${db}' || test -L '${db}'; then sha256sum -- '${db}'; else id; fi`],
  ['another disk question', "df -Pk -- '/'"],
  ['a very long line', `rm -f -- '${ROOT}/db/${'x'.repeat(9000)}'`],
];

describe('the gate script in docs/VPS-BACKUP-SETUP.md', () => {
  it('is there, for the folder and the SFTP program the guide uses, with the two lines that run something', () => {
    expect(script).toContain(`\nROOT=${ROOT} `);
    expect(script).toContain(`\nSFTP_REQUEST='${SFTP}'`);
    expect(script.split(RUN_LINE)).toHaveLength(2);
    expect(script.split(SFTP_LINE)).toHaveLength(2);
    // nothing else in it starts a program with what the client sent
    expect(script.match(/\b(exec|eval|source)\b/g)).toEqual(['exec', 'exec']);
    expect(script.trimEnd().endsWith('\ndeny')).toBe(true);
    expect(script).not.toContain('\r');
  });

  it('the guide scopes every SSH change to the backup user, keeps the key file with root and never changes the firewall', () => {
    const block = /\n(Match User acevabackup\n(?: {4}.*\n)+)/.exec(guide)?.[1] ?? '';
    for (const line of ['AuthorizedKeysFile /etc/ssh/authorized_keys/%u', 'ForceCommand /usr/local/bin/aceva-backup-gate', 'PermitUserRC no', 'DisableForwarding yes']) expect(block).toContain(line);
    expect(guide).toContain('/etc/cron.deny');
    expect(guide).toContain('SECOND SSH session');
    expect(guide).toContain('never been run on a server');
    // no command block switches the firewall on or upgrades the packages of the shared server
    const commands = [...guide.matchAll(/```(?:bash|powershell)?\n([\s\S]*?)```/g)].map((m) => m[1]).join('\n');
    expect(commands).not.toMatch(/ufw (enable|allow|limit|deny|reset|default)|apt(-get)? +(upgrade|dist-upgrade|full-upgrade|install)|unattended-upgrades/);
  });
});

describe.skipIf(!BASH)('the gate script, run by bash', () => {
  let stub: string;

  beforeAll(() => {
    stub = join(mkdtempSync(join(tmpdir(), 'aceva-gate-')), 'gate');
    writeFileSync(stub, script.replace(RUN_LINE, 'then printf "RUN %s" "$1"; exit 0; fi').replace(SFTP_LINE, 'then printf SFTP; exit 0; fi'));
    execFileSync(BASH!, ['-n', stub]); // the whole script parses
  });

  const ask = (command: string): { code: number | null; out: string; err: string } => {
    const result = spawnSync(BASH!, ['-p', stub], { env: { ...process.env, SSH_ORIGINAL_COMMAND: command }, encoding: 'utf8', timeout: 20_000 });
    return { code: result.status, out: result.stdout, err: result.stderr };
  };

  it('knows all three backup folders the program uses', () => {
    for (const folder of REMOTE_FOLDERS) expect(script).toContain(`'$ROOT/${folder}'`);
  });

  it('runs every command the program sends, exactly as it was sent', () => {
    for (const command of SENT) expect(ask(command), command).toMatchObject({ code: 0, out: `RUN ${command}` });
  }, 120_000);

  it('hands a file transfer to the SFTP program', () => {
    expect(ask(SFTP)).toMatchObject({ code: 0, out: 'SFTP' });
  });

  it('refuses everything else, with exit code 126 and nothing run', () => {
    for (const [what, command] of REFUSED) {
      const answer = ask(command);
      expect(answer, what).toMatchObject({ code: 126, out: '' });
      expect(answer.err, what).toContain('aceva-backup-gate: refused');
    }
  }, 120_000);
});
