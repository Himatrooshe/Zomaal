import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ShippingService } from './shipping.service';
import { findOzoneExpressCityId } from './ozoneexpress-city';

const CITIES = {
  '1': { ID: 1, NAME: 'Fès' },
  '2': { ID: 2, NAME: 'Tanger' },
  '3': { ID: 3, NAME: 'Same Name' },
  '4': { ID: 4, NAME: 'same name' },
};

describe('findOzoneExpressCityId', () => {
  it.each([
    ['2', '2'],
    ['Tanger', '2'],
    ['  tanger ', '2'],
    ['FES', '1'],
  ])('accepts %j as city %s', (city, id) => {
    expect(findOzoneExpressCityId({ CITIES }, city)).toBe(id);
    expect(findOzoneExpressCityId(Object.values(CITIES), city)).toBe(id);
  });

  it.each(['Tangier', 'Tang', '99', 'الرباط'])('refuses %j', (city) => {
    expect(() => findOzoneExpressCityId({ CITIES }, city)).toThrow(
      /not in the OzoneExpress city list.*\/shipping\/ozoneexpress\/cities/,
    );
  });

  it('refuses a name that belongs to two cities, but accepts its ID', () => {
    expect(() => findOzoneExpressCityId({ CITIES }, 'Same Name')).toThrow(
      BadRequestException,
    );
    expect(findOzoneExpressCityId({ CITIES }, '4')).toBe('4');
  });

  it.each([null, 'error', {}, { CITIES: {} }, { RESULT: 'ERROR' }])(
    'asks to try again when the list is unreadable: %j',
    (catalog) => {
      expect(() => findOzoneExpressCityId(catalog, 'Tanger')).toThrow(
        ServiceUnavailableException,
      );
    },
  );
});

describe('ShippingService.resolveOzoneExpressCityId', () => {
  const service = (getCities: jest.Mock) =>
    Object.assign(Object.create(ShippingService.prototype) as object, {
      ozoneExpressClient: { getCities },
    }) as unknown as ShippingService;

  it('looks the city up in the live list', async () => {
    const getCities = jest.fn().mockResolvedValue({ CITIES });
    await expect(
      service(getCities).resolveOzoneExpressCityId('tanger'),
    ).resolves.toBe('2');
  });

  it('asks to try again when the list cannot be loaded', async () => {
    const getCities = jest.fn().mockRejectedValue(new Error('down'));
    await expect(
      service(getCities).resolveOzoneExpressCityId('Tanger'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
