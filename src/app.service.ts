import {
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { RedisClientType } from 'redis';
import { withTimeout } from './common/with-timeout';
import { PrismaService } from './prisma/prisma.service';
import { REDIS_CLIENT } from './redis/redis.constants';

const READINESS_TIMEOUT_MS = 2000;

@Injectable()
export class AppService {
  private readonly logger = new Logger(AppService.name);
  private checking: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: RedisClientType,
  ) {}

  getHello(): string {
    return 'Hello Zomaal!';
  }

  async getReadiness(): Promise<{ status: 'ok' }> {
    // The route is public: simultaneous calls share one check, so probing a
    // frozen database cannot use up its connections.
    this.checking ??= withTimeout(
      this.checkDependencies(),
      READINESS_TIMEOUT_MS,
    ).finally(() => {
      this.checking = null;
    });
    try {
      await this.checking;
    } catch (error) {
      this.logger.warn(
        `Not ready: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      throw new ServiceUnavailableException({ status: 'unavailable' });
    }
    return { status: 'ok' };
  }

  private async checkDependencies(): Promise<void> {
    const redis = this.redis.isReady
      ? this.redis.ping()
      : Promise.reject(new Error('Redis is not connected'));
    await Promise.all([this.prisma.$queryRaw`SELECT 1`, redis]);
  }
}
