import {
  ShipmentComponentDto,
  ConditionAllocationResponseDto,
} from './order-condition-response.dto';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { OrderConfirmationDto } from './order-confirmation.dto';
import {
  EcommerceOrderStatus,
  EcommercePaymentStatus,
  EcommercePlatform,
} from '@prisma/client';

export class FulfillmentLineItemDto {
  @ApiProperty({ description: 'Product title' })
  title: string;

  @ApiProperty({ description: 'Product SKU' })
  sku: string;

  @ApiProperty({ description: 'Quantity to fulfill' })
  quantity: number;

  @ApiPropertyOptional({
    nullable: true,
    example: 'DH564BJ0',
    description:
      'Internal Product Tracking Code, resolved by matching SKU against a linked warehouse variant. Null when the line has no matching warehouse product yet — the courier contents field falls back to the title in that case.',
  })
  productCode?: string | null;
}

export class EcommerceOrderProductDto {
  @ApiProperty({ description: 'Provider line-item or snapshot identifier' })
  lineItemId: string;

  @ApiPropertyOptional({ nullable: true })
  productId: string | null;

  @ApiPropertyOptional({ nullable: true })
  variantId: string | null;

  @ApiProperty({ description: 'Product title captured on the order' })
  title: string;

  @ApiPropertyOptional({ nullable: true })
  variantTitle: string | null;

  @ApiPropertyOptional({ nullable: true })
  sku: string | null;

  @ApiProperty({ minimum: 1 })
  quantity: number;

  @ApiPropertyOptional({ nullable: true, example: '149.9000' })
  unitPrice: string | null;

  @ApiPropertyOptional({ nullable: true, example: '299.8000' })
  totalPrice: string | null;

  @ApiProperty({ example: 'MAD' })
  currency: string;

  @ApiPropertyOptional({ nullable: true, format: 'uri' })
  imageUrl: string | null;
}

export class EcommerceOrderProductsDto {
  @ApiProperty({ description: 'Zomaal internal order ID', format: 'uuid' })
  orderId: string;

  @ApiProperty({ enum: EcommercePlatform })
  platform: EcommercePlatform;

  @ApiProperty({ description: 'Source-platform order identifier' })
  externalOrderId: string;

  @ApiProperty({ description: 'Visible source order reference' })
  orderReference: string;

  @ApiProperty({ example: 'MAD' })
  currency: string;

  @ApiProperty({ description: 'Total quantity across returned product lines' })
  itemCount: number;

  @ApiProperty({ description: 'Number of distinct returned product lines' })
  productLineCount: number;

  @ApiProperty({
    description:
      'False only when the provider order contains more lines than this response can safely return.',
  })
  complete: boolean;

  @ApiProperty({ type: [EcommerceOrderProductDto] })
  products: EcommerceOrderProductDto[];
}

export class EcommerceFulfillmentPreviewDto {
  @ApiProperty({ enum: EcommercePlatform, description: 'Source platform' })
  platform: EcommercePlatform;

  @ApiProperty({ description: 'External order identifier' })
  externalOrderId: string;

  @ApiProperty({ description: 'Visible order reference (e.g. #1001)' })
  orderReference: string;

  @ApiProperty({
    description: 'Recipient name',
    required: false,
    nullable: true,
  })
  recipientName: string | null;

  @ApiProperty({
    description: 'Recipient phone number',
    required: false,
    nullable: true,
  })
  recipientPhone: string | null;

  @ApiProperty({
    description: 'Combined address lines',
    required: false,
    nullable: true,
  })
  address: string | null;

  @ApiProperty({ description: 'City', required: false, nullable: true })
  city: string | null;

  @ApiProperty({ description: 'Country', required: false, nullable: true })
  country: string | null;

  @ApiProperty({ description: 'Order currency (e.g. MAD, USD)' })
  currency: string;

  @ApiProperty({ description: 'Outstanding amount / Cash On Delivery amount' })
  codAmount: string;

  @ApiProperty({
    type: [FulfillmentLineItemDto],
    description: 'Unfulfilled physical line items',
  })
  lineItems: FulfillmentLineItemDto[];

  @ApiProperty({
    description: 'Customer notes',
    required: false,
    nullable: true,
  })
  notes: string | null;

  @ApiProperty({
    enum: EcommerceOrderStatus,
    description: 'Platform order status',
  })
  status: EcommerceOrderStatus;

  @ApiProperty({
    enum: EcommercePaymentStatus,
    description: 'Financial payment status',
  })
  financialStatus: EcommercePaymentStatus;

  @ApiProperty({
    description: 'Fulfillment status from platform',
    required: false,
    nullable: true,
  })
  fulfillmentStatus: string | null;

