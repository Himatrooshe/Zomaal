import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  BlacklistedOrderStatus,
  EcommerceOrderStatus,
  EcommercePlatform,
} from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { strictInteger, trimText } from '../../common/calendar-date.util';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const BLACKLIST_DECISION_ACTIONS = ['SEND_ANYWAY', 'CANCEL'] as const;
export type BlacklistDecisionAction =
  (typeof BLACKLIST_DECISION_ACTIONS)[number];

// ---------- requests ----------

export class BlacklistedOrdersQueryDto {
  @ApiPropertyOptional({
    description:
      'Inclusive first order date (when the order was placed) in `timezone`. Omit both bounds for all time.',
    example: '2026-12-01',
    pattern: DATE_PATTERN.source,
  })
  @IsOptional()
  @Matches(DATE_PATTERN)
  from?: string;

  @ApiPropertyOptional({
    description: 'Inclusive last order date in `timezone`.',
    example: '2026-12-31',
    pattern: DATE_PATTERN.source,
  })
  @IsOptional()
  @Matches(DATE_PATTERN)
  to?: string;

  @ApiPropertyOptional({
    description: 'IANA timezone for the date bounds. Times are stored in UTC.',
    default: 'UTC',
    example: 'Asia/Dubai',
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone: string = 'UTC';

  @ApiPropertyOptional({
    enum: BlacklistedOrderStatus,
    description:
      'Filter tab. Omit for all. `counts` in the response always covers every tab for the same dates and search.',
  })
  @IsOptional()
  @IsEnum(BlacklistedOrderStatus)
  status?: BlacklistedOrderStatus;

  @ApiPropertyOptional({
    description: 'Order number, customer phone or customer name.',
    maxLength: 100,
  })
  @IsOptional()
  @Transform(trimText)
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 1000000, default: 1 })
  @IsOptional()
  @Transform(strictInteger)
  @IsInt()
  @Min(1)
  @Max(1000000)
  page?: number = 1;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Transform(strictInteger)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

export class BlacklistDecisionDto {
  @ApiProperty({
    enum: BLACKLIST_DECISION_ACTIONS,
    description:
      '`SEND_ANYWAY` releases the order for courier dispatch. `CANCEL` cancels it in Zomaal (manual orders become CANCELLED; platform orders stay open on the platform but can no longer be dispatched).',
  })
  @IsIn(BLACKLIST_DECISION_ACTIONS)
  action!: BlacklistDecisionAction;
}

// ---------- responses ----------

export class BlacklistedOrderCustomerDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: '+212600000000', description: 'E.164.' })
  phone!: string;
  @ApiProperty({ nullable: true, type: String }) name!: string | null;
  @ApiProperty({ nullable: true, type: String }) address!: string | null;
  @ApiProperty({ nullable: true, type: String }) city!: string | null;
  @ApiProperty({ description: 'Current blacklist state of the customer.' })
  isBlacklisted!: boolean;
}

export class BlacklistedOrderLineDto {
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) sku!: string | null;
  @ApiProperty() quantity!: number;
  @ApiProperty({ example: '0.00' }) unitPrice!: string;
  @ApiProperty({ example: '0.00' }) totalPrice!: string;
}

export class BlacklistedOrderDispatchDto {
  @ApiProperty({ example: 'SENDIT' }) provider!: string;
  @ApiProperty({ description: 'PENDING / DISPATCHED / FAILED.' })
  status!: string;
  @ApiProperty({ nullable: true, type: String }) trackingNumber!: string | null;
}

export class BlacklistedOrderDto {
  @ApiProperty({ format: 'uuid', description: 'Order id.' })
  orderId!: string;
  @ApiProperty({ nullable: true, type: String }) orderName!: string | null;
  @ApiProperty() externalOrderId!: string;
  @ApiProperty({ enum: EcommercePlatform }) platform!: EcommercePlatform;
  @ApiProperty({ enum: EcommerceOrderStatus })
  orderStatus!: EcommerceOrderStatus;
  @ApiProperty({ nullable: true, type: String })
  fulfillmentStatus!: string | null;
  @ApiProperty({
    format: 'date-time',
    description: 'When the order was placed.',
  })
  placedAt!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ example: '0.00' }) totalCollected!: string;
  @ApiProperty({ nullable: true, type: String, example: '0.00' })
  codAmount!: string | null;
  @ApiProperty() itemCount!: number;
  @ApiProperty({ type: [BlacklistedOrderLineDto] })
  lines!: BlacklistedOrderLineDto[];
  @ApiProperty({ nullable: true, type: String })
  shippingCity!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Entered shipping address (manual orders only).',
  })
  shippingAddress!: string | null;
  @ApiProperty({ type: BlacklistedOrderCustomerDto })
  customer!: BlacklistedOrderCustomerDto;
  @ApiProperty({ type: BlacklistedOrderDispatchDto, nullable: true })
  dispatch!: BlacklistedOrderDispatchDto | null;

  @ApiProperty({
    enum: BlacklistedOrderStatus,
    description:
      'PENDING = held, waiting for Send anyway / Cancel shipment (dispatch blocked). SENT_ANYWAY / CANCELLED = decided (flagged). WARNED = flagged only.',
  })
  status!: BlacklistedOrderStatus;
  @ApiProperty({
    description: 'True when Blacklist Protection cancelled it without asking.',
  })
  automatic!: boolean;
  @ApiProperty({ format: 'date-time' }) flaggedAt!: string;
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  decidedAt!: string | null;
  @ApiProperty({
    description:
      'Send anyway / Cancel shipment are available (PENDING or WARNED, and not handed to a courier for Cancel).',
  })
  canDecide!: boolean;
  @ApiProperty({
    description:
      'Cancelled in Zomaal only: the merchant must also cancel it on Shopify / YouCan / Lightfunnels.',
  })
  platformCancelRequired!: boolean;
}

export class BlacklistedOrderCountsDto {
  @ApiProperty() all!: number;
  @ApiProperty() pending!: number;
  @ApiProperty({ description: 'SENT_ANYWAY ("Approved" tab).' })
  sentAnyway!: number;
  @ApiProperty() cancelled!: number;
  @ApiProperty() warned!: number;
}

export class BlacklistedOrdersResponseDto {
  @ApiProperty({ type: [BlacklistedOrderDto], description: 'Newest first.' })
  orders!: BlacklistedOrderDto[];
  @ApiProperty({
    type: BlacklistedOrderCountsDto,
    description:
      'Per-tab counts for the same date range and search, ignoring `status`.',
  })
  counts!: BlacklistedOrderCountsDto;
  @ApiProperty({ description: 'Rows matching every filter, including status.' })
  total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
}
