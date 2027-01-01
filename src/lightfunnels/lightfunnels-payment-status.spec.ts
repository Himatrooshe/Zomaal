import { Logger } from '@nestjs/common';
import { mapLightfunnelsPaymentStatus } from './lightfunnels-payment-status';

describe('mapLightfunnelsPaymentStatus', () => {
  it('maps the known statuses without logging', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    expect(mapLightfunnelsPaymentStatus('order-1', ' Paid ')).toBe('PAID');
    expect(mapLightfunnelsPaymentStatus('order-1', 'pending')).toBe('PENDING');
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('logs an unmapped status once per order, without the order ID', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    for (const order of ['order-2', 'order-2', 'order-3']) {
      expect(mapLightfunnelsPaymentStatus(order, 'new_status')).toBe('UNKNOWN');
    }
    expect(warn.mock.calls).toEqual([
      ['Unmapped Lightfunnels payment status "new_status"'],
      ['Unmapped Lightfunnels payment status "new_status"'],
    ]);
    warn.mockRestore();
  });
});
