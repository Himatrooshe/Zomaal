import { AccessController } from './access.controller';
import { PERMISSIONS, PERMISSIONS_BY_MODULE, ALL_PERMISSIONS } from './permissions';
import type { StoreAccessService } from './store-access.service';

describe('AccessController', () => {
  it('returns session bootstrap from StoreAccessService.session', async () => {
    const session = jest.fn().mockResolvedValue({
      storeId: 'store-1',
      baseCurrency: 'MAD',
      isOwner: false,
      staffMemberId: 'staff-1',
      status: 'ACTIVE',
      roleName: 'Operations Manager',
      effectivePermissions: [PERMISSIONS.ORDERS_VIEW],
      permissionsByModule: {
        ...Object.fromEntries(
          Object.keys(PERMISSIONS_BY_MODULE).map((m) => [m, []]),
        ),
        orders: [PERMISSIONS.ORDERS_VIEW],
      },
    });
    const controller = new AccessController({
      session,
    } as unknown as StoreAccessService);

    const result = await controller.me({ userId: 'user-1' } as never);

    expect(session).toHaveBeenCalledWith('user-1');
    expect(result.isOwner).toBe(false);
    expect(result.effectivePermissions).toEqual([PERMISSIONS.ORDERS_VIEW]);
  });

  it('returns the full permission catalogue grouped by module', () => {
    const controller = new AccessController({} as StoreAccessService);
    const result = controller.catalogue();

    expect(result.modules).toHaveLength(Object.keys(PERMISSIONS_BY_MODULE).length);
    const allKeys = result.modules.flatMap((m) => m.permissions);
    expect(allKeys).toEqual(expect.arrayContaining(ALL_PERMISSIONS));
    expect(allKeys).toHaveLength(ALL_PERMISSIONS.length);
  });

  it('labels every module and permission in Staff Details order', () => {
    const controller = new AccessController({} as StoreAccessService);
    const { modules } = controller.catalogue();

    expect(modules.map((m) => m.label)).toEqual([
      'Products',
      'Purchases',
      'Orders',
      'Returns',
      'Expenses',
      'Integrations',
      'Risk Center',
      'Shop',
      'Advertisement',
      'Home & Analytics',
    ]);
    for (const m of modules) {
      expect(m.description.length).toBeGreaterThan(0);
      expect(m.permissionDetails.map((d) => d.key)).toEqual(m.permissions);
      for (const d of m.permissionDetails) {
        expect(d.label.length).toBeGreaterThan(0);
        expect(d.description.length).toBeGreaterThan(0);
      }
    }
    const byModule = Object.fromEntries(modules.map((m) => [m.module, m]));
    expect(byModule.analytics).toMatchObject({ hidden: true, enforced: true });
    expect(byModule.integrations).toMatchObject({
      hidden: false,
      enforced: false,
    });
    expect(modules.some((m) => m.label === 'Billing')).toBe(false);
  });
});
