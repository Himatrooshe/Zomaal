import { ConfigService } from '@nestjs/config';
import type { RedisClientType } from 'redis';
import { connect, createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import { RateLimitService } from '../src/redis/rate-limit.service';
import { connectRedis } from '../src/redis/redis.module';
import { PrismaService } from '../src/prisma/prisma.service';

/** A tiny Redis: answers INCR/PING/HELLO, or goes silent while `frozen`. */
async function fakeRedis(port = 0) {
  const state = { frozen: false, incr: 0 };
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => sockets.delete(socket));
    socket.on('data', (data) => {
      if (state.frozen) return;
      const commands = data
        .toString()
        .split(/(?=\*\d+\r\n)/)
        .filter(Boolean);
      for (const command of commands) {
        const name = command.split('\r\n')[2]?.toUpperCase();
        if (name === 'INCR') socket.write(`:${++state.incr}\r\n`);
        else if (name === 'PING') socket.write('+PONG\r\n');
        else if (name === 'HELLO') socket.write('%1\r\n+proto\r\n:3\r\n');
        else socket.write('+OK\r\n');
      }
    });
  });
  await new Promise<void>((done) => server.listen(port, '127.0.0.1', done));
  return {
    state,
    port: (server.address() as AddressInfo).port,
    close: async () => {
      sockets.forEach((socket) => socket.destroy());
      await new Promise((done) => server.close(done));
    },
  };
}

const config = (values: Record<string, string>) =>
  ({
    get: (key: string, fallback?: unknown) => values[key] ?? fallback,
  }) as unknown as ConfigService;

const until = async (check: () => boolean, ms: number) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end)
    await new Promise((done) => setTimeout(done, 50));
  return check();
};

describe('when Redis or PostgreSQL stops answering', () => {
  const cleanup: Array<() => unknown> = [];
  afterEach(async () => {
    for (const run of cleanup.splice(0).reverse()) await run();
  });

  const limiter = (redis: unknown) => {
    const database = {
      $queryRaw: jest.fn().mockResolvedValue([{ count: 1 }]),
      rateLimitBucket: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };
    return {
      database,
      limits: new RateLimitService(database as never, redis as RedisClientType),
    };
  };

  it('counts in PostgreSQL within 2 seconds when Redis is frozen, then returns', async () => {
    const redis = await fakeRedis();
    cleanup.push(redis.close);
    const client = await connectRedis(
      config({ REDIS_URL: `redis://127.0.0.1:${redis.port}` }),
    );
    cleanup.push(() => client.destroy());
    const { limits, database } = limiter(client);
    await limits.assert('login', 5, 60, 'slow down');
    expect(redis.state.incr).toBe(1);

    redis.state.frozen = true;
    const started = Date.now();
    await limits.assert('login', 5, 60, 'slow down');
    expect(Date.now() - started).toBeLessThan(2000);
    expect(database.$queryRaw).toHaveBeenCalledTimes(1);
    // The dead connection is dropped, so later calls do not wait at all.
    expect(await until(() => !client.isReady, 10_000)).toBe(true);

    redis.state.frozen = false;
    expect(await until(() => client.isReady, 15_000)).toBe(true);
  }, 40_000);

  it('starts without Redis when it is optional and connects once it is back', async () => {
    const redis = await fakeRedis();
    const { port } = redis;
    await redis.close();
    const started = Date.now();
    const client = await connectRedis(
      config({ REDIS_URL: `redis://127.0.0.1:${port}` }),
    );
    cleanup.push(() => client.destroy());
    expect(Date.now() - started).toBeLessThan(7000);
    expect(client.isReady).toBe(false);

    const back = await fakeRedis(port);
    cleanup.push(back.close);
    expect(await until(() => client.isReady, 15_000)).toBe(true);
  }, 40_000);

  it('refuses to start without a required Redis', async () => {
    const redis = await fakeRedis();
    await redis.close();
    await expect(
      connectRedis(
        config({
          REDIS_URL: `redis://127.0.0.1:${redis.port}`,
          REDIS_REQUIRED: 'true',
          REDIS_STARTUP_TIMEOUT_MS: '1000',
        }),
      ),
    ).rejects.toThrow('Redis did not answer');
  }, 20_000);

  const databaseUrl = process.env.OUTAGE_TEST_DATABASE_URL;
  (databaseUrl ? it : it.skip)(
    'gives up on a frozen PostgreSQL and works again afterwards',
    async () => {
      const target = new URL(databaseUrl!);
      let frozen = false;
      const pairs: Socket[] = [];
      const server = createServer((inbound) => {
        const outbound = connect(Number(target.port), target.hostname);
        pairs.push(inbound, outbound);
        for (const [from, to] of [
          [inbound, outbound],
          [outbound, inbound],
        ]) {
          from.on('error', () => undefined);
          from.on('close', () => to.destroy());
          from.on('data', (data) => {
            if (!frozen) to.write(data);
          });
        }
      });
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
      cleanup.push(() => {
        pairs.forEach((socket) => socket.destroy());
        server.close();
      });
      const viaProxy = new URL(databaseUrl!);
      viaProxy.port = String((server.address() as AddressInfo).port);
      const previous = process.env;
      process.env = {
        ...previous,
        DATABASE_URL: viaProxy.toString(),
        DATABASE_CONNECTION_TIMEOUT_MS: '500',
        DATABASE_STATEMENT_TIMEOUT_MS: '1000',
      };
      const prisma = new PrismaService();
      process.env = previous;
      cleanup.push(() => prisma.$disconnect());
      const ask = () => prisma.$queryRaw`SELECT 1 AS ok`;
      await expect(ask()).resolves.toEqual([{ ok: 1 }]);
      await expect(prisma.$queryRaw`SHOW jit`).resolves.toEqual([
        { jit: 'off' },
      ]);
      // The server itself stops a statement that runs too long.
      await expect(prisma.$queryRaw`SELECT pg_sleep(3)`).rejects.toThrow(
        /statement timeout/,
      );

      frozen = true;
      for (const work of [
        ask,
        ask,
        () => prisma.$transaction((tx) => tx.$queryRaw`SELECT 1`),
      ]) {
        const started = Date.now();
        await expect(work()).rejects.toThrow();
        expect(Date.now() - started).toBeLessThan(9000);
      }
      frozen = false;
      await expect(ask()).resolves.toEqual([{ ok: 1 }]);
    },
    40_000,
  );
});
