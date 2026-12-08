import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CourierBillingDto } from './ecommerce-home-response.dto';

export class InsightChangeDto {
  @ApiPropertyOptional({
    nullable: true,
    example: 1.76,
    description:
      'Percent change from the previous period, 2 decimals. Null when the previous value was 0.',
  })
  percent!: number | null;

  @ApiProperty({ enum: ['UP', 'DOWN', 'FLAT'] })
  trend!: 'UP' | 'DOWN' | 'FLAT';

  @ApiPropertyOptional({
    nullable: true,
    description:
      'true when the change is good for the business (show green), false when bad (red), null when flat. Revenue going up is good; a cost going up is bad.',
  })
  positive!: boolean | null;
}

export class InsightMetricDto {
  @ApiPropertyOptional({
    nullable: true,
    example: '0.00',
    description: 'Amount in the store currency. Null when not available.',
  })
  amount!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    example: 0,
    description:
      'Orders, items, results or pieces behind the amount (see each field). Null when not available.',
  })
  count!: number | null;

  @ApiProperty({
    description:
      'false when Zomaal has no data source for this card yet; amount and count are then null.',
  })
  available!: boolean;

  @ApiPropertyOptional({
    type: InsightChangeDto,
    nullable: true,
    description:
      'Change from the previous period. Null for all time (MAX) or when not available.',
  })
  change!: InsightChangeDto | null;
}

export class InsightPeriodDto {
  @ApiPropertyOptional({ nullable: true, example: '2026-12-01' })
  from!: string | null;

  @ApiPropertyOptional({ nullable: true, example: '2026-12-09' })
  to!: string | null;

  @ApiProperty({ example: 'Africa/Casablanca' })
  timezone!: string;
}

export class InsightComparisonPeriodDto {
  @ApiProperty({ example: '2026-11-22' })
  from!: string;

  @ApiProperty({ example: '2026-11-30' })
  to!: string;
}

export class InsightUnconvertedDto {
  @ApiProperty({ example: 'EUR' })
  currency!: string;

  @ApiProperty({ example: '0.00' })
  amount!: string;
}

export class OverviewInsightsDto {
  @ApiProperty({
    type: InsightMetricDto,
    description:
      'Cash collected on delivered orders (total collected incl. shipping charged). count = delivered orders.',
  })
  totalIncome!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description: 'Net sales of delivered orders. count = delivered orders.',
  })
  revenue!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description:
      'Net profit, same formula as GET /ecommerce/home profit.value. count is null.',
  })
  profit!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description:
      'Courier billing (net payable): cash on delivery collected on delivered parcels, minus delivery fees, minus return fees on refused/returned parcels, i.e. what the couriers owe the store. Same as billingStatement.netPayable. count = delivered parcels. Replaces "lost orders" on the Overview tab.',
  })
  billing!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description: 'COD collected on delivered parcels before courier fees.',
  })
  billingCollected!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description:
      'Courier fees: delivery fees plus return fees. count = delivered + returned parcels.',
  })
  billingFees!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description:
      'Net the couriers have already paid out. count = paid-out parcels.',
  })
  billingPaidOut!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description:
      'billing − billingPaidOut: still to be paid by the couriers. Going up is shown as bad. count is null.',
  })
  billingOutstanding!: InsightMetricDto;

  @ApiProperty({
    type: CourierBillingDto,
    description:
      'Full courier COD statement for the current period, with a per-courier breakdown (same object as GET /ecommerce/home billing).',
  })
  billingStatement!: CourierBillingDto;
}

export class ConfirmationInsightsDto {
  @ApiProperty({
    type: InsightMetricDto,
    description:
      'Orders placed in the period. amount = their net sales. Headline of the Confirmation tab.',
  })
  total!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description: 'Confirmed by the AI agent. count = orders.',
  })
  aiConfirmed!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description:
      'Confirmed by the team, including orders already sent to a courier or fulfilled without a recorded call.',
  })
  manualConfirmed!: InsightMetricDto;

  @ApiProperty({ type: InsightMetricDto, description: 'Not confirmed yet.' })
  pending!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description:
      'Customer cancelled at confirmation, or the order is cancelled on the store.',
  })
  cancelled!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description:
      'Confirmation failed (no answer, wrong number, fake order, …).',
  })
  failed!: InsightMetricDto;
}

