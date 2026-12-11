import { ApiPropertyOptional } from '@nestjs/swagger';
import { EcommercePaymentStatus, EcommercePlatform } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function queryBoolean(value: unknown): unknown {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}

function queryInteger(value: unknown): unknown {
  return typeof value === 'string' &&
    /^\d+$/.test(value) &&
    Number.isSafeInteger(Number(value))
    ? Number(value)
    : value;
}

export class EcommerceOrderQueryDto {
  @ApiPropertyOptional({
    description:
      'Stores tab: only orders from this connected store account (an id from GET /ecommerce/connections).',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID()
  connectionId?: string;

  @ApiPropertyOptional({
    description:
      'Inclusive first order day (processedAt) in `timezone`. Omit both bounds for all time.',
    example: '2026-12-01',
    pattern: DATE_PATTERN.source,
  })
  @IsOptional()
  @Matches(DATE_PATTERN)
  from?: string;

  @ApiPropertyOptional({
    description:
      'Inclusive last order day (processedAt) in `timezone`. Omit both bounds for all time.',
    example: '2026-12-31',
    pattern: DATE_PATTERN.source,
  })
  @IsOptional()
  @Matches(DATE_PATTERN)
  to?: string;

  @ApiPropertyOptional({
    description: 'IANA timezone for the from/to day boundaries.',
    default: 'UTC',
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @ApiPropertyOptional({ enum: EcommercePlatform })
  @IsOptional()
  @IsEnum(EcommercePlatform)
  platform?: EcommercePlatform;

  @ApiPropertyOptional({ description: 'Search by order ID or name' })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({ enum: EcommercePaymentStatus })
  @IsOptional()
  @IsEnum(EcommercePaymentStatus)
  financialStatus?: EcommercePaymentStatus;

  @ApiPropertyOptional({
    description: 'Fulfillment status (e.g., unfulfilled)',
  })
  @IsOptional()
  @IsString()
  fulfillmentStatus?: string;

  @ApiPropertyOptional({
    description: 'Include cancelled orders',
    default: false,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => queryBoolean(value))
  @IsBoolean()
  includeCancelled?: boolean = false;

  @ApiPropertyOptional({
    description: 'Include refunded orders',
    default: false,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => queryBoolean(value))
  @IsBoolean()
  includeRefunded?: boolean = false;

  @ApiPropertyOptional({
    description: 'Include orders already dispatched',
    default: false,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => queryBoolean(value))
  @IsBoolean()
  includeDispatched?: boolean = false;

  @ApiPropertyOptional({
    description: 'Filter by connection revenue inclusion',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => queryBoolean(value))
  @IsBoolean()
  includeInRevenue?: boolean;

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => queryInteger(value))
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => queryInteger(value))
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}
