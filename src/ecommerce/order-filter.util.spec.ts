import { BadRequestException } from '@nestjs/common';
import { orderWhere } from './order-filter.util';

describe('orderWhere', () => {
  it('stays all-time and store-wide without the new filters', () => {
    const where = orderWhere('store-1', {});
    expect(where.connection).toEqual({ storeId: 'store-1' });
    expect(where).not.toHaveProperty('processedAt');
    expect(where).not.toHaveProperty('connectionId');
  });

  it('limits to one connected store account, still inside the active store', () => {
    const where = orderWhere('store-1', { connectionId: 'conn-1' });
    expect(where.connectionId).toBe('conn-1');
    expect(where.connection).toEqual({ storeId: 'store-1' });
  });

  it('filters processedAt by calendar days in the timezone', () => {
    const where = orderWhere('store-1', {
      from: '2026-12-01',
      to: '2026-12-10',
      timezone: 'Asia/Dubai',
    });
    expect(where.processedAt).toEqual({
      gte: new Date('2026-11-30T20:00:00.000Z'),
      lt: new Date('2026-12-10T20:00:00.000Z'),
    });
  });

  it('supports an open-ended range', () => {
    expect(orderWhere('store-1', { from: '2026-12-01' }).processedAt).toEqual({
      gte: new Date('2026-12-01T00:00:00.000Z'),
    });
  });

  it('rejects impossible or reversed dates', () => {
    expect(() => orderWhere('store-1', { from: '2026-02-30' })).toThrow(
      BadRequestException,
    );
    expect(() =>
      orderWhere('store-1', { from: '2026-12-10', to: '2026-12-01' }),
    ).toThrow(BadRequestException);
  });
});
