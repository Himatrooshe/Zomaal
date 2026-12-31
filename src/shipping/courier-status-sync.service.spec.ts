import { ServiceUnavailableException } from '@nestjs/common';
import { CourierStatusSyncService } from './courier-status-sync.service';

describe('CourierStatusSyncService', () => {
  const prisma = {
    forceLogShipment: { findMany: jest.fn() },
    ozoneExpressShipment: { findMany: jest.fn() },
    forceLogConnection: { findMany: jest.fn() },
    ozoneExpressConnection: { findMany: jest.fn() },
    ameexShipment: { findMany: jest.fn() },
    ameexConnection: { findMany: jest.fn() },
    cathedisConnection: { findMany: jest.fn() },
    digylogShipment: { findMany: jest.fn() },
    digylogConnection: { findMany: jest.fn() },
  };
  const rateLimit = { assert: jest.fn() };
  const forceLog = { refresh: jest.fn(), sync: jest.fn() };
  const ozone = { refresh: jest.fn(), sync: jest.fn() };
  const ameex = { refresh: jest.fn(), sync: jest.fn() };
  const cathedis = { sync: jest.fn() };
  const digylog = { refresh: jest.fn(), sync: jest.fn() };
  const financial = { repairInterruptedOutcomes: jest.fn() };
  const service = new CourierStatusSyncService(
    prisma as never,
    rateLimit as never,
    forceLog as never,
    ozone as never,
    ameex as never,
    cathedis as never,
    digylog as never,
    financial as never,
  );

  beforeEach(() => jest.resetAllMocks());

  it('re-reads a ForceLog parcel instead of trusting the callback', async () => {
    prisma.forceLogShipment.findMany.mockResolvedValue([
      { storeId: 'store-1', providerCode: 'CODE-1' },
    ]);

    await expect(
      service.handleForceLogWebhook({
        event: 'parcel.updated',
        data: { parcel_code: ' CODE-1 ', status: 'DELIVERED' },
      }),
    ).resolves.toEqual({ received: true });

    expect(forceLog.refresh).toHaveBeenCalledWith('store-1', 'CODE-1');
  });

  it('re-reads an OzoneExpress parcel instead of trusting the callback', async () => {
    prisma.ozoneExpressShipment.findMany.mockResolvedValue([
      { storeId: 'store-1', providerCode: 'CODE-2' },
    ]);

    await service.handleOzoneExpressWebhook({
      orderId: 'CODE-2',
      orderStatus: 'DELIVERED',
    });

    expect(ozone.refresh).toHaveBeenCalledWith('store-1', 'CODE-2');
  });

  it('re-reads an Ameex parcel instead of trusting the callback', async () => {
    prisma.ameexShipment.findMany.mockResolvedValue([
      { storeId: 'store-1', providerCode: 'CODE-3' },
    ]);

    await service.handleAmeexWebhook({ CODE: 'CODE-3', STATUT: 'DELIVERED' });

    expect(ameex.refresh).toHaveBeenCalledWith('store-1', 'CODE-3');
  });

  it('returns the key of the Digylog subscribe handshake', async () => {
    const key = 'a1'.repeat(32);
    await expect(
      service.handleDigylogWebhook({ type: 'subscribe', key }),
    ).resolves.toEqual({ key });
    await expect(
      service.handleDigylogWebhook({ type: 'subscribe', key: '<script>' }),
    ).resolves.toEqual({ received: true });
  });

  it('re-reads a Digylog parcel instead of trusting the callback', async () => {
    prisma.digylogShipment.findMany.mockResolvedValue([
      { storeId: 'store-1', providerCode: 'CODE-4' },
    ]);

    await service.handleDigylogWebhook({
      type: 'order-status-changed',
      payload: { traking: 'CODE-4', status: 'Livrée' },
    });
    expect(digylog.refresh).toHaveBeenCalledWith('store-1', 'CODE-4');

    digylog.refresh.mockClear();
    await expect(
      service.handleDigylogWebhook({
        type: 'new-br',
        payload: { num: 'BR-1', totalOrders: 5 },
      }),
    ).resolves.toEqual({ received: true });
    expect(digylog.refresh).not.toHaveBeenCalled();
  });

  it('accepts unknown parcels without calling the courier', async () => {
    prisma.ozoneExpressShipment.findMany.mockResolvedValue([]);

    await expect(
      service.handleOzoneExpressWebhook({ orderId: 'UNKNOWN' }),
    ).resolves.toEqual({ received: true });

    expect(ozone.refresh).not.toHaveBeenCalled();
    expect(rateLimit.assert).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    null,
    [],
    {},
    { data: null },
    { data: 'x' },
    { data: {} },
  ])('accepts a payload without a parcel code: %j', async (payload) => {
    await expect(service.handleForceLogWebhook(payload)).resolves.toEqual({
      received: true,
    });
    await expect(service.handleOzoneExpressWebhook(payload)).resolves.toEqual({
      received: true,
    });
    expect(prisma.forceLogShipment.findMany).not.toHaveBeenCalled();
    expect(prisma.ozoneExpressShipment.findMany).not.toHaveBeenCalled();
  });

  it('does not call the courier once a parcel is rate limited', async () => {
    prisma.forceLogShipment.findMany.mockResolvedValue([
      { storeId: 'store-1', providerCode: 'CODE-1' },
    ]);
    rateLimit.assert.mockRejectedValue(new Error('limited'));

    await expect(
      service.handleForceLogWebhook({ data: { parcel_code: 'CODE-1' } }),
    ).rejects.toThrow('limited');
    expect(forceLog.refresh).not.toHaveBeenCalled();
  });

  it('asks the courier to retry when a refresh fails, after trying every store', async () => {
    prisma.forceLogShipment.findMany.mockResolvedValue([
      { storeId: 'store-1', providerCode: 'CODE-1' },
      { storeId: 'store-2', providerCode: 'CODE-1' },
    ]);
    forceLog.refresh.mockRejectedValueOnce(new Error('down'));

    await expect(
      service.handleForceLogWebhook({ data: { parcel_code: 'CODE-1' } }),
    ).rejects.toThrow(ServiceUnavailableException);
    expect(forceLog.refresh).toHaveBeenCalledTimes(2);
  });

  it('keeps syncing other stores when one store fails', async () => {
    prisma.forceLogConnection.findMany.mockResolvedValue([
      { storeId: 'store-1' },
      { storeId: 'store-2' },
    ]);
    prisma.ozoneExpressConnection.findMany.mockResolvedValue([
      { storeId: 'store-3' },
    ]);
    prisma.ameexConnection.findMany.mockResolvedValue([{ storeId: 'store-4' }]);
    prisma.cathedisConnection.findMany.mockResolvedValue([
      { storeId: 'store-5' },
      { storeId: 'store-6' },
    ]);
    prisma.digylogConnection.findMany.mockResolvedValue([
      { storeId: 'store-7' },
    ]);
    digylog.sync.mockResolvedValue({ refreshed: 6, failed: 2 });
    cathedis.sync
      .mockRejectedValueOnce(new Error('login refused'))
      .mockResolvedValueOnce({ imported: 5, failed: 1 });
    ameex.sync.mockResolvedValue({
      refreshed: 4,
      failed: 0,
      importFailed: 1,
    });
    forceLog.sync
      .mockRejectedValueOnce(new Error('no key'))
      .mockResolvedValueOnce({ refreshed: 3, failed: 1 });
    ozone.sync.mockResolvedValue({ refreshed: 2, failed: 0 });

    await expect(service.syncAllActiveConnections()).resolves.toEqual({
      forceLog: { stores: 2, refreshed: 3, failedParcels: 1, failedStores: 1 },
      ameex: { stores: 1, refreshed: 4, failedParcels: 1, failedStores: 0 },
      cathedis: { stores: 2, refreshed: 5, failedParcels: 1, failedStores: 1 },
      digylog: { stores: 1, refreshed: 6, failedParcels: 2, failedStores: 0 },
      ozoneExpress: {
        stores: 1,
        refreshed: 2,
        failedParcels: 0,
        failedStores: 0,
      },
    });
  });
});
