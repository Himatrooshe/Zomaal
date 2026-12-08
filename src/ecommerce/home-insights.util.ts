import { Prisma } from '@prisma/client';
import { addUtcDays, dateInTimezone } from './ecommerce.service';

export interface InsightRange {
  from: string | null;
  to: string | null;
  timezone: string;
}

export interface InsightChange {
  /** Rounded to 2 decimals; null when the previous value was 0. */
  percent: number | null;
  trend: 'UP' | 'DOWN' | 'FLAT';
  /** true = good for the business (green), false = bad (red), null = flat. */
  positive: boolean | null;
}

/**
 * The period of the same length that ends the day before `from`. Null for
 * all time (MAX), which has nothing before it to compare with. An open `to`
 * means "up to today" in the request timezone.
 */
export function previousPeriod(
  range: InsightRange,
  now = new Date(),
): { from: string; to: string } | null {
  if (!range.from) return null;
  const to = range.to ?? dateInTimezone(now, range.timezone);
  const days =
    Math.round(
      (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${range.from}T00:00:00Z`)) /
        86_400_000,
    ) + 1;
  if (days < 1) return null;
  return {
    from: addUtcDays(range.from, -days),
    to: addUtcDays(range.from, -1),
  };
}

type Amount = Prisma.Decimal | number | null | undefined;

/**
 * Change from the previous period. `goodWhenUp` says which direction is good:
 * revenue going up is good, a cost going up is bad.
 */
export function compare(
  current: Amount,
  previous: Amount,
  goodWhenUp: boolean,
): InsightChange | null {
  if (current === null || current === undefined) return null;
  if (previous === null || previous === undefined) return null;
  const cur = new Prisma.Decimal(current);
  const prev = new Prisma.Decimal(previous);
  const diff = cur.minus(prev);
  const trend = diff.isZero() ? 'FLAT' : diff.isPositive() ? 'UP' : 'DOWN';
  return {
    percent: prev.isZero()
      ? null
      : diff.dividedBy(prev.abs()).times(100).toDecimalPlaces(2).toNumber(),
    trend,
    positive: trend === 'FLAT' ? null : (trend === 'UP') === goodWhenUp,
  };
}

/** Ledger events that carry a courier fee; reversals subtract it. */
export const SIGNED_SHIPPING_COST = Prisma.sql`
  CASE WHEN e.type = 'REVENUE_REVERSED' THEN -e."shippingCost" ELSE e."shippingCost" END
`;
/** Packaging used once delivered; a later reversal does not give it back. */
export const PACKAGING_COST = Prisma.sql`
  CASE WHEN e.type IN ('REVENUE_RECOGNIZED', 'REVENUE_REINSTATED') THEN e."packagingCost" ELSE 0 END
`;
