// Run on the PC. Puts the two values the server needs on the clipboard, one at a time, without showing them.
//   node deploy/staging/copy-secrets.mjs
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { parseEnv } from 'node:util';

const env = parseEnv(readFileSync(new URL('../../backend/.env', import.meta.url), 'utf8'));
const copy = (text) => {
  if (spawnSync('clip', { input: text }).status !== 0) throw new Error('Could not use the clipboard');
};

const terminal = createInterface({ input: process.stdin, output: process.stdout });
for (const [number, name] of [[1, 'DATABASE_URL'], [2, 'DATA_ENCRYPTION_KEY']]) {
  if (!env[name]) throw new Error(`${name} is not set in backend/.env`);
  copy(env[name]);
  await terminal.question(
    `\n${number}) ${name} is now copied (not shown).\n   In the SERVER window: paste it at prompt ${number} and press Enter.\n   Then come back HERE and press Enter. `,
  );
}
copy(' ');
terminal.close();
console.log('\nDone. The clipboard is cleared. If Windows clipboard history (Windows+V) is on, clear it as well.');
