import { ConflictException } from '@nestjs/common';
import { EcommerceConnectionStatus, EcommercePlatform } from '@prisma/client';
import {
  assertOneAccountPerPlatform,
  PLATFORM_ACCOUNT_ALREADY_CONNECTED,
  platformConnectFailureReason,
} from './platform-account-rule';

describe('assertOneAccountPerPlatform', () => {
  const linked = (status: EcommerceConnectionStatus) => ({
    externalAccountId: 'shop-a.myshopify.com',
    status,
  });

  it('allows a first connection and reconnecting the same account', () => {
    expect(() =>
      assertOneAccountPerPlatform(null, 'shop-a', EcommercePlatform.SHOPIFY),
    ).not.toThrow();
    expect(() =>
      assertOneAccountPerPlatform(
        linked(EcommerceConnectionStatus.REAUTHORIZATION_REQUIRED),
        'shop-a.myshopify.com',
        EcommercePlatform.SHOPIFY,
      ),
    ).not.toThrow();
  });

  it('allows a different account once the old one is disconnected', () => {
    expect(() =>
      assertOneAccountPerPlatform(
        linked(EcommerceConnectionStatus.DISCONNECTED),
        'shop-b.myshopify.com',
        EcommercePlatform.SHOPIFY,
      ),
    ).not.toThrow();
  });

  it.each([
    EcommerceConnectionStatus.ACTIVE,
    EcommerceConnectionStatus.REAUTHORIZATION_REQUIRED,
  ])('refuses a different account while one is %s', (status) => {
    let error: unknown;
    try {
      assertOneAccountPerPlatform(
        linked(status),
        'shop-b.myshopify.com',
        EcommercePlatform.YOUCAN,
      );
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      statusCode: 409,
      reason: PLATFORM_ACCOUNT_ALREADY_CONNECTED,
      platform: EcommercePlatform.YOUCAN,
      message: expect.stringContaining('YouCan') as unknown,
    });
    expect(platformConnectFailureReason(error)).toBe(
      PLATFORM_ACCOUNT_ALREADY_CONNECTED,
    );
  });

  it('gives no reason for other errors', () => {
    expect(platformConnectFailureReason(new Error('x'))).toBeNull();
    expect(
      platformConnectFailureReason(new ConflictException('plain')),
    ).toBeNull();
  });
});