  @ApiProperty({
    description:
      'Cash the courier will collect if the order is dispatched now, in collectCurrency. "0.00" for an order paid online. Null when dispatchBlockedReason is set, or when no exchange rate is available.',
    type: String,
    nullable: true,
  })
  collectAmount: string | null;

  @ApiProperty({ description: 'Currency couriers collect in', example: 'MAD' })
  collectCurrency: string;

  @ApiProperty({
    description:
      'Why dispatch would refuse this order for every courier, for example a refunded payment or a missing address. Null when nothing blocks it. Checks that depend on the chosen courier, such as the city, or on Zomaal holds, such as the blacklist, run only when dispatching.',
    type: String,
    nullable: true,
  })
  dispatchBlockedReason: string | null;
}

export class EcommerceOrderDto {
  @ApiProperty({ description: 'Zomaal internal order ID' })
  id: string;

  @ApiProperty({ description: 'External order ID' })
  externalOrderId: string;

  @ApiProperty({ description: 'Order name/reference' })
  orderName: string | null;

  @ApiProperty({ enum: EcommercePlatform, description: 'Source platform' })
  platform: EcommercePlatform;

  @ApiProperty({ enum: EcommerceOrderStatus })
  status: EcommerceOrderStatus;

  @ApiProperty({ enum: EcommercePaymentStatus })
  financialStatus: EcommercePaymentStatus;

  @ApiProperty({ description: 'Fulfillment status' })
  fulfillmentStatus: string | null;

  @ApiProperty({ description: 'Order currency' })
  currency: string;

  @ApiProperty({
    description: 'Gross sales before discounts',
    example: '249.98',
  })
  grossSales: string;

  @ApiProperty({ description: 'Total discount amount', example: '25.00' })
  discounts: string;

  @ApiProperty({
    description: 'Shipping cost charged to the customer',
    example: '10.00',
  })
  shipping: string;

  @ApiProperty({ description: 'Total refunded amount', example: '0.00' })
  refunds: string;

  @ApiProperty({
    description: 'Net sales after discounts and refunds',
    example: '224.98',
  })
  netSales: string;

  @ApiProperty({
    description: 'Total amount collected from customer',
    example: '234.98',
  })
  totalCollected: string;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Cash on delivery amount (MAD)',
    example: '234.98',
  })
  codAmount: string | null;

  @ApiPropertyOptional({
    nullable: true,
    enum: ['PENDING', 'COLLECTED', 'FAILED'],
    description:
      'Null when no cash is collected through a Zomaal courier. PENDING from dispatch; COLLECTED when the courier reports the parcel paid, or the platform marks the order paid after delivery; FAILED when the parcel is refused, returned or cancelled. Never set by hand.',
  })
  codStatus: string | null;

  @ApiProperty({ description: 'Number of items' })
  itemCount: number;

  @ApiProperty({
    description: 'When the order was processed',
    format: 'date-time',
  })
  processedAt: string;

  @ApiPropertyOptional({ nullable: true, format: 'date-time' })
  cancelledAt: string | null;

  @ApiPropertyOptional({
    type: () => EcommerceOrderDispatchDto,
    nullable: true,
  })
  dispatch: EcommerceOrderDispatchDto | null;

  @ApiProperty({
    type: () => OrderConfirmationDto,
    description: 'Confirmation call outcome (Home "Confirmation" tab).',
  })
  confirmation: OrderConfirmationDto;
}

export class EcommerceOrderDispatchDto {
  @ApiProperty({
    enum: [
      'SENDIT',
      'QUICKLIVRAISON',
      'FORCELOG',
      'OZONEEXPRESS',
      'OLIVRAISON',
      'CATHEDIS',
      'DIGYLOG',
    ],
  })
  provider: string;

  @ApiProperty({ example: 'ORD-A1B2C3D4' })
  merchantTracking: string;

  @ApiPropertyOptional({ nullable: true, example: 'OZ123456789MA' })
  providerTracking: string | null;

  @ApiProperty({ enum: ['PENDING', 'DISPATCHED', 'FAILED'] })
  status: string;

  @ApiPropertyOptional({ nullable: true })
  errorMessage: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt: string;
}

export class PaginationDto {
  @ApiProperty({ description: 'Total number of items' })
  total: number;

  @ApiProperty({ description: 'Current page number' })
  page: number;

  @ApiProperty({ description: 'Number of items per page' })
  limit: number;

  @ApiProperty({ description: 'Total number of pages' })
  totalPages: number;
}

