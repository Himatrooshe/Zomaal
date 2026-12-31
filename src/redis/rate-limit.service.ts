import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { RedisClientType } from 'redis';
import { PrismaService } from '../prisma/prisma.service';
import { withTimeout } from '../common/with-timeout';
import { REDIS_CLIENT, REDIS_COMMAND_TIMEOUT_MS } from './redis.constants';

// Expired Postgres buckets are swept on roughly 1 in this many hits.
const CLEANUP_EVERY = 100;

/**
 * Fixed-window counters for abuse-sensitive endpoints (OTP sends, logins).
 * Uses Redis when it is connected, and an atomic Postgres upsert otherwise,
 * so limits never silently switch off when Redis is absent.
 */
@Injectable()
export class RateLimitService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: RedisClientType,
  ) {}

  async assert(
    key: string,
    limit: number,
    windowSeconds: number,
    message: string,
  ): Promise<void> {
    const count =
      (await this.hitRedis(key, windowSeconds)) ??
      (await this.hitDatabase(key, windowSeconds));

    if (count > limit) {
      throw new HttpException(message, HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  async clear(key: string): Promise<void> {
    // Both: hits may have been counted in either while Redis came and went.
    if (this.redis.isReady) {
      await withTimeout(this.redis.del(key), REDIS_COMMAND_TIMEOUT_MS).catch(
        () => undefined,
      );
    }
    await this.prisma.rateLimitBucket.deleteMany({ where: { key } });
  }

  /** Null when Redis is away or does not answer in time. */
  private async hitRedis(
    key: string,
    windowSeconds: number,
  ): Promise<number | null> {
    if (!this.redis.isReady) return null;
    try {
      return await withTimeout(
        // Sent together: a key whose expiry got lost would count for ever.
        Promise.all([
          this.redis.incr(key),
          this.redis.expire(key, windowSeconds, 'NX'),
        ]).then(([count]) => count),
        REDIS_COMMAND_TIMEOUT_MS,
      );
    } catch {
      return null;
    }
  }

  private async hitDatabase(key: string, windowSeconds: number) {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + windowSeconds * 1000);

    const rows = await this.prisma.$queryRaw<{ count: number }[]>`
      INSERT INTO "RateLimitBucket" ("key", "count", "expiresAt")
      VALUES (${key}, 1, ${expiresAt})
      ON CONFLICT ("key") DO UPDATE SET
        "count" = CASE WHEN "RateLimitBucket"."expiresAt" <= ${now}
          THEN 1 ELSE "RateLimitBucket"."count" + 1 END,
        "expiresAt" = CASE WHEN "RateLimitBucket"."expiresAt" <= ${now}
          THEN EXCLUDED."expiresAt" ELSE "RateLimitBucket"."expiresAt" END
      RETURNING "count"`;

    if (Math.random() * CLEANUP_EVERY < 1) {
      await this.prisma.rateLimitBucket
        .deleteMany({ where: { expiresAt: { lte: now } } })
        .catch(() => undefined);
    }

    return Number(rows[0]?.count ?? 0);
  }
}
