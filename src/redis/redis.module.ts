import {
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { createClient } from 'redis';

type ClosableRedisClient = Pick<
  ReturnType<typeof createClient>,
  'isOpen' | 'isReady' | 'close' | 'destroy'
>;
import { withTimeout } from '../common/with-timeout';
import { REDIS_CLIENT } from './redis.constants';
import { RateLimitService } from './rate-limit.service';

export { REDIS_CLIENT };

const PING_INTERVAL_MS = 2000;
const SOCKET_TIMEOUT_MS = 6000;
const logger = new Logger('Redis');

/**
 * Closes the shared client when the app stops (SIGTERM on Cloud Run,
 * app.close() in tests). Without it the socket, or a pending reconnect,
 * keeps the Node process alive.
 */
@Injectable()
export class RedisShutdownService implements OnApplicationShutdown {
  private readonly logger = new Logger(RedisShutdownService.name);

  constructor(
    @Inject(REDIS_CLIENT) private readonly client: ClosableRedisClient,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    if (!this.client.isOpen) return;
    // Still reconnecting: nothing to flush, and close() would wait for a
    // connection that may never come.
    if (!this.client.isReady) {
      this.client.destroy();
      return;
    }
    try {
      // Graceful: lets in-flight commands finish first.
      await this.client.close();
    } catch (error) {
      this.logger.warn(
        `Redis close failed (${error instanceof Error ? error.message : 'unknown error'}); destroying the socket`,
      );
      this.client.destroy();
    }
  }
}

@Global()
@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: REDIS_CLIENT,
      useFactory: connectRedis,
      inject: [ConfigService],
    },
    RateLimitService,
    RedisShutdownService,
  ],
  exports: [REDIS_CLIENT, RateLimitService],
})
export class RedisModule {}

/**
 * Connects the shared client. It keeps reconnecting for as long as the app
 * runs: callers check `isReady` and work without Redis in the meantime.
 */
export async function connectRedis(configService: ConfigService) {
  const number = (key: string, fallback: number) =>
    positiveInteger(configService.get<string>(key), fallback);
  const host = configService.get<string>('REDIS_HOST', 'localhost');
  const port = configService.get<number>('REDIS_PORT', 6379);
  const connectTimeout = number('REDIS_CONNECT_TIMEOUT_MS', 5000);
  let redisUrl = configService.get<string>('REDIS_URL');

  // If REDIS_HOST accidentally contains the full URL (common when pasting cloud URLs)
  if (
    !redisUrl &&
    (host.startsWith('redis://') || host.startsWith('rediss://'))
  ) {
    redisUrl = host;
  }

  const client = createClient({
    url: redisUrl || `redis://${host}:${port}`,
    // A frozen server keeps the socket open without answering. The ping gives
    // a healthy but idle connection traffic, so silence means it is gone.
    pingInterval: PING_INTERVAL_MS,
    socket: {
      connectTimeout,
      socketTimeout: SOCKET_TIMEOUT_MS,
      reconnectStrategy: createRedisReconnectStrategy(
        number('REDIS_RECONNECT_MAX_DELAY_MS', 5000),
      ),
    },
  });

  // One line per outage, not one per reconnect attempt.
  let available: boolean | null = null;
  client.on('error', (error: unknown) => {
    if (available === false) return;
    available = false;
    logger.warn(
      `Redis is unavailable (${error instanceof Error ? error.message : 'unknown error'}); reconnecting`,
    );
  });
  client.on('ready', () => {
    if (available === false) logger.log('Redis is available again');
    available = true;
  });

  const required =
    configService.get<string>('REDIS_REQUIRED', 'false') === 'true';
  // connect() settles only once connected: every failure is retried.
  const connecting = client.connect();
  connecting.catch(() => undefined);
  const connected = await withTimeout(
    connecting.then(() => true),
    required
      ? number('REDIS_STARTUP_TIMEOUT_MS', 60_000)
      : Math.min(connectTimeout, 5000),
  ).catch(() => false);
  if (!connected && required) {
    client.destroy();
    throw new Error('Redis did not answer and REDIS_REQUIRED is true');
  }
  return client;
}

export function createRedisReconnectStrategy(
  maxDelayMs: number,
): (retries: number) => number {
  return (retries: number) =>
    Math.min(100 * 2 ** Math.min(retries, 10), maxDelayMs);
}

function positiveInteger(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}
