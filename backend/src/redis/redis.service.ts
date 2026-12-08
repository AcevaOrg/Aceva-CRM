import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import Redis from 'ioredis';
import { ENV } from '../config/config.module';
import { redisOn, type Env } from '../config/env';

/**
 * The one Redis connection. Redis is the FAST copy of session data; PostgreSQL stays the permanent record.
 * If Redis is down, commands fail fast (no waiting queue) and callers fall back to PostgreSQL.
 *
 * REDIS=off (development only, refused in production): the client is closed before it ever connects, so no connection,
 * retry or connection warning ever happens, and every command fails at once with "Connection is closed". Callers check
 * `enabled` to skip Redis quietly instead of logging a failure on every request.
 */
@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Redis');
  readonly client: Redis;
  /** Prefix for every key, so tests (and other apps) never touch each other's data. */
  readonly prefix: string;
  /** False when REDIS=off: Redis is deliberately not used (not the same as "down for now"). */
  readonly enabled: boolean;

  constructor(@Inject(ENV) env: Env) {
    this.prefix = env.REDIS_KEY_PREFIX;
    this.enabled = redisOn(env);
    this.client = new Redis(env.REDIS_URL, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      retryStrategy: (times) => Math.min(times * 500, 5000),
    });
    this.client.on('error', (error) => this.logger.warn(`Redis error: ${error.message}`));
    // Never connected (lazyConnect) and closed for good: a closed client does not reconnect when a command is sent.
    if (!this.enabled) this.client.disconnect();
  }

  async onModuleInit(): Promise<void> {
    if (!this.enabled) {
      this.logger.warn(
        'REDIS=off (development only): no Redis connection. Sessions are checked in PostgreSQL only; live updates, presence and realtime sockets are off.',
      );
      return;
    }
    try {
      await this.client.connect();
    } catch (error) {
      this.logger.warn(`Could not connect to Redis at start-up (sessions fall back to PostgreSQL): ${(error as Error).message}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.client.disconnect();
  }

  key(name: string): string {
    return `${this.prefix}${name}`;
  }

  get isReady(): boolean {
    return this.client.status === 'ready';
  }
}
