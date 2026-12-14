// Read only. Which database updates does a new version have that the database does not?
//   node check-migrations.mjs <new version folder> <version folder that has its packages installed>
// Exit 0: none are missing. 3: some are (their names are printed). 1: the database could not be asked.
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const [incoming, installed] = process.argv.slice(2);
const { Client } = createRequire(join(installed, 'backend', 'package.json'))('pg');
const expected = readdirSync(join(incoming, 'backend', 'prisma', 'migrations'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 20_000 });
try {
  await client.connect();
  await client.query('begin read only');
  const { rows } = await client.query(
    'select migration_name from _prisma_migrations where finished_at is not null and rolled_back_at is null',
  );
  await client.query('commit');
  const applied = new Set(rows.map((row) => row.migration_name));
  const missing = expected.filter((name) => !applied.has(name));
  if (missing.length > 0) {
    console.log(missing.join(', '));
    process.exitCode = 3;
  }
} catch (error) {
  console.error('database check failed:', error.code ?? '', error.message);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
