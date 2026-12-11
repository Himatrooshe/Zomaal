import { ConflictException } from '@nestjs/common';
import { assertBlacklistAllowsDispatch } from './blacklist-dispatch-guard.util';

function tx(status: string | null) {
  return {
    blacklistedOrder: {
      findUnique: jest
        .fn()
        .mockResolvedValue(status === null ? null : { status }),
    },
  } as never;
}

describe('assertBlacklistAllowsDispatch', () => {
  it.each([null, 'WARNED', 'SENT_ANYWAY'])('allows %s', async (status) => {
    await expect(
      assertBlacklistAllowsDispatch(tx(status), 'order-1'),
    ).resolves.toBeUndefined();
  });

  it.each([
    ['PENDING', 'BLACKLISTED_ORDER_PENDING'],
    ['CANCELLED', 'BLACKLISTED_ORDER_CANCELLED'],
  ])('blocks %s with reason %s', async (status, reason) => {
    const error = await assertBlacklistAllowsDispatch(
      tx(status),
      'order-1',
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      statusCode: 409,
      reason,
    });
  });
});
