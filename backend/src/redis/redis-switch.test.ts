import { createServer, type Server } from 'node:net';
import { Logger } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { baseEnv } from '../../test/helpers/base-env';
import { RedisSessionStore, type CachedSession } from '../auth/session/session-store';
import { CommsRealtimeOutboxConsumer } from '../comms/realtime/comms-realtime.consumer';
import { CommsRealtimePublisher } from '../comms/realtime/comms-realtime.publisher';
import type { OutboxConsumerDefinition } from '../events/outbox-consumer-runner.service';
import { RealtimeBus } from './realtime-bus.service';
import { RedisService } from './redis.service';

/**
 * REDIS=off (development without a Redis server) against REDIS=on (the default, and the only value production accepts).
 * A local stand-in server counts connection attempts and closes each one at once (like a Redis that is not there), so no
 * real Redis is needed and nothing outside this computer is touched.
 */
let server: Server;
let port = 0;
let connections = 0;
const services: RedisService[] = [];
const buses: RealtimeBus[] = [];

beforeAll(async () => {
  server = createServer((socket) => {
    connections++;
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as { port: number }).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  connections = 0;
  warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

afterEach(async () => {
  for (const bus of buses.splice(0)) await bus.onModuleDestroy();
  for (const redis of services.splice(0)) await redis.onModuleDestroy();
  warn.mockRestore();
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const warnings = () => warn.mock.calls.map((call: unknown[]) => String(call[0]));
const PRODUCTION = { NODE_ENV: 'production', SALES_DNC_HMAC_KEY: Buffer.alloc(32, 3).toString('base64') };

function redis(overrides: Record<string, string> = {}): RedisService {
  const service = new RedisService(baseEnv({ REDIS_URL: `redis://127.0.0.1:${port}`, ...overrides }));
  services.push(service);
  return service;
}

function bus(service: RedisService): RealtimeBus {
  const relay = new RealtimeBus(service);
  buses.push(relay);
  return relay;
}

const session: CachedSession = {
  id: 's1',
  employeeId: 'e1',
  empId: 'ACV-0004',
  createdAt: 0,
  lastActiveAt: 0,
  absoluteExpiresAt: 1,
  rememberMe: false,
  twoFactorVerified: true,
  csrfHash: 'h',
  pgSyncedAt: 0,
};

describe('REDIS=off (development only)', () => {
  it('starts without a Redis server: never connects, never retries, one clear start-up notice and no error spam', async () => {
    const service = redis({ REDIS: 'off' });
    expect(service.enabled).toBe(false);
    expect(service.client.status).toBe('end');
    await service.onModuleInit();
    expect(service.isReady).toBe(false);

    // A command fails at once and does NOT open a connection (an ioredis client that was only lazy would connect here).
    const started = Date.now();
    await expect(service.client.get('anything')).rejects.toThrow(/Connection is closed/);
    expect(Date.now() - started).toBeLessThan(500);

    await pause(300); // longer than the first retry delay would be
    expect(connections).toBe(0);
    expect(service.client.status).toBe('end');
    expect(warnings().filter((w) => w.startsWith('Redis error'))).toEqual([]);
    expect(warnings().filter((w) => w.startsWith('REDIS=off'))).toHaveLength(1);
  });

  it('the realtime relay is off, not faked: no subscriber, not ready, and publishing reports that nothing was sent', async () => {
    const service = redis({ REDIS: 'off' });
    const relay = bus(service);
    await relay.onModuleInit();
    relay.on('comms', () => undefined); // modules still register their handlers without error

    expect(relay.enabled).toBe(false);
    expect(relay.ready).toBe(false);
    expect(await relay.publish('comms', { kind: 'conversation', conversationId: 'c1' })).toBe(false);

    await pause(300);
    expect(connections).toBe(0);
    expect(warnings().filter((w) => w.startsWith('Realtime relay is off'))).toHaveLength(1);
    expect(warnings().filter((w) => w.startsWith('Relay'))).toEqual([]); // no per-publish or connection warnings
  });

  it('sessions skip Redis quietly (PostgreSQL is the record): no Redis call and no warning per request', async () => {
    const service = redis({ REDIS: 'off' });
    const get = vi.spyOn(service.client, 'get');
    const set = vi.spyOn(service.client, 'set');
    const del = vi.spyOn(service.client, 'del');
    const store = new RedisSessionStore(service);

    expect(await store.get('hash')).toBeNull();
    await store.set('hash', session, 60);
    await store.delete('hash');

    expect(get).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
    expect(warnings()).toEqual([]);
  });

  it('the live-delivery safety net reports "off" and does not retry the outbox event', async () => {
    const service = redis({ REDIS: 'off' });
    const publisher = new CommsRealtimePublisher(bus(service), service);
    const signal = { kind: 'message', conversationId: 'c1', messageId: 'm1', created: true } as const;
    expect(await publisher.resendIfNotRelayed('00000000-0000-4000-8000-000000000001', signal)).toBe('off');

    let handle: OutboxConsumerDefinition['handle'] | undefined;
    const runner = { register: (d: OutboxConsumerDefinition) => (handle = d.handle) };
    new CommsRealtimeOutboxConsumer(runner as never, publisher, { now: () => new Date() } as never).onModuleInit();
    const event = {
      id: '00000000-0000-4000-8000-000000000002',
      type: 'comms.message.created',
      version: 1,
      occurredAt: new Date().toISOString(),
      actor: 'ACV-0004',
      payload: { conversationId: 'c1', messageId: 'm1' },
    };
    await expect(handle!(event as never, {} as never)).resolves.toBeUndefined(); // a throw would mean "retry later"
  });
});

describe('REDIS=on (the default; unchanged, and the only value production accepts)', () => {
  it('uses the same client settings in both modes', () => {
    const on = redis();
    const off = redis({ REDIS: 'off' });
    for (const service of [on, off]) {
      expect(service.client.options.lazyConnect).toBe(true);
      expect(service.client.options.enableOfflineQueue).toBe(false);
      expect(service.client.options.maxRetriesPerRequest).toBe(1);
    }
    expect(on.enabled).toBe(true);
    expect(on.client.status).toBe('wait'); // not closed: it connects at start-up
  });

  it('production keeps Redis on and connects at start-up; a missing Redis is still reported, and start-up still succeeds', async () => {
    const service = redis(PRODUCTION);
    expect(service.enabled).toBe(true);
    await service.onModuleInit();
    expect(connections).toBeGreaterThanOrEqual(1);
    expect(warnings().some((w) => w.startsWith('Could not connect to Redis at start-up'))).toBe(true);
    expect(warnings().some((w) => w.startsWith('REDIS=off'))).toBe(false);
  });

  it('the relay opens its own subscriber connection and reports a publish that failed', async () => {
    const service = redis(PRODUCTION);
    const relay = bus(service);
    await relay.onModuleInit();
    expect(connections).toBeGreaterThanOrEqual(1);
    expect(relay.enabled).toBe(true);
    expect(await relay.publish('comms', { kind: 'conversation', conversationId: 'c1' })).toBe(false);
    expect(warnings().some((w) => w.startsWith('Relay publish failed on comms'))).toBe(true);
  });

  it('a session read with Redis down still falls back to PostgreSQL with a warning, as before', async () => {
    const service = redis(PRODUCTION);
    const store = new RedisSessionStore(service);
    expect(await store.get('hash')).toBeNull();
    expect(warnings().some((w) => w.startsWith('Redis read failed, using PostgreSQL'))).toBe(true);
  });

  it('the safety net still asks to retry while Redis is down', async () => {
    const service = redis(PRODUCTION);
    const publisher = new CommsRealtimePublisher(bus(service), service);
    const signal = { kind: 'message', conversationId: 'c1', messageId: 'm1', created: true } as const;
    expect(await publisher.resendIfNotRelayed('00000000-0000-4000-8000-000000000003', signal)).toBe('failed');
  });
});
