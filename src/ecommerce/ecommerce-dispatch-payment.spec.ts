import { BadRequestException } from '@nestjs/common';
import { EcommercePlatform, Prisma } from '@prisma/client';
import { EcommerceService } from './ecommerce.service';
import { ShopifyFulfillmentAdapter } from './shopify-fulfillment.adapter';

const ORDER_ID = '12345678-1234-1234-1234-123456789012';

function previewOf(platform: EcommercePlatform, financialStatus: string) {
  return {
    platform,
    externalOrderId: 'external-42',
    orderReference: '#42',
    recipientName: 'Test Recipient',
    recipientPhone: '0600000000',
    address: 'Test street 1',
    city: 'Casablanca',
    country: 'Morocco',
    currency: 'MAD',
    codAmount: '100.00',
    lineItems: [{ title: 'Test product', sku: 'TEST-1', quantity: 1 }],
    notes: null,
    status: 'OPEN',
    financialStatus,
    fulfillmentStatus: 'UNFULFILLED',
  };
}

function setup(platform: EcommercePlatform, statuses: string[]) {
  const fetchFulfillmentPreview = jest.fn();
  for (const status of statuses) {
    fetchFulfillmentPreview.mockResolvedValueOnce(previewOf(platform, status));
  }
  const adapter = { fetchFulfillmentPreview } as never;
  const createQuickLivraisonDelivery = jest
    .fn()
    .mockResolvedValue({ tracking_number: 'PARCEL_1' });
  const create = jest.fn().mockResolvedValue({});
  const prisma = {
    ecommerceOrder: {
      findUnique: jest.fn().mockResolvedValue({
        id: ORDER_ID,
        externalOrderId: 'external-42',
        connection: { platform },
        dispatch: null,
        lines: [],
      }),
      update: jest.fn().mockResolvedValue({}),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
    blacklistedOrder: { findUnique: jest.fn().mockResolvedValue(null) },
    ecommerceOrderDispatch: {
      create,
      update: jest.fn().mockResolvedValue({ status: 'DISPATCHED' }),
      updateMany: jest.fn(),
    },
    $transaction: jest
      .fn()
      .mockImplementation((work: unknown) =>
        Array.isArray(work)
          ? Promise.all(work)
          : (work as (tx: unknown) => Promise<unknown>)(prisma),
      ),
  };
  const service = new EcommerceService(
    prisma as never,
    adapter,
    adapter,
    adapter,
    {
      convertAmount: (amount: string) =>
        Promise.resolve(new Prisma.Decimal(amount)),
    } as never,
    { createQuickLivraisonDelivery } as never,
    { reserveOrder: jest.fn().mockResolvedValue(undefined) } as never,
    {} as never,
    {
      ensureBlacklistFlag: jest.fn().mockResolvedValue(undefined),
    } as never,
    {
      requireStore: jest
        .fn()
        .mockResolvedValue({ id: 'store-id', baseCurrency: 'MAD' }),
    } as never,
    {} as never,
    {} as never,
  );
  const dispatch = () =>
    service.dispatchOrder('user-id', ORDER_ID, {
      provider: 'QUICKLIVRAISON' as never,
      options: { destinationDistrictId: 1 },
    });
  return {
    service,
    dispatch,
    create,
    createQuickLivraisonDelivery,
    fetchFulfillmentPreview,
  };
}

describe('dispatch of orders with an online payment', () => {
  it.each([
    [EcommercePlatform.YOUCAN, 'PARTIALLY_PAID', /partly paid/],
    [EcommercePlatform.LIGHTFUNNELS, 'PARTIALLY_PAID', /partly paid/],
    [EcommercePlatform.SHOPIFY, 'AUTHORIZED', /on hold/],
    [EcommercePlatform.YOUCAN, 'AUTHORIZED', /on hold/],
    [EcommercePlatform.YOUCAN, 'REFUNDED', /then refunded/],
    [EcommercePlatform.LIGHTFUNNELS, 'PARTIALLY_REFUNDED', /then refunded/],
  ])('refuses a %s order that is %s', async (platform, status, message) => {
    const test = setup(platform, [status]);

    const attempt = test.dispatch();
    await expect(attempt).rejects.toBeInstanceOf(BadRequestException);
    await expect(attempt).rejects.toThrow(message);
    expect(test.create).not.toHaveBeenCalled();
    expect(test.createQuickLivraisonDelivery).not.toHaveBeenCalled();
  });

  it('sends a partly paid Shopify order with the amount its adapter reports', async () => {
    const test = setup(EcommercePlatform.SHOPIFY, ['PARTIALLY_PAID']);

    await test.dispatch();
    expect(test.createQuickLivraisonDelivery).toHaveBeenCalledWith(
      'store-id',
      expect.objectContaining({ amount: 100 }),
    );
  });

  it('collects nothing when the customer pays after the preview was opened', async () => {
    const test = setup(EcommercePlatform.YOUCAN, ['PENDING', 'PAID']);

    const opened = await test.service.getFulfillmentPreview(
      'user-id',
      ORDER_ID,
    );
    expect(opened.codAmount).toBe('100.00');

    await test.dispatch();
    expect(test.fetchFulfillmentPreview).toHaveBeenCalledTimes(2);
    expect(test.createQuickLivraisonDelivery).toHaveBeenCalledWith(
      'store-id',
      expect.objectContaining({ amount: 0 }),
    );
  });
});

describe('ShopifyFulfillmentAdapter amount to collect', () => {
  it.each([
    ['PENDING', '100.00'],
    ['PARTIALLY_PAID', '45.00'],
  ])('reports %s orders with %s to collect', async (status, expected) => {
    const money = (amount: string) => ({
      shopMoney: { amount, currencyCode: 'MAD' },
    });
    const graphqlForUser = jest.fn().mockResolvedValue({
      order: {
        id: 'gid://shopify/Order/42',
        name: '#42',
        phone: null,
        note: null,
        closed: false,
        cancelledAt: null,
        displayFinancialStatus: status,
        displayFulfillmentStatus: 'UNFULFILLED',
        shippingAddress: null,
        currentSubtotalPriceSet: money('100.00'),
        totalOutstandingSet: money('45.00'),
        lineItems: { nodes: [] },
      },
    });

    const preview = await new ShopifyFulfillmentAdapter({
      graphqlForUser,
    } as never).fetchFulfillmentPreview('user-id', 'gid://shopify/Order/42');

    expect(preview).toMatchObject({ codAmount: expected, currency: 'MAD' });
    expect(graphqlForUser).toHaveBeenCalledWith(
      'user-id',
      expect.stringContaining('totalOutstandingSet'),
      { id: 'gid://shopify/Order/42' },
    );
  });
});
