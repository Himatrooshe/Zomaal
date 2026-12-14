import { Subject } from 'rxjs';

/**
 * In-process signal that a store's packaging stock or Auto Order settings may
 * have changed (delivery consumption, stock edits, Shop deliveries, settings).
 * Auto Order (ZomaalShopModule) listens and re-checks that store. Kept here as
 * a plain module-level subject so warehouse/ecommerce code can emit without
 * depending on the Shop module. The listener re-reads committed data, so a
 * signal sent before its transaction commits is harmless.
 */
export const packagingStockChanged = new Subject<{ storeId: string }>();

export function signalPackagingStockChanged(storeId: string): void {
  packagingStockChanged.next({ storeId });
}
