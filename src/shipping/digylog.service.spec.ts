import {
  BadGatewayException,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { DigylogClient } from './digylog.client';
import {
  digylogInstant,
  DigylogService,
  snapshotFromOrder,
} from './digylog.service';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status });

describe('DigylogClient', () => {
  const fetchMock = jest.fn<Promise<Response>, [string, RequestInit]>();
  const client = new DigylogClient({
    get: () => 'https://digylog.test/seller/',
  } as unknown as ConfigService);
  const realFetch = global.fetch;
  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock;
  });
  afterAll(() => {
    global.fetch = realFetch;
  });

  it('sends the token and the fixed referer', async () => {
    fetchMock.mockResolvedValue(
      json(200, [{ id: 1, name: 'Main', default: true }]),
    );
    await expect(client.networks('test-token')).resolves.toEqual([
      { id: '1', name: 'Main', isDefault: true },
    ]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://digylog.test/seller/networks');
    expect(init.headers).toMatchObject({
      Authorization: 'Bearer test-token',
      Referer: 'https://apiseller.digylog.com',
    });
  });

  it('reads the 400 "order not found" answer as not found', async () => {
    fetchMock.mockResolvedValue(json(400, { message: 'order not found' }));
    await expect(client.getOrder('test-token', 'A1')).rejects.toThrow(
      NotFoundException,
    );
  });

  it.each([
    [401, BadRequestException],
    [403, BadRequestException],
    [404, NotFoundException],
    [500, BadGatewayException],
  ])('maps HTTP %s', async (status, expected) => {
    fetchMock.mockResolvedValue(json(status, { message: 'no' }));
    await expect(client.getOrder('test-token', 'A/1')).rejects.toThrow(
      expected,
    );
    expect(fetchMock.mock.calls[0][0]).toContain('/order/A%2F1/infos');
  });
});

describe('DigylogService', () => {
  const client = {
    networks: jest.fn(),
    stores: jest.fn(),
    createStandardOrder: jest.fn(),
    getOrder: jest.fn(),
  };
  const shipments = { persist: jest.fn(), activeCodes: jest.fn() };
  const prisma = {
    digylogConnection: { findUnique: jest.fn(), updateMany: jest.fn() },
    digylogShipment: { updateMany: jest.fn() },
  };
  const service = new DigylogService(
    prisma as never,
    client as never,
    { decrypt: () => 'test-token' } as never,
    shipments as never,
  );
  const input = {
    merchantTracking: 'ZM-1',
    recipientName: 'Test customer',
    recipientPhone: '0600000000',
    city: 'Agadir',
    address: 'Test address',
    codAmount: 200,
    contents: 'SKU-1 x1',
    allowOpen: false,
    allowTry: true,
  };

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.digylogConnection.findUnique.mockResolvedValue({
      encryptedToken: 'x',
    });
    client.networks.mockResolvedValue([{ id: '1', name: 'Main' }]);
    client.stores.mockResolvedValue([{ id: '9', name: 'Shop' }]);
  });

  it('creates one order without charging the customer shipping again', async () => {
    client.createStandardOrder.mockResolvedValue({
      data: [{ num: 'ZM-1', traking: 'S1' }],
    });
    await expect(service.createParcel('store-1', input)).resolves.toMatchObject(
      { trackingNumber: 'S1' },
    );
    expect(client.createStandardOrder).toHaveBeenCalledWith('test-token', {
      network: 1,
      store: '9',
      sentType: 1,
      checkDuplicate: 1,
      orders: [
        {
          num: 'ZM-1',
          name: 'Test customer',
          phone: '0600000000',
          address: 'Test address',
          city: 'Agadir',
          price: 200,
          openproduct: 0,
          port: 2,
          note: '',
          refs: [{ designation: 'SKU-1 x1', quantity: 1 }],
        },
      ],
    });
  });

  it('asks which store to use when the account has several', async () => {
    client.stores.mockResolvedValue([
      { id: '9', name: 'Shop' },
      { id: '10', name: 'Other' },
    ]);
    await expect(service.createParcel('store-1', input)).rejects.toMatchObject({
      response: { reason: 'DIGYLOG_STORE_REQUIRED' },
    });
    expect(client.createStandardOrder).not.toHaveBeenCalled();

    client.createStandardOrder.mockResolvedValue([{ traking: 'S2' }]);
    await service.createParcel('store-1', { ...input, store: 'other' });
    expect(client.createStandardOrder).toHaveBeenCalledWith(
      'test-token',
      expect.objectContaining({ store: '10' }),
    );
  });

  it('uses the default store of an account with several', async () => {
    client.stores.mockResolvedValue([
      { id: '9', name: 'Shop', isDefault: false },
      { id: '10', name: 'Other', isDefault: true },
    ]);
    client.createStandardOrder.mockResolvedValue([{ traking: 'S3' }]);
    await service.createParcel('store-1', input);
    expect(client.createStandardOrder).toHaveBeenCalledWith(
      'test-token',
      expect.objectContaining({ store: '10' }),
    );
  });

  it('reports a refused order instead of reading its errors as a parcel', async () => {
    client.createStandardOrder.mockResolvedValue({
      errors: [{ traking: 'OLD', message: 'Duplicate order' }],
    });
    await expect(service.createParcel('store-1', input)).rejects.toMatchObject({
      response: { digylog: 'Duplicate order' },
    });
    expect(shipments.persist).not.toHaveBeenCalled();
  });

  it('keeps syncing after one parcel fails', async () => {
    shipments.activeCodes.mockResolvedValue([
      { providerCode: 'S1' },
      { providerCode: 'S2' },
    ]);
    client.getOrder
      .mockResolvedValueOnce({ message: 'no status here' })
      .mockResolvedValueOnce({ status: 'Livrée' });
    await expect(service.sync('store-1')).resolves.toMatchObject({
      selected: 2,
      refreshed: 1,
      failed: 1,
    });
    expect(shipments.persist).toHaveBeenCalledTimes(1);
  });
});

describe('Digylog order parsing', () => {
  it('reads nested answers and Moroccan local time', () => {
    expect(
      snapshotFromOrder(
        {
          data: {
            num: 'ZM-1',
            status: { name: 'Livrée' },
            city: { name: 'Agadir' },
            price: 200,
            updatedAt: '2026-04-05 16:10',
          },
        },
        'S1',
      ),
    ).toMatchObject({
      providerCode: 'S1',
      normalizedStatus: 'DELIVERED',
      reference: 'ZM-1',
      city: 'Agadir',
      providerUpdatedAt: new Date('2026-04-05T15:10:00Z'),
    });
  });

  it('needs a status, and accepts its ID', () => {
    expect(snapshotFromOrder({ num: 'ZM-1' }, 'S1')).toBeNull();
    expect(snapshotFromOrder({ idStatus: 6 }, 'S1')).toMatchObject({
      normalizedStatus: 'DELIVERED',
    });
  });

  it('keeps explicit offsets and rejects invalid dates', () => {
    expect(digylogInstant('2026-12-20T10:00:00+01:00')).toEqual(
      new Date('2026-12-20T09:00:00Z'),
    );
    expect(digylogInstant('2026-13-40 10:00')).toBeNull();
    expect(digylogInstant(null)).toBeNull();
  });
});
