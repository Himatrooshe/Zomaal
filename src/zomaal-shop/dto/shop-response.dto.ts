import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ShopOrderCancelledBy,
  ShopOrderStatus,
  ShopPaymentMethod,
  ShopPaymentStatus,
} from '@prisma/client';
import { SHOP_ORDER_LIST_TABS, type ShopOrderListTab } from './shop.dto';

// Swagger response contracts for the merchant Zomaal Shop. Money is a
// decimal string with 2 places in the order or Shop currency. Examples are
// placeholders only.

const MONEY = { type: String, example: '0.00' } as const;
const NULLABLE_MONEY = { ...MONEY, nullable: true } as const;
const DATE = { type: String, format: 'date-time' } as const;

// ---- Catalog ----

export class ShopCategoryRefDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() name: string;
}

export class ShopCategoryDto extends ShopCategoryRefDto {
  @ApiProperty({ description: 'Visible products in the category.' })
  productCount: number;

  @ApiProperty({ type: String, nullable: true })
  imageUrl: string | null;
}

export class ShopProductCardDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() name: string;
  @ApiProperty({ type: ShopCategoryRefDto }) category: ShopCategoryRefDto;

  @ApiProperty({
    ...MONEY,
    description:
      'Sale price; for products with options, the cheapest active option.',
  })
  price: string;

  @ApiProperty(NULLABLE_MONEY) compareAtPrice: string | null;

  @ApiProperty({ description: 'true when options have different prices.' })
  priceFrom: boolean;

  @ApiProperty({ example: 'XXX' }) currency: string;
  @ApiProperty({ example: 'piece' }) unitLabel: string;
  @ApiProperty({ type: String, nullable: true }) imageUrl: string | null;
  @ApiProperty() inStock: boolean;
  @ApiProperty() hasVariants: boolean;
  @ApiProperty() isFavorite: boolean;
}

export class ShopProductPageDto {
  @ApiProperty({ type: [ShopProductCardDto] }) items: ShopProductCardDto[];
  @ApiProperty() page: number;
  @ApiProperty() pageSize: number;
  @ApiProperty() total: number;
  @ApiProperty() hasMore: boolean;
}

export class ShopProductImageDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() url: string;
}

export class ShopProductColorDto {
  @ApiProperty() name: string;
  @ApiProperty({ type: String, nullable: true }) hex: string | null;
}

export class ShopProductVariantDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ type: String, nullable: true }) label: string | null;
  @ApiProperty({ type: String, nullable: true }) size: string | null;
  @ApiProperty({ type: String, nullable: true }) color: string | null;
  @ApiProperty({ type: String, nullable: true }) colorHex: string | null;
  @ApiProperty(MONEY) price: string;
  @ApiProperty(NULLABLE_MONEY) compareAtPrice: string | null;
  @ApiProperty() stock: number;
  @ApiProperty() inStock: boolean;
}

export class ShopProductSpecDto {
  @ApiProperty() label: string;
  @ApiProperty() value: string;
}

export class ShopProductDetailDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() name: string;
  @ApiProperty({ type: String, nullable: true }) description: string | null;
  @ApiProperty({ type: ShopCategoryRefDto }) category: ShopCategoryRefDto;
  @ApiProperty({ example: 'XXX' }) currency: string;
  @ApiProperty({ example: 'piece' }) unitLabel: string;
  @ApiProperty(MONEY) price: string;
  @ApiProperty(NULLABLE_MONEY) compareAtPrice: string | null;
  @ApiProperty() stock: number;
  @ApiProperty() inStock: boolean;
  @ApiProperty({ type: [ShopProductImageDto] }) images: ShopProductImageDto[];
  @ApiProperty({ type: String, nullable: true }) imageUrl: string | null;
  @ApiProperty() hasVariants: boolean;
  @ApiProperty({ type: [String] }) sizes: string[];
  @ApiProperty({ type: [ShopProductColorDto] }) colors: ShopProductColorDto[];
  @ApiProperty({ type: [ShopProductVariantDto] })
  variants: ShopProductVariantDto[];
  @ApiProperty({ type: [ShopProductSpecDto] })
  specifications: ShopProductSpecDto[];
  @ApiProperty() isFavorite: boolean;
  @ApiProperty({ description: 'Units of this product already in the cart.' })
  quantityInCart: number;
}

