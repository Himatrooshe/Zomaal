import { BadRequestException } from '@nestjs/common';
import {
  MetaConversionEventName,
  MetaConversionEventStatus,
  Prisma,
} from '@prisma/client';
import {
  MetaConversionTrackingService,
  buildServerEvent,
  hashForMeta,
  normalizePhoneForMeta,
} from './meta-conversion-tracking.service';

const NOW = new Date('2026-12-07T12:00:00.000Z');

interface WriteArgs {
  where: { id?: string | { in: string[] }; storeId?: string };
  data: Record<string, unknown> & {
    status?: MetaConversionEventStatus;
    nextAttemptAt?: Date;
  };
  create?: Record<string, unknown>;
  update?: Record<string, unknown>;
}

/** Argument of the nth call to a jest mock, typed for assertions. */
function callArg(mock: jest.Mock, n = 0): WriteArgs {
  return (mock.mock.calls as WriteArgs[][])[n][0];
}

const SETTINGS = {
  id: 'settings-1',
  storeId: 'store-1',
  pixelId: '1234567890',
  pixelName: 'Synthetic pixel',
  encryptedAccessToken: 'enc(token-1)',
  sendOrderPlaced: true,
  sendOrderConfirmed: true,
  sendOrderDelivered: true,
  sendOrderCancelled: false,
  trackingStartedAt: new Date('2026-12-01T00:00:00.000Z'),
  lastVerifiedAt: null,
  lastSentAt: null,
  lastError: null,
  createdAt: NOW,
  updatedAt: NOW,
};

function dueEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: 'evt-1',
    eventName: MetaConversionEventName.ORDER_DELIVERED,
    eventTime: new Date('2026-12-07T10:00:00.000Z'),
    attempts: 0,
    order: {
      id: 'order-1',
      orderName: '#1001',
      externalOrderId: 'ext-1',
      currency: 'MAD',
      netSales: new Prisma.Decimal('249.9900'),
      shippingCity: 'Casa Blanca',
      customerId: 'cust-1',
      customer: { phone: '+212600000001', name: 'Test Customer', city: null },
    },
    ...overrides,
  };
}

