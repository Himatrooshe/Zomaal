import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionGuard } from '../access/permission.guard';
import { RequirePermission } from '../access/require-permission.decorator';
import { CurrentStoreAccess } from '../access/current-store-access.decorator';
import type { StoreAccess } from '../access/store-access.service';
import { PERMISSIONS } from '../access/permissions';
import { ApiErrorDto } from '../common/dto/api-error.dto';
import { StorefrontService } from './storefront.service';
import { CartService } from './cart.service';
import { AddressService } from './address.service';
import { CheckoutService } from './checkout.service';
import { ShopOrdersService } from './shop-orders.service';
import {
  AddCartItemDto,
  CancelShopOrderDto,
  CheckoutPreviewDto,
  CreateShopAddressDto,
  ListShopOrdersDto,
  ListShopProductsDto,
  PlaceShopOrderDto,
  UpdateCartItemDto,
  UpdateShopAddressDto,
} from './dto/shop.dto';
import {
  ShopAddressDto,
  ShopCartDto,
  ShopCategoryDto,
  ShopFavoriteStateDto,
  ShopMessageDto,
  ShopOrderCountsDto,
  ShopOrderDetailDto,
  ShopOrderListItemDto,
  ShopProductCardDto,
  ShopProductDetailDto,
  ShopProductPageDto,
  ShopReorderResultDto,
} from './dto/shop-response.dto';
import { RequirePlanFeature } from '../billing/billing.decorators';
import { PLAN_FEATURES } from '../billing/plan-features';

const OBJ = { schema: { type: 'object' } } as const;

/**
 * The merchant-facing Zomaal Shop (mobile app screens: Shop, Search,
 * Product Details, Favorites, My Cart, Shipping Address, Checkout,
 * Order Placed, My Orders, Order Details). Browsing needs shop.view; anything that
 * changes the cart, addresses or orders needs shop.purchase. Owners hold
 * both. Favorites, cart, addresses and orders are per store, shared by the
 * owner and their staff.
 */
@ApiTags('Zomaal Shop')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@ApiUnauthorizedResponse({
  description: 'Missing or invalid Zomaal access token.',
  type: ApiErrorDto,
})
@ApiForbiddenResponse({
  description: 'Missing shop.view / shop.purchase permission.',
  type: ApiErrorDto,
})
@RequirePlanFeature(PLAN_FEATURES.SHOP)
@Controller('shop')
export class ShopController {
  constructor(
    private readonly storefront: StorefrontService,
    private readonly cart: CartService,
    private readonly addresses: AddressService,
    private readonly checkout: CheckoutService,
    private readonly orders: ShopOrdersService,
  ) {}

  // ---- Browse ----

  @Get('home')
  @RequirePermission(PERMISSIONS.SHOP_VIEW)
  @ApiOperation({
    summary:
      'Shop home: banners, categories, popular items, cart & favorites counts',
  })
  @ApiOkResponse(OBJ)
  home(@CurrentStoreAccess() access: StoreAccess) {
    return this.storefront.home(access.storeId);
  }

  @Get('categories')
  @RequirePermission(PERMISSIONS.SHOP_VIEW)
  @ApiOperation({
    summary: 'Active categories that have products (with a cover image)',
  })
  @ApiOkResponse({ type: [ShopCategoryDto] })
  categories() {
    return this.storefront.categories();
  }

  @Get('products')
  @RequirePermission(PERMISSIONS.SHOP_VIEW)
  @ApiOperation({
    summary: 'Browse and search products (paginated)',
    description:
      'Shop grid, category lists and the Search screen. search splits into words; each must match name, description, SKU, an option SKU or category name. Filter with categoryId and inStock; page with page/pageSize. No match returns 200 with empty items.',
  })
  @ApiOkResponse({ type: ShopProductPageDto })
  products(
    @CurrentStoreAccess() access: StoreAccess,
    @Query() query: ListShopProductsDto,
  ) {
    return this.storefront.listProducts(access.storeId, query);
  }

  @Get('products/popular')
  @RequirePermission(PERMISSIONS.SHOP_VIEW)
  @ApiOperation({
    summary:
      'Popular items: featured, then best sellers (90 days), then newest',
  })
  @ApiOkResponse({ type: [ShopProductCardDto] })
  popular(@CurrentStoreAccess() access: StoreAccess) {
    return this.storefront.popular(access.storeId);
  }