export class ShopFavoriteStateDto {
  @ApiProperty({ format: 'uuid' }) productId: string;
  @ApiProperty() isFavorite: boolean;
}

// ---- Cart ----

export class ShopCartProductDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() name: string;
  @ApiProperty({ example: 'piece' }) unitLabel: string;
  @ApiProperty({ type: String, nullable: true }) imageUrl: string | null;
}

export class ShopCartVariantDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ type: String, nullable: true }) label: string | null;
}

export class ShopCartLineDto {
  @ApiProperty({ format: 'uuid', description: 'Cart item ID.' }) id: string;
  @ApiProperty({ type: ShopCartProductDto }) product: ShopCartProductDto;
  @ApiProperty({ type: ShopCartVariantDto, nullable: true })
  variant: ShopCartVariantDto | null;
  @ApiProperty({ ...MONEY, description: 'Live price.' }) unitPrice: string;
  @ApiProperty(NULLABLE_MONEY) compareAtPrice: string | null;
  @ApiProperty() quantity: number;
  @ApiProperty(MONEY) lineTotal: string;
  @ApiProperty(NULLABLE_MONEY) compareAtLineTotal: string | null;
  @ApiProperty({ example: 'XXX' }) currency: string;
  @ApiProperty() stock: number;

  @ApiProperty({
    type: String,
    nullable: true,
    enum: [
      'UNAVAILABLE',
      'VARIANT_REQUIRED',
      'OUT_OF_STOCK',
      'INSUFFICIENT_STOCK',
    ],
    description: 'Why this line cannot be bought right now; null when fine.',
  })
  problem: string | null;
}

export class ShopCartAutoOrderItemDto {
  @ApiProperty({ format: 'uuid' }) cartItemId: string;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description:
      'The packaging item for this Shop product/option, null when it is not in Packaging yet.',
  })
  packagingMaterialId: string | null;

  @ApiProperty({ description: 'Auto Order already on for this packaging.' })
  enabled: boolean;

  @ApiProperty({ type: Number, nullable: true }) minimumLevel: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Reorder quantity when Auto Order is on.',
  })
  quantity: number | null;
}

export class ShopCartAutoOrderDto {
  @ApiProperty({
    description:
      'Every item in the cart already has Auto Order on in Packaging (initial switch state).',
  })
  enabled: boolean;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Shared minimum level of those items when enabled and they all match; otherwise null.',
  })
  minStockLevel: number | null;

  @ApiProperty({ type: [ShopCartAutoOrderItemDto] })
  items: ShopCartAutoOrderItemDto[];
}

export class ShopCartDto {
  @ApiProperty({ example: 'XXX' }) currency: string;
  @ApiProperty({ type: [ShopCartLineDto] }) items: ShopCartLineDto[];
  @ApiProperty({ description: 'Total units in the cart.' }) itemCount: number;
  @ApiProperty(MONEY) subtotal: string;
  @ApiProperty(MONEY) deliveryFee: string;
  @ApiProperty(NULLABLE_MONEY) freeDeliveryMinSubtotal: string | null;
  @ApiProperty(MONEY) total: string;
  @ApiProperty() hasProblems: boolean;
  @ApiProperty() canCheckout: boolean;

  @ApiProperty({
    type: ShopCartAutoOrderDto,
    description:
      'My Cart Auto Order card. To turn it on, send autoOrder with POST /shop/orders.',
  })
  autoOrder: ShopCartAutoOrderDto;
}

// ---- Addresses ----