function build() {
  const prisma = {
    metaConversionSettings: {
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      upsert: jest.fn(),
      update: jest.fn(),
      deleteMany: jest.fn(),
    },
    metaConversionEvent: {
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn(),
      updateMany: jest.fn(),
      deleteMany: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    $executeRaw: jest.fn().mockResolvedValue(0),
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((arg: unknown) =>
    typeof arg === 'function'
      ? (arg as (tx: unknown) => Promise<unknown>)(prisma)
      : Promise.all(arg as unknown[]),
  );
  const storeAccess = {
    require: jest.fn().mockResolvedValue({ storeId: 'store-1' }),
  };
  const encryption = {
    encrypt: jest.fn((value: string) => `enc(${value})`),
    decrypt: jest.fn((value: string) => value.replace(/^enc\((.*)\)$/, '$1')),
  };
  const capi = {
    verifyPixel: jest
      .fn()
      .mockResolvedValue({ id: '1234567890', name: 'Synthetic pixel' }),
    sendEvents: jest.fn(),
  };
  const service = new MetaConversionTrackingService(
    prisma as never,
    storeAccess as never,
    encryption as never,
    capi as never,
  );
  return { service, prisma, storeAccess, encryption, capi };
}

describe('Meta conversion helpers', () => {
  it('hashes normalized values with SHA-256', () => {
    expect(hashForMeta(' Test ')).toBe(hashForMeta('test'));
    expect(hashForMeta('test')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('only accepts E.164 phones and strips the plus sign', () => {
    expect(normalizePhoneForMeta('+212 600-000001')).toBe('212600000001');
    expect(normalizePhoneForMeta('0600000001')).toBeNull();
    expect(normalizePhoneForMeta(null)).toBeNull();
  });

  it('maps delivered orders to a Purchase with value and hashed identifiers', () => {
    const built = buildServerEvent(dueEvent(), NOW);
    expect('event' in built).toBe(true);
    if (!('event' in built)) return;
    expect(built.event).toMatchObject({
      event_name: 'Purchase',
      event_id: 'evt-1',
      action_source: 'system_generated',
      custom_data: { currency: 'MAD', value: 249.99, order_id: '#1001' },
    });
    expect(built.event.user_data.ph).toEqual([hashForMeta('212600000001')]);
    expect(built.event.user_data.ct).toEqual([hashForMeta('casablanca')]);
    expect(built.event.user_data.fn).toEqual([hashForMeta('test')]);
    expect(built.event.user_data.ln).toEqual([hashForMeta('customer')]);
    expect(JSON.stringify(built.event)).not.toContain('212600000001');
  });

  it('skips events without a phone or outside the 7-day window', () => {
    const noPhone = dueEvent();
    (noPhone.order as { customer: unknown }).customer = null;
    expect(buildServerEvent(noPhone as never, NOW)).toEqual({
      skip: 'Order has no customer phone to match on',
    });
    expect(
      buildServerEvent(
        dueEvent({ eventTime: new Date('2026-11-29T12:00:00.000Z') }) as never,
        NOW,
      ),
    ).toEqual({ skip: "Older than Meta's 7-day event window" });
  });
});

describe('MetaConversionTrackingService settings', () => {
  it('returns an unconfigured 200 shape when nothing is set up', async () => {
    const { service } = build();
    await expect(service.get('user-1')).resolves.toMatchObject({
      configured: false,
      active: false,
      pixelId: null,
      hasAccessToken: false,
    });
  });

  it('requires an access token on first setup', async () => {
    const { service, capi } = build();
    await expect(
      service.update('user-1', { pixelId: '1234567890' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(capi.verifyPixel).not.toHaveBeenCalled();
  });

  it('requires a new access token when the pixel changes', async () => {
    const { service, prisma } = build();
    prisma.metaConversionSettings.findUnique.mockResolvedValue(SETTINGS);
    await expect(
      service.update('user-1', { pixelId: '9999999999' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('verifies with Meta, encrypts the token and never returns it', async () => {
    const { service, prisma, capi } = build();
    prisma.metaConversionSettings.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        ...SETTINGS,
        encryptedAccessToken: 'enc(new-token-value)',
      });

    const result = await service.update('user-1', {
      pixelId: '1234567890',
      accessToken: 'new-token-value',
      orderCancelled: false,
    });

    expect(capi.verifyPixel).toHaveBeenCalledWith(
      '1234567890',
      'new-token-value',
    );
    const upsert = callArg(prisma.metaConversionSettings.upsert);
    expect(upsert.create?.encryptedAccessToken).toBe('enc(new-token-value)');
    expect(upsert.create?.sendOrderCancelled).toBe(false);
    expect(result.configured).toBe(true);
    expect(JSON.stringify(result)).not.toContain('new-token-value');
  });

  it('keeps the stored token when only toggles change', async () => {
    const { service, prisma, capi } = build();
    prisma.metaConversionSettings.findUnique.mockResolvedValue(SETTINGS);
    await service.update('user-1', {
      pixelId: '1234567890',
      orderPlaced: false,
    });
    expect(capi.verifyPixel).toHaveBeenCalledWith('1234567890', 'token-1');
    const upsert = callArg(prisma.metaConversionSettings.upsert);
    expect(upsert.update?.encryptedAccessToken).toBeUndefined();
    expect(upsert.update?.sendOrderPlaced).toBe(false);
  });
});

describe('MetaConversionTrackingService delivery', () => {
  it('does not query when every event type is off', async () => {
    const { service, prisma } = build();
    await service.enqueue({
      ...SETTINGS,
      sendOrderPlaced: false,
      sendOrderConfirmed: false,
      sendOrderDelivered: false,
      sendOrderCancelled: false,
    });
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('marks a batch SENT and records lastSentAt', async () => {
    const { service, prisma, capi } = build();
    prisma.metaConversionEvent.findMany
      .mockResolvedValueOnce([dueEvent()])
      .mockResolvedValueOnce([]);
    capi.sendEvents.mockResolvedValue({
      ok: true,
      eventsReceived: 1,
      raw: { events_received: 1 },
    });

    const totals = await service.sendDue(SETTINGS, NOW);

    expect(totals).toEqual({ sent: 1, skipped: 0, failed: 0 });
    expect(capi.sendEvents).toHaveBeenCalledWith('1234567890', 'token-1', [
      expect.objectContaining({ event_id: 'evt-1' }),
    ]);
    const sentWrite = callArg(prisma.metaConversionEvent.updateMany);
    expect(sentWrite.where).toEqual({ id: { in: ['evt-1'] } });
    expect(sentWrite.data.status).toBe(MetaConversionEventStatus.SENT);
    expect(prisma.metaConversionSettings.update).toHaveBeenCalledWith({
      where: { storeId: 'store-1' },
      data: { lastSentAt: NOW, lastError: null },
    });
  });

  it('parks events and flags the settings when Meta rejects the token', async () => {
    const { service, prisma, capi } = build();
    prisma.metaConversionEvent.findMany.mockResolvedValueOnce([dueEvent()]);
    capi.sendEvents.mockResolvedValue({
      ok: false,
      retryable: false,
      credentialsInvalid: true,
      message: 'Invalid OAuth access token',
      raw: {},
    });

    const totals = await service.sendDue(SETTINGS, NOW);

    expect(totals).toEqual({ sent: 0, skipped: 0, failed: 0 });
    const parked = callArg(prisma.metaConversionEvent.updateMany);
    expect(parked.data.nextAttemptAt?.getTime()).toBeGreaterThan(NOW.getTime());
    expect(parked.data.status).toBeUndefined();
    expect(prisma.metaConversionSettings.update).toHaveBeenCalledWith({
      where: { storeId: 'store-1' },
      data: { lastError: 'Invalid OAuth access token' },
    });
  });

  it('backs off transient failures and gives up after the retry budget', async () => {
    const { service, prisma, capi } = build();
    prisma.metaConversionEvent.findMany.mockResolvedValueOnce([
      dueEvent({ id: 'evt-new', attempts: 0 }),
      dueEvent({ id: 'evt-old', attempts: 4 }),
    ]);
    capi.sendEvents.mockResolvedValue({
      ok: false,
      retryable: true,
      credentialsInvalid: false,
      message: 'Meta is busy',
      raw: {},
    });

    const totals = await service.sendDue(SETTINGS, NOW);

    expect(totals.failed).toBe(1);
    const first = callArg(prisma.metaConversionEvent.update, 0);
    const second = callArg(prisma.metaConversionEvent.update, 1);
    expect(first.where.id).toBe('evt-new');
    expect(first.data.status).toBeUndefined();
    expect(first.data.nextAttemptAt?.getTime()).toBeGreaterThan(NOW.getTime());
    expect(second.where.id).toBe('evt-old');
    expect(second.data.status).toBe(MetaConversionEventStatus.FAILED);
    expect(prisma.metaConversionSettings.update).not.toHaveBeenCalled();
  });

  it('skips unmatchable events without calling Meta', async () => {
    const { service, prisma, capi } = build();
    const noPhone = dueEvent();
    (noPhone.order as { customer: unknown }).customer = null;
    prisma.metaConversionEvent.findMany
      .mockResolvedValueOnce([noPhone])
      .mockResolvedValueOnce([]);

    const totals = await service.sendDue(SETTINGS, NOW);

    expect(totals).toEqual({ sent: 0, skipped: 1, failed: 0 });
    expect(capi.sendEvents).not.toHaveBeenCalled();
    expect(prisma.metaConversionEvent.update).toHaveBeenCalledWith({
      where: { id: 'evt-1' },
      data: {
        status: MetaConversionEventStatus.SKIPPED,
        lastError: 'Order has no customer phone to match on',
      },
    });
  });
});
