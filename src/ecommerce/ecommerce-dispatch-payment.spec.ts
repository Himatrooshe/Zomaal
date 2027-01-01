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
  const addOzoneExpressParcel = jest
    .fn()
    .mockResolvedValue({ tracking_number: 'PARCEL_2' });
  const resolveOzoneExpressCityId = jest.fn().mockResolvedValue('7');
  const convertAmount = jest.fn((amount: string) =>
    Promise.resolve(new Prisma.Decimal(amount)),
  );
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
    { convertAmount } as never,
    {
      createQuickLivraisonDelivery,
      addOzoneExpressParcel,
      resolveOzoneExpressCityId,
    } as never,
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
  const dispatch = (
    provider = 'QUICKLIVRAISON',
    options: Record<string, unknown> = { destinationDistrictId: 1 },
  ) =>
    service.dispatchOrder('user-id', ORDER_ID, {
      provider: provider as never,
      options,
    });
  return {
    service,
    dispatch,
    convertAmount,
    create,
    createQuickLivraisonDelivery,
    addOzoneExpressParcel,
    resolveOzoneExpressCityId,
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

  it('refuses an unpaid Shopify order that has nothing left to collect', async () => {
    const test = setup(EcommercePlatform.SHOPIFY, []);
    test.fetchFulfillmentPreview.mockResolvedValue({
      ...previewOf(EcommercePlatform.SHOPIFY, 'PENDING'),
      codAmount: '0.00',
    });

    await expect(test.dispatch()).rejects.toThrow(/nothing left to pay/);
    expect(test.create).not.toHaveBeenCalled();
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

describe('preview of what dispatch will do', () => {
  it.each([
    ['PENDING', '100.00', null],
    ['PAID', '0.00', null],
    ['PARTIALLY_PAID', null, expect.stringMatching(/partly paid/)],
    ['REFUNDED', null, expect.stringMatching(/then refunded/)],
  ])('shows a %s order', async (status, collectAmount, reason: unknown) => {
    const test = setup(EcommercePlatform.YOUCAN, [status]);

    await expect(
      test.service.getFulfillmentPreview('user-id', ORDER_ID),
    ).resolves.toMatchObject({
      collectAmount,
      collectCurrency: 'MAD',
      dispatchBlockedReason: reason,
    });
  });

  it('still opens when no exchange rate is available', async () => {
    const test = setup(EcommercePlatform.YOUCAN, ['PENDING']);
    test.convertAmount.mockRejectedValue(new Error('no rate'));

    await expect(
      test.service.getFulfillmentPreview('user-id', ORDER_ID),
    ).resolves.toMatchObject({
      codAmount: '100.00',
      collectAmount: null,
      dispatchBlockedReason: null,
    });
  });
});

describe('OzoneExpress city on dispatch', () => {
  it.each([
    [{}, 'Casablanca'],
    [{ destinationCity: '37' }, '37'],
  ])('resolves %j from the city list', async (options, asked) => {
    const test = setup(EcommercePlatform.YOUCAN, ['PENDING']);

    await test.dispatch('OZONEEXPRESS', options);
    expect(test.resolveOzoneExpressCityId).toHaveBeenCalledWith(asked);
    expect(test.addOzoneExpressParcel).toHaveBeenCalledWith(
      'store-id',
      expect.objectContaining({ city: '7' }),
    );
  });

  it('stops before any dispatch record when the city is refused', async () => {
    const test = setup(EcommercePlatform.YOUCAN, ['PENDING']);
    test.resolveOzoneExpressCityId.mockRejectedValue(
      new BadRequestException('not in the list'),
    );

    await expect(test.dispatch('OZONEEXPRESS', {})).rejects.toThrow(
      'not in the list',
    );
    expect(test.create).not.toHaveBeenCalled();
    expect(test.addOzoneExpressParcel).not.toHaveBeenCalled();
  });
});

describe('ShopifyFulfillmentAdapter amount to collect', () => {
  it.each([
    // 100 for the products plus 20 delivery, nothing paid yet.
    ['PENDING', '120.00'],
    ['PARTIALLY_PAID', '45.00'],
  ])('reports the unpaid amount of a %s order', async (status, expected) => {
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
        totalOutstandingSet: money(expected),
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
