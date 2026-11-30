// Read-only: connects with the API's own settings and compares the database with the code's migrations.
// Run from the backend folder.
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const { Client } = createRequire(`${process.cwd()}/package.json`)('pg');
const expected = readdirSync('prisma/migrations', { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);

const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 20_000 });
try {
  await client.connect();
  await client.query('begin read only');
  const { rows } = await client.query(
    'select migration_name from _prisma_migrations where finished_at is not null and rolled_back_at is null',
  );
  await client.query('commit');
  const applied = new Set(rows.map((r) => r.migration_name));
  const missing = expected.filter((name) => !applied.has(name));
  console.log(`database connected: ${applied.size} updates applied, the code has ${expected.length}`);
  if (missing.length > 0) {
    console.error(`These updates are not in the database yet (nothing was changed): ${missing.join(', ')}`);
    process.exitCode = 1;
  }
} catch (error) {
  console.error('database check failed:', error.code ?? '', error.message);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