export class ShippingInsightsDto {
  @ApiProperty({
    type: InsightMetricDto,
    description:
      'Delivery + refused + cancelled courier costs recorded in the period. count = parcels with a cost.',
  })
  totalCost!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description: 'totalCost ÷ parcels with a cost. count is null.',
  })
  avgCostPerOrder!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description:
      'Orders whose courier status is delivered. amount = net sales.',
  })
  delivered!: InsightMetricDto;

  @ApiProperty({ type: InsightMetricDto })
  inDelivery!: InsightMetricDto;

  @ApiProperty({ type: InsightMetricDto })
  refused!: InsightMetricDto;

  @ApiProperty({ type: InsightMetricDto })
  cancelled!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description: 'Courier fees on delivered parcels. count = parcels.',
  })
  deliveryCost!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description:
      'Courier fees still paid on parcels the customer refused. count = parcels.',
  })
  refusedCost!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description:
      'Courier fees still paid on parcels cancelled or returned after pickup. count = parcels.',
  })
  cancelledCost!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description:
      'Packaging used by delivered orders. count = pieces of packaging used.',
  })
  packagingCost!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description:
      'Not available yet: couriers do not report pickup fees to Zomaal. Filled once courier billing is connected.',
  })
  pickupCost!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description:
      'Not available yet: couriers do not report other fees to Zomaal. Filled once courier billing is connected.',
  })
  otherFees!: InsightMetricDto;

  @ApiProperty({
    type: [InsightUnconvertedDto],
    description:
      'Courier costs left out of the totals because no exchange rate was available.',
  })
  unconverted!: InsightUnconvertedDto[];
}

export class AdPlatformInsightDto extends InsightMetricDto {
  @ApiProperty({ enum: ['META', 'TIKTOK', 'GOOGLE', 'SNAPCHAT'] })
  platform!: string;

  @ApiPropertyOptional({
    nullable: true,
    example: '0.00',
    description: 'Spend ÷ results; null with no results.',
  })
  costPerResult!: string | null;
}

export class AdvertisingInsightsDto {
  @ApiProperty({
    type: InsightMetricDto,
    description:
      'Spend on tracked campaigns in the store currency, each day converted at that day’s exchange rate. count = results.',
  })
  spend!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description: 'Spend ÷ results. count is null.',
  })
  costPerResult!: InsightMetricDto;

  @ApiProperty({
    type: [AdPlatformInsightDto],
    description:
      'Always the four platforms in this order: Meta, TikTok, Google, Snapchat. count = results.',
  })
  platforms!: AdPlatformInsightDto[];

  @ApiProperty({ type: [InsightUnconvertedDto] })
  unconverted!: InsightUnconvertedDto[];

  @ApiPropertyOptional({ nullable: true, format: 'date-time' })
  dataUpdatedAt!: string | null;
}

export class ExpensesInsightsDto {
  @ApiProperty({
    type: InsightMetricDto,
    description:
      'Recorded expenses + tracked ad spend + courier costs, same as GET /ecommerce/home expenses.total.',
  })
  total!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description: 'total ÷ orders placed in the period. count is null.',
  })
  avgCostPerOrder!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description: 'Recorded salary and other operating expenses.',
  })
  operational!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description: 'Recorded purchase expenses.',
  })
  purchases!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description: 'Tracked ad spend plus recorded advertising expenses.',
  })
  advertising!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description: 'Courier costs plus recorded shipping expenses.',
  })
  shipping!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description:
      'Packaging used by delivered orders. Shown for information: it is already inside order profit and not added to total.',
  })
  packaging!: InsightMetricDto;

  @ApiProperty({
    type: InsightMetricDto,
    description:
      'Refunds given to customers on orders placed in the period (from the store platforms). Shown for information; not added to total. count = refunded orders.',
  })
  refunds!: InsightMetricDto;
}

export class ReturnsInsightsDto {
  @ApiProperty({
    type: InsightMetricDto,
    description: 'Returned items received in good condition. count = items.',
  })
  received!: InsightMetricDto;

  @ApiProperty({ type: InsightMetricDto, description: 'count = items.' })
  pending!: InsightMetricDto;

  @ApiProperty({ type: InsightMetricDto, description: 'count = items.' })
  damaged!: InsightMetricDto;

  @ApiProperty({ type: InsightMetricDto, description: 'count = items.' })
  missing!: InsightMetricDto;
}

export class HomeInsightsResponseDto {
  @ApiProperty({ example: 'MAD' })
  currency!: string;

  @ApiProperty({ type: InsightPeriodDto })
  period!: InsightPeriodDto;

  @ApiPropertyOptional({
    type: InsightComparisonPeriodDto,
    nullable: true,
    description:
      'The period every change is measured against: the same number of days right before `from`. Null for all time (MAX).',
  })
  comparisonPeriod!: InsightComparisonPeriodDto | null;

  @ApiProperty({ type: OverviewInsightsDto })
  overview!: OverviewInsightsDto;

  @ApiProperty({ type: ConfirmationInsightsDto })
  confirmation!: ConfirmationInsightsDto;

  @ApiProperty({ type: ShippingInsightsDto })
  shipping!: ShippingInsightsDto;

  @ApiProperty({ type: AdvertisingInsightsDto })
  advertising!: AdvertisingInsightsDto;

  @ApiProperty({ type: ExpensesInsightsDto })
  expenses!: ExpensesInsightsDto;

  @ApiProperty({ type: ReturnsInsightsDto })
  returns!: ReturnsInsightsDto;
}
