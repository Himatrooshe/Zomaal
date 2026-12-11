import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ShippingShipmentStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Calendar-day filter shared by the courier details screens. A shipment
 * belongs to the day the courier created it (falling back to when Zomaal first
 * stored it). Omitting both bounds means all time.
 */
export class CourierDateRangeQueryDto {
  @ApiPropertyOptional({
    description:
      'Inclusive first calendar day in `timezone`. Omit both bounds for all time.',
    example: '2026-12-01',
    pattern: DATE_PATTERN.source,
  })
  @IsOptional()
  @Matches(DATE_PATTERN)
  from?: string;

  @ApiPropertyOptional({
    description:
      'Inclusive last calendar day in `timezone`. Omit both bounds for all time.',
    example: '2026-12-31',
    pattern: DATE_PATTERN.source,
  })
  @IsOptional()
  @Matches(DATE_PATTERN)
  to?: string;

  @ApiPropertyOptional({
    description: 'IANA timezone used for the day boundaries.',
    default: 'UTC',
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;
}

export class CourierOverviewQueryDto extends CourierDateRangeQueryDto {
  @ApiPropertyOptional({
    enum: [7, 30, 90],
    deprecated: true,
    description:
      'Deprecated shortcut for the last N days. Ignored when `from` or `to` is sent.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsIn([7, 30, 90])
  days?: 7 | 30 | 90;
}

export class CourierOverviewPeriodDto {
  @ApiPropertyOptional({ nullable: true, example: '2026-12-01' })
  from: string | null;
  @ApiPropertyOptional({ nullable: true, example: '2026-12-31' })
  to: string | null;
  @ApiProperty({ example: 'UTC' }) timezone: string;
}

export class CourierOverviewMetricsDto {
  @ApiProperty({ description: 'Shipments created in the period.' })
  totalShipments: number;
  @ApiProperty({ description: 'Shipments not yet finished.' })
  activeShipments: number;
  @ApiProperty() deliveredShipments: number;
  @ApiProperty({ description: 'Refused or returned shipments.' })
  returnedShipments: number;
  @ApiProperty({
    description:
      'Finished shipments: delivered, cancelled, refused or returned.',
  })
  resolvedShipments: number;
  @ApiProperty({
    description:
      'Delivery Rate card: delivered ÷ finished shipments, as a percentage with 2 decimals. 0 when nothing has finished.',
  })
  deliveredRate: number;
  @ApiProperty({
    description:
      'Return Rate card: refused or returned ÷ finished shipments, as a percentage with 2 decimals. 0 when nothing has finished.',
  })
  returnRate: number;
}

export class CourierStatusCountDto {
  @ApiProperty({ enum: ShippingShipmentStatus }) status: ShippingShipmentStatus;
  @ApiProperty() count: number;
}

export class CourierCityDto {
  @ApiProperty() city: string;
  @ApiProperty() shipments: number;
  @ApiProperty() delivered: number;
  @ApiProperty() deliveryRate: number;
}

export class CourierOverviewResponseDto {
  @ApiProperty({ type: CourierOverviewPeriodDto })
  period: CourierOverviewPeriodDto;
  @ApiProperty({ type: CourierOverviewMetricsDto })
  metrics: CourierOverviewMetricsDto;
  @ApiProperty({ type: [CourierStatusCountDto] })
  statusBreakdown: CourierStatusCountDto[];
  @ApiProperty({ type: [CourierCityDto] })
  topCities: CourierCityDto[];
  @ApiPropertyOptional({ nullable: true })
  dataUpdatedAt: string | null;
}
