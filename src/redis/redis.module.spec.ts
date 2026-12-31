import {
  RedisShutdownService,
  createRedisReconnectStrategy,
} from './redis.module';

describe('createRedisReconnectStrategy', () => {
  it('uses bounded exponential backoff', () => {
    const reconnect = createRedisReconnectStrategy(500);

    expect(reconnect(0)).toBe(100);
    expect(reconnect(1)).toBe(200);
    expect(reconnect(2)).toBe(400);
    expect(reconnect(3)).toBe(500);
  });

  it('never gives up, however long the outage', () => {
    const reconnect = createRedisReconnectStrategy(5000);

    expect(reconnect(20)).toBe(5000);
    expect(reconnect(100_000)).toBe(5000);
  });
});

describe('RedisShutdownService', () => {
  function client(state: { isOpen: boolean; isReady: boolean }) {
    return {
      ...state,
      close: jest.fn().mockResolvedValue(undefined),
      destroy: jest.fn(),
    };
  }

  it('closes a connected client gracefully', async () => {
    const redis = client({ isOpen: true, isReady: true });
    await new RedisShutdownService(redis).onApplicationShutdown();
    expect(redis.close).toHaveBeenCalledTimes(1);
    expect(redis.destroy).not.toHaveBeenCalled();
  });

  it('destroys a client that is still reconnecting', async () => {
    const redis = client({ isOpen: true, isReady: false });
    await new RedisShutdownService(redis).onApplicationShutdown();
    expect(redis.destroy).toHaveBeenCalledTimes(1);
    expect(redis.close).not.toHaveBeenCalled();
  });

  it('destroys the socket when a graceful close fails', async () => {
    const redis = client({ isOpen: true, isReady: true });
    redis.close.mockRejectedValue(new Error('connection reset'));
    await new RedisShutdownService(redis).onApplicationShutdown();
    expect(redis.destroy).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the client never connected', async () => {
    const redis = client({ isOpen: false, isReady: false });
    await new RedisShutdownService(redis).onApplicationShutdown();
    expect(redis.close).not.toHaveBeenCalled();
    expect(redis.destroy).not.toHaveBeenCalled();
  });
});
