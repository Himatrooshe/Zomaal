import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module';
import { CurrencyModule } from '../currency/currency.module';
import { WarehouseModule } from '../warehouse/warehouse.module';
import { ShopController } from './shop.controller';
import { PurchasesController } from './purchases.controller';
import { StorefrontService } from './storefront.service';
import { CartService } from './cart.service';
import { AddressService } from './address.service';
import { CheckoutService } from './checkout.service';
import { ShopOrdersService } from './shop-orders.service';
import { ShopSettingsService } from './shop-settings.service';
import { PurchasesService } from './purchases.service';
import {
  PackagingAutoOrderController,
  PackagingAutoOrderSchedulerController,
} from './packaging-auto-order.controller';
import { PackagingAutoOrderSchedulerGuard } from './packaging-auto-order-scheduler.guard';
import { PackagingAutoOrderService } from './packaging-auto-order.service';

/**
 * Merchant side of the Zomaal Shop plus the Purchases module. The admin
 * panel (SuperAdminModule) imports this for order fulfilment and settings,
 * so order lifecycle rules (restock, auto-purchases, packaging credit) live
 * in one place.
 */
@Module({
  imports: [WarehouseModule, CurrencyModule, BillingModule],
  controllers: [
    ShopController,
    PurchasesController,
    PackagingAutoOrderController,
    PackagingAutoOrderSchedulerController,
  ],
  providers: [
    StorefrontService,
    CartService,
    AddressService,
    CheckoutService,
    ShopOrdersService,
    ShopSettingsService,
    PurchasesService,
    PackagingAutoOrderService,
    PackagingAutoOrderSchedulerGuard,
  ],
  exports: [ShopOrdersService, ShopSettingsService],
})
export class ZomaalShopModule {}
