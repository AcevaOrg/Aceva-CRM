import { Injectable, Logger } from '@nestjs/common';
import { RedisService } from '../../redis/redis.service';

/** What is kept in the fast store for each live session. */
export interface CachedSession {
  id: string;
  employeeId: string;
  empId: string;
  /** Milliseconds since 1970 (UTC). */
  createdAt: number;
  lastActiveAt: number;
  absoluteExpiresAt: number;
  rememberMe: boolean;
  twoFactorVerified: boolean;
  csrfHash: string;
  /** When PostgreSQL last received this session's last-active time. */
  pgSyncedAt: number;
  /**
   * Whether the last activity was on a finance screen (10-minute idle limit there, 30 elsewhere). Kept only in this fast
   * copy; unknown (undefined) when the session was rebuilt from PostgreSQL after Redis lost it.
   */
  financeActivity?: boolean;
  /**
   * True while the person has an open attendance session: the 2:00 AM sign-out is skipped (the 12-hour and idle limits still
   * apply). A mirror of `sessions.on_the_clock`, which is the record: the 2:00 AM decision is always confirmed there. Missing
   * (undefined) in copies cached before the field existed, which counts as false.
   */
  onTheClock?: boolean;
}

/**
 * The fast session store. Today: Redis. The permanent record is always the PostgreSQL `sessions` table;
 * this store only makes the per-request check quick. Methods return null/do nothing when the store is
 * unavailable, and the caller falls back to PostgreSQL.
 */
export abstract class SessionStore {
  abstract get(tokenHash: string): Promise<CachedSession | null>;
  abstract set(tokenHash: string, session: CachedSession, ttlSeconds: number): Promise<void>;
  abstract delete(tokenHash: string): Promise<void>;
}

@Injectable()
export class RedisSessionStore extends SessionStore {
  private readonly logger = new Logger('SessionStore');

  constructor(private readonly redis: RedisService) {
    super();
  }

  // REDIS=off: skipped quietly (PostgreSQL is the record anyway), instead of a "failed" warning on every request.
  async get(tokenHash: string): Promise<CachedSession | null> {
    if (!this.redis.enabled) return null;
    try {
      const raw = await this.redis.client.get(this.redis.key(`sess:${tokenHash}`));
      return raw ? (JSON.parse(raw) as CachedSession) : null;
    } catch (error) {
      this.logger.warn(`Redis read failed, using PostgreSQL: ${(error as Error).message}`);
      return null;
    }
  }

  async set(tokenHash: string, session: CachedSession, ttlSeconds: number): Promise<void> {
    if (!this.redis.enabled) return;
    try {
      await this.redis.client.set(this.redis.key(`sess:${tokenHash}`), JSON.stringify(session), 'EX', Math.max(1, Math.ceil(ttlSeconds)));
    } catch (error) {
      this.logger.warn(`Redis write failed: ${(error as Error).message}`);
    }
  }

  async delete(tokenHash: string): Promise<void> {
    if (!this.redis.enabled) return;
    try {
      await this.redis.client.del(this.redis.key(`sess:${tokenHash}`));
    } catch (error) {
      this.logger.warn(`Redis delete failed: ${(error as Error).message}`);
    }
  }
}