  @Get('products/:id')
  @RequirePermission(PERMISSIONS.SHOP_VIEW)
  @ApiOperation({
    summary:
      'Product Details: gallery, price/sale price, sizes, colors, variants, specifications',
  })
  @ApiOkResponse({ type: ShopProductDetailDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  product(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.storefront.productDetail(access.storeId, id);
  }

  // ---- Favorites ----

  @Get('favorites')
  @RequirePermission(PERMISSIONS.SHOP_VIEW)
  @ApiOperation({ summary: 'Favorites' })
  @ApiOkResponse({ type: [ShopProductCardDto] })
  favorites(@CurrentStoreAccess() access: StoreAccess) {
    return this.storefront.favorites(access.storeId);
  }

  @Post('favorites/:productId')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(PERMISSIONS.SHOP_VIEW)
  @ApiOperation({ summary: 'Add a product to favorites (idempotent)' })
  @ApiOkResponse({ type: ShopFavoriteStateDto })
  addFavorite(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('productId', ParseUUIDPipe) productId: string,
  ) {
    return this.storefront.addFavorite(access.storeId, productId);
  }

  @Delete('favorites/:productId')
  @RequirePermission(PERMISSIONS.SHOP_VIEW)
  @ApiOperation({ summary: 'Remove a product from favorites (idempotent)' })
  @ApiOkResponse({ type: ShopFavoriteStateDto })
  removeFavorite(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('productId', ParseUUIDPipe) productId: string,
  ) {
    return this.storefront.removeFavorite(access.storeId, productId);
  }

  // ---- Cart ----

  @Get('cart')
  @RequirePermission(PERMISSIONS.SHOP_PURCHASE)
  @ApiOperation({
    summary: 'My Cart',
    description:
      'Prices and stock are re-checked live; lines that can no longer be bought carry a `problem`. autoOrder is the Auto Order card state.',
  })
  @ApiOkResponse({ type: ShopCartDto })
  getCart(@CurrentStoreAccess() access: StoreAccess) {
    return this.cart.get(access.storeId);
  }

  @Post('cart/items')
  @RequirePermission(PERMISSIONS.SHOP_PURCHASE)
  @ApiOperation({
    summary:
      'Add to cart (merges with an existing line for the same product/option)',
  })
  @ApiCreatedResponse({ type: ShopCartDto })
  @ApiConflictResponse({ description: 'Not enough stock.', type: ApiErrorDto })
  addItem(
    @CurrentStoreAccess() access: StoreAccess,
    @Body() dto: AddCartItemDto,
  ) {
    return this.cart.addItem(access.storeId, dto);
  }

  @Patch('cart/items/:id')
  @RequirePermission(PERMISSIONS.SHOP_PURCHASE)
  @ApiOperation({ summary: 'Change a cart line quantity' })
  @ApiOkResponse({ type: ShopCartDto })
  updateItem(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCartItemDto,
  ) {
    return this.cart.updateItem(access.storeId, id, dto.quantity);
  }

  @Delete('cart/items/:id')
  @RequirePermission(PERMISSIONS.SHOP_PURCHASE)
  @ApiOperation({ summary: 'Remove from cart' })
  @ApiOkResponse({ type: ShopCartDto })
  removeItem(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.cart.removeItem(access.storeId, id);
  }

  @Delete('cart')
  @RequirePermission(PERMISSIONS.SHOP_PURCHASE)
  @ApiOperation({ summary: 'Clear All' })
  @ApiOkResponse({ type: ShopCartDto })
  clearCart(@CurrentStoreAccess() access: StoreAccess) {
    return this.cart.clear(access.storeId);
  }

  // ---- Addresses ----

  @Get('addresses')
  @RequirePermission(PERMISSIONS.SHOP_PURCHASE)
  @ApiOperation({
    summary: 'Saved delivery addresses (default first)',
    description:
      'Checkout Shipping Address picker. Send the chosen id as addressId to checkout preview and POST /shop/orders.',
  })
  @ApiOkResponse({ type: [ShopAddressDto] })
  listAddresses(@CurrentStoreAccess() access: StoreAccess) {
    return this.addresses.list(access.storeId);
  }

  @Post('addresses')
  @RequirePermission(PERMISSIONS.SHOP_PURCHASE)
  @ApiOperation({ summary: 'Add Address' })
  @ApiCreatedResponse({ type: ShopAddressDto })
  createAddress(
    @CurrentStoreAccess() access: StoreAccess,
    @Body() dto: CreateShopAddressDto,
  ) {
    return this.addresses.create(access.storeId, dto);
  }

  @Patch('addresses/:id')
  @RequirePermission(PERMISSIONS.SHOP_PURCHASE)
  @ApiOperation({ summary: 'Edit an address, or make it the default' })
  @ApiOkResponse({ type: ShopAddressDto })
  updateAddress(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateShopAddressDto,
  ) {
    return this.addresses.update(access.storeId, id, dto);
  }

  @Delete('addresses/:id')
  @RequirePermission(PERMISSIONS.SHOP_PURCHASE)
  @ApiOperation({ summary: 'Delete an address' })
  @ApiOkResponse({ type: ShopMessageDto })
  deleteAddress(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.addresses.remove(access.storeId, id);
  }

  // ---- Checkout & orders ----

  @Post('checkout/preview')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(PERMISSIONS.SHOP_PURCHASE)
  @ApiOperation({
    summary:
      'Checkout screen: totals, promo code result, address, payment methods, blockers',
    description:
      'Safe to call on every change (promo code typed, address switched). Nothing is reserved until POST /shop/orders. Computed amounts outside the supported monetary range return 400.',
  })
  @ApiOkResponse(OBJ)
  preview(
    @CurrentStoreAccess() access: StoreAccess,
    @Body() dto: CheckoutPreviewDto,
  ) {
    return this.checkout.preview(access, dto);
  }

  @Post('orders')
  @RequirePermission(PERMISSIONS.SHOP_PURCHASE)
  @ApiOperation({
    summary: 'Place the order (Confirm Cash on Delivery Order)',
    description:
      'Atomic: claims the cart, reserves stock, and uses the promo in one transaction. A double-submit cannot create two orders. Cash on Delivery only. Optional autoOrder carries the My Cart Auto Order card; it is applied when the order is delivered. The app then shows Order Placed Successfully.',
  })
  @ApiCreatedResponse({ type: ShopOrderDetailDto })
  @ApiBadRequestResponse({
    description:
      'Empty cart, no address, or Auto Order without Min Stock Level.',
    type: ApiErrorDto,
  })
  @ApiConflictResponse({
    description: 'Stock ran out or the cart changed.',
    type: ApiErrorDto,
  })
  @ApiUnprocessableEntityResponse({
    description: 'Promo code invalid, or payment method unavailable.',
    type: ApiErrorDto,
  })
  placeOrder(
    @CurrentStoreAccess() access: StoreAccess,
    @Body() dto: PlaceShopOrderDto,
  ) {
    return this.checkout.placeOrder(access, dto);
  }

  @Get('orders')
  @RequirePermission(PERMISSIONS.SHOP_VIEW)
  @ApiOperation({
    summary: 'My Zomaal Shop orders',
    description:
      'Figma My Orders: filter with tab (All / Pending / Processing / Shipped / Delivered / Cancelled). No orders returns 200 with []. Cards show "Check details"; canCancel / canOrderAgain drive the detail buttons.',
  })
  @ApiOkResponse({ type: [ShopOrderListItemDto] })
  listOrders(
    @CurrentStoreAccess() access: StoreAccess,
    @Query() query: ListShopOrdersDto,
  ) {
    return this.orders.listForStore(access.storeId, query);
  }

  @Get('orders/counts')
  @RequirePermission(PERMISSIONS.SHOP_VIEW)
  @ApiOperation({
    summary: 'My Orders filter counts',
    description: 'Number of orders behind each My Orders filter.',
  })
  @ApiOkResponse({ type: ShopOrderCountsDto })
  orderCounts(@CurrentStoreAccess() access: StoreAccess) {
    return this.orders.countsForStore(access.storeId);
  }

  @Get('orders/:id')
  @RequirePermission(PERMISSIONS.SHOP_VIEW)
  @ApiOperation({
    summary: 'Order Details',
    description:
      'Items, status, subtotal, delivery fee, promo discount, total and delivery address. PENDING shows "Cancel order" (canCancel); every other status shows "Order again" (canOrderAgain).',
  })
  @ApiOkResponse({ type: ShopOrderDetailDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  orderDetail(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.orders.detailForStore(access.storeId, id);
  }

  @Post('orders/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(PERMISSIONS.SHOP_PURCHASE)
  @ApiOperation({
    summary: 'Cancel a pending order',
    description:
      'Only while PENDING. Stock is returned. Counts toward the Cash on Delivery cancellation limit.',
  })
  @ApiOkResponse({ type: ShopOrderDetailDto })
  @ApiConflictResponse({
    description: 'Order is no longer cancellable.',
    type: ApiErrorDto,
  })
  cancelOrder(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelShopOrderDto,
  ) {
    return this.orders.cancelByMerchant(access.storeId, id, dto.reason);
  }

  @Post('orders/:id/reorder')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(PERMISSIONS.SHOP_PURCHASE)
  @ApiOperation({
    summary: 'Order again',
    description:
      "Puts the order's items back in the cart at today's prices and stock, added to what is already there. Lines no longer available, out of stock, or now needing a size/color are skipped; lines with less stock are reduced. Each line reports what happened so the app can tell the merchant. Not for PENDING orders.",
  })
  @ApiOkResponse({ type: ShopReorderResultDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    description: 'The order is still PENDING.',
    type: ApiErrorDto,
  })
  reorder(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.cart.addFromOrder(access.storeId, id);
  }
}
