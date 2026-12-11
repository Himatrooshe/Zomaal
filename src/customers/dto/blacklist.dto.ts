import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BlacklistProtectionMode } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  ValidateIf,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { trimText } from '../../common/calendar-date.util';

export class AddToBlacklistDto {
  @ApiPropertyOptional({
    description:
      'Reason shown on the Add to Blacklist confirmation. Auto-filled from the risk score breakdown when omitted.',
    example: '3 returns, 1 cancellation',
  })
  @IsOptional()
  @IsString()
  reason?: string;
}

export class AddPhoneToBlacklistDto {
  @ApiProperty({
    description:
      'Customer phone. Local Moroccan numbers (06…, 07…, 05…) and international formats are accepted and normalized to E.164. An existing customer with the same number is reused; otherwise a new customer is created.',
    example: '+212600000000',
    maxLength: 32,
  })
  @Transform(trimText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  phone!: string;

  @ApiPropertyOptional({
    description: 'Only used when the customer does not exist yet.',
    maxLength: 120,
  })
  @IsOptional()
  @Transform(trimText)
  @IsString()
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({
    description:
      'Shown on the customer. Auto-filled from the risk score breakdown when omitted.',
    maxLength: 500,
  })
  @IsOptional()
  @Transform(trimText)
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class RiskProximityDto {
  @ApiProperty({
    enum: ['returns', 'cancellations', 'refusals', 'noAnswer', 'combined'],
    example: 'returns',
  })
  category!: 'returns' | 'cancellations' | 'refusals' | 'noAnswer' | 'combined';

  @ApiProperty({ example: 2 }) current!: number;
  @ApiProperty({ example: 3 }) limit!: number;
  @ApiProperty({
    example: 1,
    description: 'Actions remaining until auto-blacklist.',
  })
  remaining!: number;
}

export class AtRiskCustomerDto {
  @ApiProperty({ example: '550e8400-e29b-41d4-a716-446655440001' })
  id!: string;

  @ApiProperty({ example: '+212600000000' })
  phone!: string;

  @ApiProperty({ example: 'Customer name', nullable: true, type: String })
  name!: string | null;

  @ApiProperty() riskProximity!: RiskProximityDto;
}

export class BlacklistedCustomerDto {
  @ApiProperty({ example: '550e8400-e29b-41d4-a716-446655440001' })
  id!: string;

  @ApiProperty({ example: '+212600000000' })
  phone!: string;

  @ApiProperty({ example: 'Customer name', nullable: true, type: String })
  name!: string | null;

  @ApiProperty({ example: 3 }) returnsCount!: number;
  @ApiProperty({ example: 1 }) cancellationsCount!: number;
  @ApiProperty({ example: 0 }) refusalsCount!: number;
  @ApiProperty({ example: 0 }) noAnswerCount!: number;

  @ApiProperty({ example: '2026-04-20T00:00:00.000Z', format: 'date-time' })
  blacklistedAt!: string;
}

export class BlacklistScreenResponseDto {
  @ApiProperty({ example: 24 }) totalBlacklisted!: number;
  @ApiProperty({
    description:
      'Blacklisted Orders card: every order flagged as placed by a blacklisted customer (all time, ignores search).',
  })
  blacklistedOrdersCount!: number;
  @ApiProperty({
    description:
      'Flagged orders waiting for Send anyway / Cancel shipment (all time, ignores search).',
  })
  pendingOrdersCount!: number;
  @ApiProperty({
    description: 'Blacklist Protection toggle, for the first-screen card.',
  })
  protectionEnabled!: boolean;
  @ApiProperty({
    type: [AtRiskCustomerDto],
    description:
      'A bounded watchlist, not an offset-paginated list — see the endpoint description.',
  })
  atRiskCustomers!: AtRiskCustomerDto[];
  @ApiProperty({ type: [BlacklistedCustomerDto] })
  blacklistedCustomers!: BlacklistedCustomerDto[];
  @ApiProperty({
    example: 1,
    description: 'Applies to blacklistedCustomers only.',
  })
  page!: number;
  @ApiProperty({ example: 20 }) limit!: number;
}

export class BlacklistSettingsDto {
  @ApiProperty({
    example: 3,
    description: '0 = this category never triggers auto-blacklist on its own.',
  })
  returnsLimit!: number;

  @ApiProperty({ example: 0 }) cancellationsLimit!: number;
  @ApiProperty({ example: 0 }) refusalsLimit!: number;
  @ApiProperty({ example: 0 }) noAnswerLimit!: number;

  @ApiProperty({
    example: true,
    description:
      'When true, auto-blacklist triggers off combinedLimit (sum of all four counters) instead of each category’s own limit.',
  })
  useCombinedLimit!: boolean;

  @ApiProperty({ example: 4 }) combinedLimit!: number;

  @ApiProperty({
    example: true,
    description:
      'Show a warning when a blacklisted customer places a new order.',
  })
  warnOnNewOrder!: boolean;

  @ApiProperty({
    example: false,
    description:
      'Blacklist Protection ("Auto-cancel blacklisted orders"). Off: new orders from blacklisted customers are only flagged (WARNED).',
  })
  protectionEnabled!: boolean;

  @ApiProperty({
    enum: BlacklistProtectionMode,
    example: BlacklistProtectionMode.ASK_FIRST,
    description:
      'Used when protectionEnabled is true. AUTO_CANCEL = "Cancel automatically", ASK_FIRST = "Ask me first" (held until Send anyway / Cancel shipment), WARN_ONLY = "Manual cancellation" (flagged only). Cancelling is Zomaal-side: platform orders must also be cancelled on the platform.',
  })
  protectionMode!: BlacklistProtectionMode;
}

export class UpdateBlacklistSettingsDto {
  @ApiPropertyOptional({ minimum: 0, maximum: 100000 })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(100000)
  returnsLimit?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 100000 })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(100000)
  cancellationsLimit?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 100000 })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(100000)
  refusalsLimit?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 100000 })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(100000)
  noAnswerLimit?: number;

  @ApiPropertyOptional()
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsBoolean()
  useCombinedLimit?: boolean;

  @ApiPropertyOptional({ minimum: 0, maximum: 100000 })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(100000)
  combinedLimit?: number;

  @ApiPropertyOptional()
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsBoolean()
  warnOnNewOrder?: boolean;

  @ApiPropertyOptional()
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsBoolean()
  protectionEnabled?: boolean;

  @ApiPropertyOptional({ enum: BlacklistProtectionMode })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsEnum(BlacklistProtectionMode)
  protectionMode?: BlacklistProtectionMode;
}
