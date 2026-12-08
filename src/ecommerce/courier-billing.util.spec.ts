import { Prisma } from '@prisma/client';
import {
  type CourierBillingRow,
  courierBillingSql,
  summarizeCourierBilling,
} from './courier-billing.util';

// Synthetic rate: 1 USD = 10 MAD; anything else has no rate.
const convert = (amount: Prisma.Decimal, currency: string) =>
  Promise.resolve(
    currency === 'MAD' ? amount : currency === 'USD' ? amount.times(10) : null,
  );

function row(overrides: Partial<CourierBillingRow>): CourierBillingRow {
  return {
    courier: 'SENDIT',
    currency: 'MAD',
    outcome: 'delivered',
    paidOut: false,
    collected: 0,
    fees: 0,
    parcels: 1,
    ...overrides,
  };
}

describe('summarizeCourierBilling', () => {
  it('builds the COD statement: collected − delivery fees − return fees', async () => {
    const result = await summarizeCourierBilling(
      [
        row({ collected: 500, fees: 60, parcels: 2, paidOut: true }),
        row({ collected: 300, fees: 30, parcels: 1, paidOut: false }),
        row({ outcome: 'returned', collected: 0, fees: 25, parcels: 1 }),
      ],
      convert,
    );

    expect(result.collected.toFixed(2)).toBe('800.00');
    expect(result.deliveryFees.toFixed(2)).toBe('90.00');
    expect(result.returnFees.toFixed(2)).toBe('25.00');
    expect(result.netPayable.toFixed(2)).toBe('685.00');
    expect(result.paidOut.toFixed(2)).toBe('440.00');
    expect(result.outstanding.toFixed(2)).toBe('245.00');
    expect(result).toMatchObject({
      deliveredParcels: 3,
      returnedParcels: 1,
      paidOutParcels: 2,
    });
  });

  it('breaks the statement down per courier and converts currencies', async () => {
    const result = await summarizeCourierBilling(
      [
        row({ courier: 'SENDIT', collected: 100, fees: 20 }),
        row({ courier: 'AMEEX', currency: 'USD', collected: 10, fees: 1 }),
      ],
      convert,
    );

    expect(
      result.byCourier.map((c) => [c.courier, c.netPayable.toFixed(2)]),
    ).toEqual([
      ['AMEEX', '90.00'],
      ['SENDIT', '80.00'],
    ]);
    expect(result.netPayable.toFixed(2)).toBe('170.00');
  });

  it('leaves rows without an exchange rate out and reports their net', async () => {
    const result = await summarizeCourierBilling(
      [
        row({ collected: 100, fees: 20 }),
        row({ currency: 'XYZ', collected: 50, fees: 5 }),
      ],
      convert,
    );

    expect(result.netPayable.toFixed(2)).toBe('80.00');
    expect(result.deliveredParcels).toBe(1);
    expect(
      result.unconverted.map((u) => [u.currency, u.amount.toFixed(2)]),
    ).toEqual([['XYZ', '45.00']]);
  });

  it('goes negative when return fees exceed the cash collected', async () => {
    const result = await summarizeCourierBilling(
      [row({ outcome: 'returned', fees: 30 })],
      convert,
    );

    expect(result.netPayable.toFixed(2)).toBe('-30.00');
    expect(result.outstanding.toFixed(2)).toBe('-30.00');
  });

  it('is all zeros with no parcels', async () => {
    const result = await summarizeCourierBilling([], convert);
    expect(result.netPayable.toFixed(2)).toBe('0.00');
    expect(result.byCourier).toEqual([]);
  });
});

describe('courierBillingSql', () => {
  it('is scoped to the store and only counts delivered or returned parcels', () => {
    const sql = courierBillingSql('store-1', Prisma.empty);
    expect(sql.values).toContain('store-1');
    expect(sql.values).toEqual(
      expect.arrayContaining(['REFUSED', 'RETURNED_TO_SELLER']),
    );
    expect(sql.sql).toContain(`'DELIVERED'::"ShippingShipmentStatus"`);
    expect(sql.sql).toContain(`orders."codStatus" = 'COLLECTED'`);
  });
});
