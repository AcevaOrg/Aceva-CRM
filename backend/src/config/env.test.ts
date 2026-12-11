import { describe, expect, it } from 'vitest';
import { loadEnv, redisOn } from './env';

describe('environment validation', () => {
  it('accepts a minimal valid configuration and applies defaults', () => {
    const env = loadEnv({ DATABASE_URL: 'postgresql://u:p@localhost:5432/db', REDIS_URL: 'redis://127.0.0.1:6379', DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') });
    expect(env.PORT).toBe(4000);
    expect(env.NODE_ENV).toBe('development');
    expect(env.CORS_ORIGIN).toBe('http://localhost:3000');
    expect(env.DATABASE_POOL_MAX).toBe(10);
  });

  it('the database pool size can be made smaller (a second copy on a shared database), and must be a whole number from 1 to 50', () => {
    const base = { DATABASE_URL: 'postgresql://u:p@localhost:5432/db', REDIS_URL: 'redis://127.0.0.1:6379', DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') };
    expect(loadEnv({ ...base, DATABASE_POOL_MAX: '3' }).DATABASE_POOL_MAX).toBe(3);
    for (const bad of ['0', '51', '2.5', 'many']) expect(() => loadEnv({ ...base, DATABASE_POOL_MAX: bad }), bad).toThrow(/DATABASE_POOL_MAX/);
  });

  it('fails clearly when DATABASE_URL is missing', () => {
    expect(() => loadEnv({})).toThrow(/DATABASE_URL/);
  });

  it('rejects a DATABASE_URL that is not a PostgreSQL address', () => {
    expect(() => loadEnv({ DATABASE_URL: 'mysql://u:p@localhost/db' })).toThrow(/postgresql/);
  });

  it('requires Redis and an encryption key, and refuses an insecure session cookie in production', () => {
    const base = { DATABASE_URL: 'postgresql://u:p@localhost:5432/db', REDIS_URL: 'redis://127.0.0.1:6379', DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') };
    expect(() => loadEnv({ DATABASE_URL: base.DATABASE_URL })).toThrow(/REDIS_URL/);
    expect(() => loadEnv({ DATABASE_URL: base.DATABASE_URL, REDIS_URL: base.REDIS_URL })).toThrow(/DATA_ENCRYPTION_KEY/);
    expect(() => loadEnv({ ...base, DATA_ENCRYPTION_KEY: 'too-short' })).toThrow(/32 bytes/);
    // Production also needs the do-not-contact key (Module 15.4), so the production checks below include one.
    const prod = { ...base, NODE_ENV: 'production', SALES_DNC_HMAC_KEY: Buffer.alloc(32, 2).toString('base64') };
    expect(() => loadEnv({ ...prod, COOKIE_SECURE: 'false' })).toThrow(/Secure/);
    expect(loadEnv(prod).COOKIE_SECURE).toBeUndefined(); // defaults to Secure in production
  });

  it('Module 15.4: the do-not-contact key is its own 32-byte key, required in production, with checked previous keys', () => {
    const base = { DATABASE_URL: 'postgresql://u:p@localhost:5432/db', REDIS_URL: 'redis://127.0.0.1:6379', DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') };
    const key = Buffer.alloc(32, 2).toString('base64');
    const dev = loadEnv(base); // optional outside production (the list then refuses to work, 503)
    expect(dev.SALES_DNC_HMAC_KEY).toBeUndefined();
    expect(dev).toMatchObject({ SALES_DNC_HMAC_KEY_ID: 'v1', SALES_DNC_HMAC_PREVIOUS_KEYS: '' });
    expect(() => loadEnv({ ...base, NODE_ENV: 'production' })).toThrow(/SALES_DNC_HMAC_KEY/);
    expect(() => loadEnv({ ...base, SALES_DNC_HMAC_KEY: 'too-short' })).toThrow(/32 bytes/);
    expect(loadEnv({ ...base, SALES_DNC_HMAC_KEY: key, SALES_DNC_HMAC_KEY_ID: 'v2', SALES_DNC_HMAC_PREVIOUS_KEYS: `v1:${Buffer.alloc(32, 3).toString('base64')}` }).SALES_DNC_HMAC_KEY_ID).toBe('v2');
    expect(() => loadEnv({ ...base, SALES_DNC_HMAC_KEY: key, SALES_DNC_HMAC_PREVIOUS_KEYS: 'v1:short' })).toThrow(/SALES_DNC_HMAC_PREVIOUS_KEYS/);
    expect(() => loadEnv({ ...base, SALES_DNC_HMAC_KEY: key, SALES_DNC_HMAC_PREVIOUS_KEYS: `v1:${key}` })).toThrow(/both current and previous/);
  });

  it('Module 4 settings: safe defaults, a checked local city list, the dispatcher interval and the nightly schedule', () => {
    const base = { DATABASE_URL: 'postgresql://u:p@localhost:5432/db', REDIS_URL: 'redis://127.0.0.1:6379', DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') };
    const env = loadEnv(base);
    expect(env).toMatchObject({ GEOIP_RANGES: '', OUTBOX_DISPATCH_INTERVAL_MS: 5000, ACTIVITY_SUMMARY_SCHEDULE: 'on' });
    expect(loadEnv({ ...base, GEOIP_RANGES: '39.45.0.0/16=Karachi; 182.185.0.0/16=Lahore' }).GEOIP_RANGES).toContain('Karachi');
    expect(() => loadEnv({ ...base, GEOIP_RANGES: 'Karachi' })).toThrow(/GEOIP_RANGES/);
    expect(loadEnv({ ...base, OUTBOX_DISPATCH_INTERVAL_MS: '0', ACTIVITY_SUMMARY_SCHEDULE: 'off' })).toMatchObject({ OUTBOX_DISPATCH_INTERVAL_MS: 0, ACTIVITY_SUMMARY_SCHEDULE: 'off' });
    expect(() => loadEnv({ ...base, OUTBOX_DISPATCH_INTERVAL_MS: '-1' })).toThrow(/OUTBOX_DISPATCH_INTERVAL_MS/);
    expect(() => loadEnv({ ...base, ACTIVITY_SUMMARY_SCHEDULE: 'sometimes' })).toThrow(/ACTIVITY_SUMMARY_SCHEDULE/);
  });

  it('activity is recorded only between check-in and check-out unless it is switched off', () => {
    const base = { DATABASE_URL: 'postgresql://u:p@localhost:5432/db', REDIS_URL: 'redis://127.0.0.1:6379', DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') };
    expect(loadEnv(base).ACTIVITY_ONLY_WHEN_CHECKED_IN).toBe('on');
    expect(loadEnv({ ...base, ACTIVITY_ONLY_WHEN_CHECKED_IN: 'off' }).ACTIVITY_ONLY_WHEN_CHECKED_IN).toBe('off');
    expect(() => loadEnv({ ...base, ACTIVITY_ONLY_WHEN_CHECKED_IN: 'false' })).toThrow(/ACTIVITY_ONLY_WHEN_CHECKED_IN/);
  });

  it('Redis is on by default, can be switched off outside production only, and accepts only on or off', () => {
    const base = { DATABASE_URL: 'postgresql://u:p@localhost:5432/db', REDIS_URL: 'redis://127.0.0.1:6379', DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') };
    const prod = { ...base, NODE_ENV: 'production', SALES_DNC_HMAC_KEY: Buffer.alloc(32, 2).toString('base64') };
    expect(loadEnv(base).REDIS).toBe('on');
    expect(redisOn(loadEnv(base))).toBe(true);
    expect(redisOn(loadEnv({ ...base, REDIS: 'off' }))).toBe(false);
    expect(redisOn(loadEnv({ ...base, NODE_ENV: 'test', REDIS: 'off' }))).toBe(false);
    expect(redisOn(loadEnv(prod))).toBe(true);
    expect(() => loadEnv({ ...prod, REDIS: 'off' })).toThrow(/REDIS: Redis cannot be switched off in production/);
    expect(() => loadEnv({ ...base, REDIS: 'false' })).toThrow(/REDIS/);
    // Switching Redis off never relaxes the address check.
    expect(() => loadEnv({ ...base, REDIS: 'off', REDIS_URL: undefined })).toThrow(/REDIS_URL/);
  });

  it('rejects an invalid port and an unknown NODE_ENV', () => {
    const base = { DATABASE_URL: 'postgresql://u:p@localhost:5432/db', REDIS_URL: 'redis://127.0.0.1:6379', DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') };
    expect(() => loadEnv({ ...base, PORT: '99999' })).toThrow(/PORT/);
    expect(() => loadEnv({ ...base, NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
  });

  it('Module 12 backups: off by default with safe defaults, no key needed until they are switched on', () => {
    const base = { DATABASE_URL: 'postgresql://u:p@localhost:5432/db', REDIS_URL: 'redis://127.0.0.1:6379', DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') };
    const env = loadEnv(base);
    expect(env).toMatchObject({
      BACKUP_ENABLED: false,
      BACKUP_TARGET: 'local',
      BACKUP_LOCAL_DIR: './.local-backups',
      BACKUP_ENCRYPTION_KEY_ID: 'b1',
      BACKUP_PG_DUMP_PATH: 'pg_dump',
      BACKUP_PG_RESTORE_PATH: 'pg_restore',
    });
    expect(env.BACKUP_ENCRYPTION_KEY).toBeUndefined();
    expect(env.BACKUP_RESTORE_TEST_DATABASE_URL).toBeUndefined();
    // blank lines in .env mean "not set"
    expect(loadEnv({ ...base, BACKUP_ENCRYPTION_KEY: '', BACKUP_RESTORE_TEST_DATABASE_URL: '', BACKUP_ENCRYPTION_KEY_ID: '' })).toMatchObject({ BACKUP_ENCRYPTION_KEY_ID: 'b1' });
  });

  it('Module 12 backups: switching them on needs a backup key that differs from the data key', () => {
    const dataKey = Buffer.alloc(32, 1).toString('base64');
    const backupKey = Buffer.alloc(32, 2).toString('base64');
    const base = { DATABASE_URL: 'postgresql://u:p@localhost:5432/db', REDIS_URL: 'redis://127.0.0.1:6379', DATA_ENCRYPTION_KEY: dataKey };
    expect(() => loadEnv({ ...base, BACKUP_ENABLED: 'true' })).toThrow(/BACKUP_ENCRYPTION_KEY is required/);
    expect(() => loadEnv({ ...base, BACKUP_ENABLED: 'true', BACKUP_ENCRYPTION_KEY: dataKey })).toThrow(/must differ from DATA_ENCRYPTION_KEY/);
    expect(() => loadEnv({ ...base, BACKUP_ENCRYPTION_KEY: 'too-short' })).toThrow(/32 bytes/);
    expect(() => loadEnv({ ...base, BACKUP_ENABLED: 'yes' })).toThrow(/BACKUP_ENABLED/);
    expect(loadEnv({ ...base, BACKUP_ENABLED: 'true', BACKUP_ENCRYPTION_KEY: backupKey })).toMatchObject({ BACKUP_ENABLED: true, BACKUP_ENCRYPTION_KEY: backupKey });
    // a key that is set but not used yet is only checked for its length
    expect(loadEnv({ ...base, BACKUP_ENCRYPTION_KEY: backupKey }).BACKUP_ENABLED).toBe(false);
  });

  it('Module 12 backups: the restore-test database must be a scratch one, and the key id and folder are checked', () => {
    const base = { DATABASE_URL: 'postgresql://u:p@localhost:5432/db', REDIS_URL: 'redis://127.0.0.1:6379', DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') };
    const scratch = 'postgresql://u:p@localhost:5432/aceva_restore_test';
    expect(loadEnv({ ...base, BACKUP_RESTORE_TEST_DATABASE_URL: scratch }).BACKUP_RESTORE_TEST_DATABASE_URL).toBe(scratch);
    expect(() => loadEnv({ ...base, BACKUP_RESTORE_TEST_DATABASE_URL: 'postgresql://u:p@localhost:5432/aceva_dev' })).toThrow(/restore_test/);
    expect(() => loadEnv({ ...base, BACKUP_RESTORE_TEST_DATABASE_URL: 'mysql://u:p@localhost/aceva_restore_test' })).toThrow(/postgresql/);
    expect(() => loadEnv({ ...base, BACKUP_ENCRYPTION_KEY_ID: 'key id!' })).toThrow(/BACKUP_ENCRYPTION_KEY_ID/);
    expect(() => loadEnv({ ...base, BACKUP_TARGET: 's3' })).toThrow(/BACKUP_TARGET/);
    expect(loadEnv({ ...base, BACKUP_LOCAL_DIR: 'D:/aceva-backups' }).BACKUP_LOCAL_DIR).toBe('D:/aceva-backups');
  });
});