export class ScannedShipmentProductDto {
  @ApiProperty({ format: 'uuid' }) orderLineId: string;
  @ApiProperty({ enum: ['STANDARD', 'BUNDLE'] }) kind: string;
  @ApiProperty({ type: [ShipmentComponentDto] })
  components: ShipmentComponentDto[];
  @ApiProperty({ type: [ConditionAllocationResponseDto] })
  allocations: ConditionAllocationResponseDto[];
  @ApiProperty({ type: Boolean, nullable: true }) conditionComplete:
    | boolean
    | null;
  @ApiProperty() conditionRevision: number;

  @ApiProperty({ example: 'DH564BJ0' })
  productCode: string;

  @ApiProperty({ example: 'Nike T-Shirt Black M' })
  productName: string;

  @ApiProperty({ example: 2 })
  quantity: number;

  @ApiProperty({
    nullable: true,
    enum: ['GOOD', 'DAMAGED', 'LOST', 'RETURNED', 'MISSING', 'MIXED'],
    description: 'Null until a condition has been recorded for this line.',
  })
  condition: string | null;

  @ApiProperty({ nullable: true, example: '120.00' })
  damageCost: string | null;
}

export class ScannedShipmentResponseDto {
  @ApiProperty({ format: 'uuid', description: 'Zomaal internal order ID' })
  orderId: string;

  @ApiProperty({
    nullable: true,
    example: '#10482',
    description: 'Visible order reference shown to the merchant',
  })
  orderName: string | null;

  @ApiProperty({
    enum: ['ZOMAAL_COURIER', 'PLATFORM_TRACKING'],
    description:
      'ZOMAAL_COURIER — dispatched through one of our own courier integrations ' +
      '(Sendit/QuickLivraison/ForceLog/OzoneExpress), or Ameex by a verified order reference. Ameex has no Zomaal dispatchStatus. ' +
      'PLATFORM_TRACKING — fulfilled via a 3rd-party shipping plugin on the ' +
      "e-commerce platform (any carrier); resolved from the order's Timeline " +
      'tracking data instead of a Zomaal dispatch — dispatchStatus is always null here.',
  })
  source: 'ZOMAAL_COURIER' | 'PLATFORM_TRACKING';

  @ApiProperty({
    example: 'SENDIT',
    description:
      'One of SENDIT/QUICKLIVRAISON/FORCELOG/OZONEEXPRESS/AMEEX/OLIVRAISON/CATHEDIS/DIGYLOG for source=ZOMAAL_COURIER, ' +
      'or the carrier name as reported by the platform (e.g. "FedEx", "DHL") for ' +
      'source=PLATFORM_TRACKING — open-ended, not a fixed enum.',
  })
  provider: string;

  @ApiProperty({ example: 'SH92831' })
  trackingNumber: string;

  @ApiPropertyOptional({
    nullable: true,
    enum: ['PENDING', 'DISPATCHED', 'FAILED'],
    description:
      'Whether we succeeded in handing the parcel to the courier. Only present for ' +
      'source=ZOMAAL_COURIER — always null for source=PLATFORM_TRACKING, which has no ' +
      'Zomaal dispatch step. Does not change again after that — this is NOT the shipment ' +
      'tracking status, see `status` for that.',
  })
  dispatchStatus: string | null;

  @ApiPropertyOptional({
    nullable: true,
    example: 'IN_TRANSIT',
    description:
      'The live shipment status — what the mockup\'s "Current Status: 🟢 In Transit" ' +
      'refers to. For source=ZOMAAL_COURIER this is a ShippingShipmentStatus value ' +
      '(IN_TRANSIT/OUT_FOR_DELIVERY/DELIVERED/...); for source=PLATFORM_TRACKING this is ' +
      "the order's Timeline currentStatus (an OrderEventType value, e.g. " +
      'OUT_FOR_DELIVERY/DELIVERED/DELIVERY_FAILED) — same shape, different vocabulary. ' +
      'Always read fresh from the database, never from a scanned QR payload (status ' +
      "changes after printing). Null only when there's no status yet.",
  })
  status: string | null;

  @ApiProperty({ type: [ScannedShipmentProductDto] })
  products: ScannedShipmentProductDto[];
}

export class RecordedProductConditionResponseDto {
  @ApiProperty({ format: 'uuid' })
  orderId: string;

  @ApiProperty({ example: 'DH564BJ0' })
  productCode: string;

  @ApiProperty({
    enum: ['GOOD', 'DAMAGED', 'LOST', 'RETURNED', 'MISSING'],
  })
  condition: string;

  @ApiProperty({ nullable: true, example: '120.00' })
  damageCost: string | null;

  @ApiProperty({ nullable: true, example: 'Tear on left sleeve' })
  notes: string | null;

  @ApiProperty({ format: 'date-time' })
  recordedAt: string;

  @ApiProperty({
    description:
      'True when this recorded a stock movement (GOOD/RETURNED restock on-hand, DAMAGED moves to the damaged bucket). False for LOST/MISSING — nothing physical came back — or when the line has no linked inventory item.',
  })
  inventoryUpdated: boolean;
}

