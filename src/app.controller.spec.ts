import { ServiceUnavailableException } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';

describe('AppController', () => {
  const prisma = { $queryRaw: jest.fn() };
  const redis = { isReady: true, ping: jest.fn() };
  const controller = new AppController(
    new AppService(prisma as never, redis as never),
  );
  const never = () => new Promise(() => undefined);

  beforeEach(() => {
    redis.isReady = true;
    redis.ping.mockReset().mockResolvedValue('PONG');
    prisma.$queryRaw.mockReset().mockResolvedValue([{ ok: 1 }]);
  });

  it('health stays a plain liveness answer whatever happens', () => {
    redis.isReady = false;
    prisma.$queryRaw.mockRejectedValue(new Error('down'));
    expect(controller.getHello()).toBe('Hello Zomaal!');
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('is ready when PostgreSQL and Redis answer', async () => {
    await expect(controller.getReadiness()).resolves.toEqual({ status: 'ok' });
  });

  it.each([
    [
      'PostgreSQL fails',
      () => prisma.$queryRaw.mockRejectedValue(new Error('db secret-host')),
    ],
    ['PostgreSQL is frozen', () => prisma.$queryRaw.mockImplementation(never)],
    ['Redis is away', () => (redis.isReady = false)],
    ['Redis is frozen', () => redis.ping.mockImplementation(never)],
  ])('answers 503 without details when %s', async (_name, breakIt) => {
    breakIt();
    const started = Date.now();
    const error: unknown = await controller
      .getReadiness()
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getResponse()).toEqual({
      status: 'unavailable',
    });
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('asks once for simultaneous checks', async () => {
    await Promise.all([1, 2, 3].map(() => controller.getReadiness()));
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });
});