export class ShopAddressDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() label: string;
  @ApiProperty() fullName: string;
  @ApiProperty() phone: string;
  @ApiProperty() country: string;
  @ApiProperty() city: string;
  @ApiProperty({ type: String, nullable: true }) district: string | null;
  @ApiProperty() address: string;
  @ApiProperty() isDefault: boolean;
  @ApiProperty({ description: 'One-line address for cards.' })
  formatted: string;
}

export class ShopMessageDto {
  @ApiProperty() message: string;
}

// ---- Orders ----

const ORDER_TAB = {
  enum: SHOP_ORDER_LIST_TABS,
  description: 'My Orders filter this order belongs to.',
} as const;

export class ShopOrderPreviewItemDto {
  @ApiProperty() productName: string;
  @ApiProperty({ type: String, nullable: true }) imageUrl: string | null;
}

class ShopOrderActionsDto {
  @ApiProperty({ description: 'Show "Cancel order" (PENDING only).' })
  canCancel: boolean;

  @ApiProperty({
    description: 'Show "Order again" (every status except PENDING).',
  })
  canOrderAgain: boolean;
}

export class ShopOrderListItemDto extends ShopOrderActionsDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ example: 'ZS-0' }) number: string;
  @ApiProperty({ enum: ShopOrderStatus }) status: ShopOrderStatus;
  @ApiProperty(ORDER_TAB) listTab: ShopOrderListTab;
  @ApiProperty({ description: 'Card "Last update" label.' }) lastUpdate: string;
  @ApiProperty({ enum: ShopPaymentMethod }) paymentMethod: ShopPaymentMethod;
  @ApiProperty({ enum: ShopPaymentStatus }) paymentStatus: ShopPaymentStatus;
  @ApiProperty({ example: 'XXX' }) currency: string;
  @ApiProperty(MONEY) total: string;
  @ApiProperty() itemCount: number;
  @ApiProperty({ type: [ShopOrderPreviewItemDto] })
  preview: ShopOrderPreviewItemDto[];
  @ApiProperty({ type: String, nullable: true }) trackingNumber: string | null;
  @ApiProperty(DATE) createdAt: string;
}

export class ShopOrderCountsDto {
  @ApiProperty() ALL: number;
  @ApiProperty() PENDING: number;
  @ApiProperty({ description: 'CONFIRMED orders.' }) PROCESSING: number;
  @ApiProperty() SHIPPED: number;
  @ApiProperty() DELIVERED: number;
  @ApiProperty() CANCELLED: number;
}

export class ShopOrderItemDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  productId: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  variantId: string | null;
  @ApiProperty() productName: string;
  @ApiProperty({ type: String, nullable: true }) variantLabel: string | null;
  @ApiProperty({ example: 'piece' }) unitLabel: string;
  @ApiProperty({ type: String, nullable: true }) imageUrl: string | null;
  @ApiProperty(MONEY) unitPrice: string;
  @ApiProperty() quantity: number;
  @ApiProperty(MONEY) lineTotal: string;
}

export class ShopOrderAddressDto {
  @ApiProperty() label: string;
  @ApiProperty() fullName: string;
  @ApiProperty() phone: string;
  @ApiProperty() country: string;
  @ApiProperty() city: string;
  @ApiProperty({ type: String, nullable: true }) district: string | null;
  @ApiProperty() address: string;
  @ApiProperty() formatted: string;
}

export class ShopOrderStatusStepDto {
  @ApiProperty() key: string;
  @ApiProperty() title: string;
  @ApiProperty({ ...DATE, nullable: true }) at: string | null;
  @ApiProperty() completed: boolean;
  @ApiProperty() current: boolean;
  @ApiPropertyOptional({ type: String, nullable: true })
  trackingNumber?: string | null;
}

export class ShopOrderTimelineDto {
  @ApiProperty(DATE) placedAt: string;
  @ApiProperty({ ...DATE, nullable: true }) confirmedAt: string | null;
  @ApiProperty({ ...DATE, nullable: true }) shippedAt: string | null;
  @ApiProperty({ ...DATE, nullable: true }) deliveredAt: string | null;
  @ApiProperty({ ...DATE, nullable: true }) cancelledAt: string | null;
}

