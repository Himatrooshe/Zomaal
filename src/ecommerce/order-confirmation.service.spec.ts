import { ConflictException, NotFoundException } from '@nestjs/common';
import { OrderEventType } from './constants/order-event-type';
import { OrderConfirmationService } from './order-confirmation.service';
import { effectiveConfirmation } from './order-confirmation.util';

type OrderRow = {
  id: string;
  status: string;
  fulfillmentStatus: string | null;
  confirmationStatus: 'PENDING' | 'CONFIRMED' | 'CANCELLED' | 'FAILED';
  confirmationMethod: 'AI' | 'MANUAL' | null;
  dispatch: { status: string } | null;
};

const ORDER_ID = '00000000-0000-4000-8000-000000000001';

function build(order: OrderRow | null) {
  const update = jest.fn((args: { data: Record<string, unknown> }) =>
    Promise.resolve({
      ...order,
      ...args.data,
      confirmationReason: args.data.confirmationReason ?? null,
    }),
  );
  const createEvent = jest.fn().mockResolvedValue({});
  const tx = {
    ecommerceOrder: { update },
    ecommerceOrderEvent: { create: createEvent },
  };
  const prisma = {
    ecommerceOrder: { findFirst: jest.fn().mockResolvedValue(order) },
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx)),
  };
  const storeAccess = {
    requireStore: jest.fn().mockResolvedValue({ id: 'store-1' }),
  };
  const service = new OrderConfirmationService(
    prisma as never,
    storeAccess as never,
  );
  return { service, prisma, update, createEvent };
}

function pendingOrder(overrides: Partial<OrderRow> = {}): OrderRow {
  return {
    id: ORDER_ID,
    status: 'OPEN',
    fulfillmentStatus: null,
    confirmationStatus: 'PENDING',
    confirmationMethod: null,
    dispatch: null,
    ...overrides,
  };
}

describe('OrderConfirmationService.update', () => {
  it('looks the order up inside the current store only', async () => {
    const { service, prisma } = build(null);

    await expect(
      service.update('user-1', ORDER_ID, { status: 'CONFIRMED' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.ecommerceOrder.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: ORDER_ID, connection: { storeId: 'store-1' } },
      }),
    );
  });

  it('records a manual confirmation and a timeline entry', async () => {
    const { service, update, createEvent } = build(pendingOrder());

    const result = await service.update('user-1', ORDER_ID, {
      status: 'CONFIRMED',
      reason: 'NO_ANSWER',
    });

    expect(update.mock.calls[0][0].data).toMatchObject({
      confirmationStatus: 'CONFIRMED',
      confirmationMethod: 'MANUAL',
      confirmationReason: null,
      confirmedByUserId: 'user-1',
    });
    expect(createEvent).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orderId: ORDER_ID,
        source: 'SYSTEM',
        type: OrderEventType.CONFIRMATION_CONFIRMED,
      }),
    });
    expect(result).toMatchObject({
      orderId: ORDER_ID,
      status: 'CONFIRMED',
      method: 'MANUAL',
      reason: null,
      inferred: false,
    });
  });

  it('keeps the reason for a failed call and puts it on the timeline', async () => {
    const { service, update, createEvent } = build(pendingOrder());

    const result = await service.update('user-1', ORDER_ID, {
      status: 'FAILED',
      reason: 'WRONG_NUMBER',
      note: 'Number belongs to someone else',
    });

    expect(update.mock.calls[0][0].data).toMatchObject({
      confirmationStatus: 'FAILED',
      confirmationMethod: null,
      confirmationReason: 'WRONG_NUMBER',
    });
    expect(createEvent.mock.calls[0][0].data).toMatchObject({
      type: OrderEventType.CONFIRMATION_FAILED,
      message: 'Wrong number — Number belongs to someone else',
    });
    expect(result).toMatchObject({ status: 'FAILED', reason: 'WRONG_NUMBER' });
  });

  it('never uses the order-level cancel event, so revenue and status are untouched', async () => {
    const { service, createEvent } = build(pendingOrder());

    await service.update('user-1', ORDER_ID, {
      status: 'CANCELLED',
      reason: 'CUSTOMER_CANCELLED',
    });

    const type = createEvent.mock.calls[0][0].data.type;
    expect(type).toBe(OrderEventType.CONFIRMATION_CANCELLED);
    expect(type).not.toBe(OrderEventType.ORDER_CANCELLED);
  });

  it('refuses to confirm a cancelled order', async () => {
    const { service, update } = build(pendingOrder({ status: 'CANCELLED' }));

    await expect(
      service.update('user-1', ORDER_ID, { status: 'CONFIRMED' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(update).not.toHaveBeenCalled();
  });

  it('only accepts CONFIRMED once the order is with a courier', async () => {
    const { service, update } = build(
      pendingOrder({ dispatch: { status: 'DISPATCHED' } }),
    );

    await expect(
      service.update('user-1', ORDER_ID, { status: 'FAILED' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(update).not.toHaveBeenCalled();

    await expect(
      service.update('user-1', ORDER_ID, { status: 'CONFIRMED' }),
    ).resolves.toMatchObject({ status: 'CONFIRMED' });
  });

  it('allows changes again after a failed dispatch', async () => {
    const { service } = build(pendingOrder({ dispatch: { status: 'FAILED' } }));

    await expect(
      service.update('user-1', ORDER_ID, { status: 'FAILED' }),
    ).resolves.toMatchObject({ status: 'FAILED' });
  });
});

describe('effectiveConfirmation', () => {
  const base = {
    status: 'OPEN',
    fulfillmentStatus: null,
    confirmationStatus: 'PENDING' as const,
    confirmationMethod: null,
    dispatch: null,
  };

  it('keeps a recorded outcome', () => {
    expect(
      effectiveConfirmation({
        ...base,
        confirmationStatus: 'CONFIRMED',
        confirmationMethod: 'AI',
      }),
    ).toEqual({ status: 'CONFIRMED', method: 'AI', inferred: false });
  });

  it('counts an order sent to a courier or fulfilled as manually confirmed', () => {
    expect(
      effectiveConfirmation({ ...base, dispatch: { status: 'DISPATCHED' } }),
    ).toEqual({ status: 'CONFIRMED', method: 'MANUAL', inferred: true });
    expect(
      effectiveConfirmation({ ...base, fulfillmentStatus: 'FULFILLED' }),
    ).toEqual({ status: 'CONFIRMED', method: 'MANUAL', inferred: true });
  });

  it('counts a cancelled store order as cancelled', () => {
    expect(effectiveConfirmation({ ...base, status: 'CANCELLED' })).toEqual({
      status: 'CANCELLED',
      method: null,
      inferred: true,
    });
  });

  it('leaves a failed dispatch pending', () => {
    expect(
      effectiveConfirmation({ ...base, dispatch: { status: 'FAILED' } }),
    ).toEqual({ status: 'PENDING', method: null, inferred: true });
  });
});
