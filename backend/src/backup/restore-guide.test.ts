import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { anchorHint, createdbArgs, encodingProblem } from '../../scripts/backup-restore';

/**
 * The commands a person copies from the restore guide (and from the hand-check sheet) must never put the backup key or a database
 * password into a typed command: Windows PowerShell saves every typed line, in plain text, in the history file of the user's profile.
 */
const GUIDES = ['RESTORE.md', 'M12-ACCEPTANCE.md'] as const;

const guide = (name: string): string => readFileSync(resolve(process.cwd(), '../docs', name), 'utf8');
const powershellBlocks = (text: string): string[] => [...text.matchAll(/```powershell\r?\n([\s\S]*?)```/g)].map((m) => m[1]);

describe.each(GUIDES)('%s: secrets are asked for, never typed into a command', (name) => {
  const blocks = powershellBlocks(guide(name));
  const commands = blocks.join('\n');

  it('no command writes the key or a password as a value, and no database address carries one', () => {
    expect(blocks.length).toBeGreaterThan(0);
    expect(commands).not.toMatch(/\$env:(BACKUP_ENCRYPTION_KEY|DATA_ENCRYPTION_KEY|PGPASSWORD)\s*=\s*['"]/i);
    expect(commands).not.toMatch(/postgres(?:ql)?:\/\/[^\s'"@/:]+:[^\s'"@/]+@/i);
  });

  it('history saving is switched off before the first secret is asked for, and each secret is read hidden', () => {
    const off = commands.indexOf('Set-PSReadLineOption -HistorySaveStyle SaveNothing');
    const asked = commands.indexOf('Read-Host');
    expect(off).toBeGreaterThanOrEqual(0);
    expect(asked).toBeGreaterThan(off);
    for (const line of commands.split('\n').filter((l) => l.includes('Read-Host'))) expect(line).toContain('-AsSecureString');
  });
});

describe('RESTORE.md', () => {
  it('says why, and ends by taking the secrets out of the window', () => {
    const text = guide('RESTORE.md');
    expect(text).toContain('ConsoleHost_history.txt');
    expect(powershellBlocks(text).join('\n')).toContain('Remove-Item Env:BACKUP_ENCRYPTION_KEY, Env:PGPASSWORD');
  });

  it('on a new server: makes the application role with a hidden password prompt, and every database it creates is UTF8', () => {
    const commands = powershellBlocks(guide('RESTORE.md')).join('\n').split('\n');
    expect(commands.filter((l) => l.includes('createuser.exe'))).toEqual([expect.stringContaining('--pwprompt aceva_app')]);
    const creates = commands.filter((l) => l.includes('createdb.exe'));
    expect(creates.length).toBeGreaterThan(0);
    for (const line of creates) expect(line).toContain('-E UTF8 -T template0');
  });
});

/** Found by restoring onto a freshly set up server: PostgreSQL on Windows without a named encoding makes WIN1252 databases. */
describe('the restore script and a new server', () => {
  it('--create makes a UTF8 database from template0, with the database name last', () => {
    expect(createdbArgs(['--host=h'], 'aceva_restore_test')).toEqual(['--host=h', '--encoding=UTF8', '--template=template0', 'aceva_restore_test']);
  });

  it('only a UTF8 database may take a copy, and the refusal says how to make one', () => {
    expect(encodingProblem('aceva_restore_test', 'UTF8')).toBeNull();
    for (const encoding of ['WIN1252', 'SQL_ASCII', 'LATIN1']) {
      const text = encodingProblem('aceva_restore_test', encoding);
      expect(text).toContain(`uses the encoding ${encoding}, but the application needs UTF8`);
      expect(text).toContain('--encoding=UTF8 --template=template0');
      expect(text).toContain('Nothing was restored');
    }
  });

  it('sends the person to the query of the guide for the audit anchor, not to the screen (which shows copied checks)', () => {
    expect(anchorHint(157)).toContain('row 157');
    expect(anchorHint(157)).toContain('psql query in docs/RESTORE.md, section 4');
    expect(anchorHint(157)).not.toContain('check it with the audit');
    expect(powershellBlocks(guide('RESTORE.md')).join('\n')).toContain('FROM audit_chain WHERE seq = <headSeq>');
  });
});