export class ShopOrderAutoOrderDto {
  @ApiProperty({ description: 'Auto Order was turned on in My Cart.' })
  requested: boolean;

  @ApiProperty({ type: Number, nullable: true }) minStockLevel: number | null;
}

export class ShopOrderDetailDto extends ShopOrderActionsDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ example: 'ZS-0' }) number: string;
  @ApiProperty({ enum: ShopOrderStatus }) status: ShopOrderStatus;
  @ApiProperty(ORDER_TAB) listTab: ShopOrderListTab;
  @ApiProperty() lastUpdate: string;
  @ApiProperty({ enum: ShopPaymentMethod }) paymentMethod: ShopPaymentMethod;
  @ApiProperty({ enum: ShopPaymentStatus }) paymentStatus: ShopPaymentStatus;
  @ApiProperty({ example: 'XXX' }) currency: string;
  @ApiProperty(MONEY) subtotal: string;
  @ApiProperty({ ...MONEY, description: 'Promo discount.' }) discount: string;
  @ApiProperty(MONEY) deliveryFee: string;
  @ApiProperty(MONEY) total: string;
  @ApiProperty({ type: String, nullable: true }) promoCode: string | null;
  @ApiProperty() itemCount: number;
  @ApiProperty({ type: [ShopOrderItemDto] }) items: ShopOrderItemDto[];
  @ApiProperty({ type: ShopOrderAddressDto })
  shippingAddress: ShopOrderAddressDto;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ type: String, nullable: true }) trackingNumber: string | null;

  @ApiProperty({
    type: [ShopOrderStatusStepDto],
    description:
      'Kept for older app builds. The Order Details screen no longer shows a timeline.',
  })
  statusSteps: ShopOrderStatusStepDto[];

  @ApiProperty({ type: ShopOrderTimelineDto }) timeline: ShopOrderTimelineDto;
  @ApiProperty({ enum: ShopOrderCancelledBy, nullable: true })
  cancelledBy: ShopOrderCancelledBy | null;
  @ApiProperty({ type: String, nullable: true }) cancelReason: string | null;
  @ApiProperty({ type: ShopOrderAutoOrderDto })
  autoOrder: ShopOrderAutoOrderDto;
  @ApiProperty(DATE) createdAt: string;
  @ApiProperty(DATE) updatedAt: string;
}

export class ShopReorderLineDto {
  @ApiProperty({ format: 'uuid' }) orderItemId: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  productId: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  variantId: string | null;
  @ApiProperty() productName: string;
  @ApiProperty({ type: String, nullable: true }) variantLabel: string | null;
  @ApiProperty() requestedQuantity: number;
  @ApiProperty() addedQuantity: number;

  @ApiProperty({
    enum: [
      'ADDED',
      'REDUCED',
      'UNAVAILABLE',
      'OPTIONS_CHANGED',
      'OUT_OF_STOCK',
    ],
  })
  status: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Text to show when the line was not fully added.',
  })
  message: string | null;

  @ApiProperty({ ...MONEY, description: 'Price paid in the old order.' })
  previousUnitPrice: string;

  @ApiProperty({ ...NULLABLE_MONEY, description: "Today's price." })
  currentUnitPrice: string | null;

  @ApiProperty() priceChanged: boolean;
}

export class ShopReorderResultDto {
  @ApiProperty({ format: 'uuid' }) orderId: string;
  @ApiProperty() addedLineCount: number;
  @ApiProperty() unavailableLineCount: number;
  @ApiProperty({ description: 'Every line was added in full.' })
  allAdded: boolean;
  @ApiProperty({ type: [ShopReorderLineDto] }) items: ShopReorderLineDto[];
  @ApiProperty({ type: ShopCartDto }) cart: ShopCartDto;
}
