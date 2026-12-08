import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import {
  CONFIRMATION_REASONS,
  type ConfirmationReason,
} from '../order-confirmation.util';

const MANUAL_STATUSES = [
  'CONFIRMED',
  'CANCELLED',
  'FAILED',
  'PENDING',
] as const;
export type ManualConfirmationStatus = (typeof MANUAL_STATUSES)[number];

export class UpdateOrderConfirmationDto {
  @ApiProperty({
    enum: MANUAL_STATUSES,
    description:
      'Outcome of the confirmation call. CANCELLED records that the customer cancelled; it does not cancel the order on the store platform. PENDING clears an earlier outcome.',
  })
  @IsIn(MANUAL_STATUSES)
  status!: ManualConfirmationStatus;

  @ApiPropertyOptional({
    enum: CONFIRMATION_REASONS,
    description:
      'Why the call failed or the customer cancelled. Only kept for FAILED and CANCELLED.',
  })
  @IsOptional()
  @IsIn(CONFIRMATION_REASONS)
  reason?: ConfirmationReason;

  @ApiPropertyOptional({
    maxLength: 500,
    description: 'Optional note shown on the order timeline.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  note?: string;
}

export class OrderConfirmationDto {
  @ApiProperty({ enum: ['PENDING', 'CONFIRMED', 'CANCELLED', 'FAILED'] })
  status!: 'PENDING' | 'CONFIRMED' | 'CANCELLED' | 'FAILED';

  @ApiPropertyOptional({
    enum: ['AI', 'MANUAL'],
    nullable: true,
    description: 'Who confirmed the order. Null unless CONFIRMED.',
  })
  method!: 'AI' | 'MANUAL' | null;

  @ApiPropertyOptional({ enum: CONFIRMATION_REASONS, nullable: true })
  reason!: ConfirmationReason | null;

  @ApiProperty({
    description:
      'true when nothing was recorded and the status comes from the order itself: cancelled orders count as CANCELLED, and orders already sent to a courier or fulfilled count as manually CONFIRMED.',
  })
  inferred!: boolean;

  @ApiPropertyOptional({ nullable: true, format: 'date-time' })
  updatedAt!: string | null;
}

export class OrderConfirmationResponseDto extends OrderConfirmationDto {
  @ApiProperty({ format: 'uuid' })
  orderId!: string;
}
