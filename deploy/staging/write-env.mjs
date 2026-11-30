// Writes the API's settings file on the server from two values the person pasted. Never prints a value.
import { writeFileSync, chmodSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

const out = process.argv[2];
const { INPUT_DB = '', INPUT_KEY = '', REDIS_PASSWORD = '', SITE = '' } = process.env;

const stop = (why) => {
  console.error(`Settings not written: ${why}`);
  process.exit(1);
};
// A browser terminal can wrap pasted text in hidden markers, and a whole "NAME=value" line may be pasted.
const clean = (value) =>
  value
    .replace(/\u001b\[20[01]~/g, '')
    .replace(/[\r\n]/g, '')
    .trim()
    .replace(/^(DATABASE_URL|DATA_ENCRYPTION_KEY)\s*=\s*/, '')
    .replace(/^"(.*)"$/, '$1')
    .replace(/^'(.*)'$/, '$1')
    .trim();

const database = clean(INPUT_DB);
const key = clean(INPUT_KEY);
let url;
try {
  url = new URL(database);
} catch {
  stop('value 1 is not a database address');
}
if (!/^postgres(ql)?:$/.test(url.protocol)) stop('value 1 must start with postgresql://');
if (!/\.supabase\.(com|co)$/.test(url.hostname)) stop('value 1 is not a Supabase address');
if (!url.password) stop('value 1 has no password');
if (/\s/.test(database)) stop('value 1 contains a space');
if (Buffer.from(key, 'base64').length !== 32) stop('value 2 is not a 32-byte key (check that you pasted DATA_ENCRYPTION_KEY)');
if (!/^[0-9a-f]{20,}$/.test(REDIS_PASSWORD.trim())) stop('the Redis password file is not as expected');
if (!SITE) stop('no site name');

// The certificate lives in another place on the server than on the PC.
const params = [...url.searchParams].filter(([name]) => !/^ssl/i.test(name));
const query = params.map(([name, value]) => `${name}=${encodeURIComponent(value)}`);
query.push('sslmode=verify-full', 'sslrootcert=/etc/aceva/supabase-ca.crt');
const address = `${database.split('?')[0]}?${query.join('&')}`;

const lines = [
  'NODE_ENV=production',
  'PORT=4000',
  `CORS_ORIGIN=https://${SITE}`,
  `APP_URL=https://${SITE}`,
  `DATABASE_URL=${address}`,
  `REDIS_URL=redis://:${REDIS_PASSWORD.trim()}@127.0.0.1:6379`,
  `DATA_ENCRYPTION_KEY=${key}`,
  `SALES_DNC_HMAC_KEY=${randomBytes(32).toString('base64')}`,
  'SALES_DNC_HMAC_KEY_ID=v1',
  'FILE_STORAGE_ROOT=/var/lib/aceva/files',
  'CLAMD_HOST=127.0.0.1',
  'CLAMD_PORT=3310',
  'TRUST_PROXY=1',
  '# Test mail catcher. Until one is installed, mails wait and are retried; nothing reaches a real person.',
  'SMTP_HOST=127.0.0.1',
  'SMTP_PORT=1025',
  'SMTP_SECURE=false',
  'MAIL_FROM="Aceva <no-reply@acevatech.com>"',
  'GEOIP_RANGES=',
];
writeFileSync(out, `${lines.join('\n')}\n`, { mode: 0o600 });
chmodSync(out, 0o600);
console.log('settings file written (values are not shown)');