export class OrderFinancialEventDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({
    enum: [
      'REVENUE_RECOGNIZED',
      'REVENUE_REINSTATED',
      'REVENUE_REVERSED',
      'DAMAGE_LOSS',
      'SHIPPING_LOSS',
    ],
    description:
      'SHIPPING_LOSS — shipping paid for a parcel refused or returned before delivery.',
  })
  type: string;

  @ApiProperty({ example: '600.00' })
  revenue: string;

  @ApiProperty({ example: '150.00' })
  productCost: string;

  @ApiProperty({ example: '50.00' })
  shippingCost: string;

  @ApiProperty({ example: '0.00' })
  damageCost: string;

  @ApiProperty({ example: '0.00' })
  giftCost: string;

  @ApiProperty({ example: '0.00' })
  packagingCost: string;

  @ApiProperty({
    example: '400.00',
    description: 'Signed contribution to profit from this event.',
  })
  netProfitImpact: string;

  @ApiProperty({ example: 'Carrier marked shipment as delivered' })
  reason: string;

  @ApiProperty({ format: 'date-time' })
  createdAt: string;
}

export class OrderFinancialSummaryDto {
  @ApiProperty({ format: 'uuid' })
  orderId: string;

  @ApiProperty({ example: 'MAD' })
  currency: string;

  @ApiProperty({
    example: '600.00',
    description:
      'Recognized revenue net of any reversal — 0 until DELIVERED. For orders with no ' +
      "Zomaal dispatch, DELIVERED is read from the order's Timeline currentStatus instead " +
      'of a courier shipment status.',
  })
  revenue: string;

  @ApiProperty({ example: '150.00' })
  productCost: string;

  @ApiProperty({
    example: '50.00',
    description:
      "For orders dispatched via one of Zomaal's own couriers, the actual courier fee. " +
      'For orders fulfilled via a 3rd-party shipping plugin (any carrier — Zomaal has no ' +
      'visibility into what that carrier charged the merchant), this falls back to the ' +
      'amount charged to the customer for shipping — a proxy for the real cost, not it.',
  })
  shippingCost: string;

  @ApiProperty({ example: '0.00' })
  damageCost: string;

  @ApiProperty({
    example: '0.00',
    description:
      "Cost of the product's gift (the gift's purchase cost × gift quantity × units). " +
      'Counted at delivery and kept if the order is later returned (gifts are not restocked).',
  })
  giftCost: string;

  @ApiProperty({
    example: '0.00',
    description:
      "Packaging consumed at delivery, priced at the merchant's latest Zomaal Shop purchase " +
      'of each material (catalog price if none). Kept if the order is later returned.',
  })
  packagingCost: string;

  @ApiProperty({
    example: '400.00',
    description:
      "Sum of every event's netProfitImpact — always correct regardless of event mix.",
  })
  netProfit: string;

  @ApiProperty({ type: [OrderFinancialEventDto] })
  events: OrderFinancialEventDto[];
}

export class FinancialSyncResultDto {
  @ApiProperty({
    description: 'True when this call created a new financial event.',
  })
  applied: boolean;

  @ApiProperty({
    enum: [
      'NOT_DISPATCHED',
      'NO_CARRIER_STATUS_YET',
      'IN_PROGRESS',
      'DELIVERED',
      'CANCELLED',
    ],
    description:
      'NOT_DISPATCHED/NO_CARRIER_STATUS_YET/IN_PROGRESS all mean applied=false with no error — they are expected states, not failures.',
  })
  reason: string;

  @ApiPropertyOptional({
    enum: [
      'PENDING',
      'CONFIRMED',
      'PICKUP_PENDING',
      'PICKED_UP',
      'AT_WAREHOUSE',
      'IN_TRANSIT',
      'OUT_FOR_DELIVERY',
      'POSTPONED',
      'UNREACHABLE',
      'DELIVERED',
      'CANCELLED',
      'REFUSED',
      'RETURN_PENDING',
      'RETURN_IN_TRANSIT',
      'RETURNED_TO_WAREHOUSE',
      'RETURN_INSPECTION',
      'RETURNED_TO_STOCK',
      'RETURNED_TO_SELLER',
      'UNKNOWN',
    ],
    description:
      'The live carrier status this decision was based on. Omitted when there is no linked shipment yet.',
  })
  shipmentStatus?: string;
}

export class EcommerceOrderListDto {
  @ApiProperty({
    type: [EcommerceOrderDto],
    description: 'List of synchronized orders',
  })
  data: EcommerceOrderDto[];

  @ApiProperty({ type: PaginationDto, description: 'Pagination metadata' })
  pagination: PaginationDto;
}
