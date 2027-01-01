import { ConflictException } from '@nestjs/common';
import { CathedisService } from './cathedis.service';
import { CourierCitiesController } from './courier-cities.controller';
import { OlivraisonService } from './olivraison.service';

describe('CourierCitiesController', () => {
  it('returns the Cathedis list without an account', async () => {
    const list = [{ id: 1, name: 'Test city', sectors: [] }];
    const cathedis = new CathedisService(
      {} as never,
      { cities: jest.fn().mockResolvedValue(list) } as never,
      {} as never,
      {} as never,
    );
    const controller = new CourierCitiesController(cathedis, {} as never);
    await expect(controller.getCathedisCities()).resolves.toBe(list);
  });

  it("uses only the current store's Olivraison account", async () => {
    const findUnique = jest.fn().mockResolvedValue(null);
    const getCities = jest.fn();
    const olivraison = Object.create(OlivraisonService.prototype) as object;
    Object.assign(olivraison, {
      prisma: { olivraisonConnection: { findUnique } },
      client: { getCities },
    });
    const controller = new CourierCitiesController(
      {} as never,
      olivraison as never,
    );
    await expect(
      controller.getOlivraisonCities({ storeId: 'store-1' } as never),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(findUnique).toHaveBeenCalledWith({ where: { storeId: 'store-1' } });
    expect(getCities).not.toHaveBeenCalled();
  });
});
