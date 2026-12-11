import { Prisma } from '@prisma/client';

export type ComparisonInsightMetric =
  | 'deliveryRate'
  | 'returnRate'
  | 'cancellationRate'
  | 'revenue'
  | 'profit'
  | 'avgOrderValue'
  | 'cpo';

export interface ComparisonInsightMetrics {
  deliveryRate: number;
  returnRate: number;
  cancellationRate: number;
  revenue: number;
  /** Null when warehouse cost is unavailable for this side. */
  profit: number | null;
  avgOrderValue: number;
  /** Null when warehouse cost is unavailable for this side. */
  cpo: number | null;
}

export interface ComparisonInsight {
  metric: ComparisonInsightMetric;
  winner: 'A' | 'B';
  message: string;
}

// true = higher is better for this metric (revenue, profit, AOV, delivery
// rate); false = lower is better (return/cancellation rate, cost per order).
const HIGHER_IS_BETTER: Record<ComparisonInsightMetric, boolean> = {
  deliveryRate: true,
  returnRate: false,
  cancellationRate: false,
  revenue: true,
  profit: true,
  avgOrderValue: true,
  cpo: false,
};

const METRIC_LABEL: Record<ComparisonInsightMetric, string> = {
  deliveryRate: 'delivery rate',
  returnRate: 'return rate',
  cancellationRate: 'cancellation rate',
  revenue: 'revenue',
  profit: 'profit',
  avgOrderValue: 'average order value',
  cpo: 'cost per order',
};

const INSIGHT_METRICS = Object.keys(
  HIGHER_IS_BETTER,
) as ComparisonInsightMetric[];

/**
 * Picks the single metric with the largest relative gap between the two
 * products and phrases one sentence from it — the Compare Products screen's
 * blue "Insight" banner. Relative gap = (higher - lower) / lower, the same
 * "N% better" framing the mockup itself uses for a rate metric, applied
 * uniformly to every metric here rather than switching formulas per type.
 *
 * A metric is skipped (not just scored 0) when the two products tie on it,
 * or when the lower of the two values is <= 0 — dividing by zero, or by a
 * product with literally no orders in the period, can't produce a clean
 * percentage. Returns null when every metric was skipped (nothing
 * meaningful to call out, including both products having zero orders).
 */
export function computeComparisonInsight(
  a: ComparisonInsightMetrics,
  b: ComparisonInsightMetrics,
  nameA: string,
  nameB: string,
): ComparisonInsight | null {
  let best: {
    metric: ComparisonInsightMetric;
    winner: 'A' | 'B';
    relativeDiff: number;
  } | null = null;

  for (const metric of INSIGHT_METRICS) {
    const valueA = a[metric];
    const valueB = b[metric];
    // Skip when either side lacks a comparable numeric value (e.g. null
    // profit/cpo for a platform product with no warehouse cost).
    if (valueA == null || valueB == null) continue;
    if (valueA === valueB) continue;

    const aIsHigher = valueA > valueB;
    const lowerValue = aIsHigher ? valueB : valueA;
    if (lowerValue <= 0) continue;

    const higherValue = aIsHigher ? valueA : valueB;
    const relativeDiff = ((higherValue - lowerValue) / lowerValue) * 100;
    const winnerIsA = HIGHER_IS_BETTER[metric] ? aIsHigher : !aIsHigher;

    if (!best || relativeDiff > best.relativeDiff) {
      best = { metric, winner: winnerIsA ? 'A' : 'B', relativeDiff };
    }
  }

  if (!best) return null;

  const winnerName = best.winner === 'A' ? nameA : nameB;
  const loserName = best.winner === 'A' ? nameB : nameA;
  const roundedDiff = Math.round(best.relativeDiff);

  return {
    metric: best.metric,
    winner: best.winner,
    message: `${winnerName} has ${roundedDiff}% better ${METRIC_LABEL[best.metric]} than ${loserName}`,
  };
}

// ---------------------------------------------------------------------------
// Compare table (19 rows) and Head to Head card
// ---------------------------------------------------------------------------

export type ComparisonRowKey =
  | 'totalOrders'
  | 'deliveredOrders'
  | 'cancelledOrders'
  | 'refusedOrders'
  | 'deliveryRate'
  | 'refusalRate'
  | 'cancellationRate'
  | 'revenue'
  | 'shippingCost'
  | 'income'
  | 'netProfit'
  | 'profitMargin'
  | 'adSpend'
  | 'linkClicks'
  | 'results'
  | 'cpr'
  | 'cpm'
  | 'ctr'
  | 'conversionRate';

type RowFormat = 'count' | 'percent' | 'money';

interface RowDefinition {
  key: ComparisonRowKey;
  label: string;
  format: RowFormat;
  higherIsBetter: boolean;
}

/** Screen order of the Compare Products table (Figma "Compare Products"). */
export const COMPARISON_ROWS: readonly RowDefinition[] = [
  {
    key: 'totalOrders',
    label: 'Total Orders',
    format: 'count',
    higherIsBetter: true,
  },
  {
    key: 'deliveredOrders',
    label: 'Delivered Orders',
    format: 'count',
    higherIsBetter: true,
  },
  {
    key: 'cancelledOrders',
    label: 'Canceled Orders',
    format: 'count',
    higherIsBetter: false,
  },
  {
    key: 'refusedOrders',
    label: 'Refused Orders',
    format: 'count',
    higherIsBetter: false,
  },
  {
    key: 'deliveryRate',
    label: 'Delivery Rate',
    format: 'percent',
    higherIsBetter: true,
  },
  {
    key: 'refusalRate',
    label: 'Refusal Rate',
    format: 'percent',
    higherIsBetter: false,
  },
  {
    key: 'cancellationRate',
    label: 'Cancellation Rate',
    format: 'percent',
    higherIsBetter: false,
  },
  { key: 'revenue', label: 'Revenue', format: 'money', higherIsBetter: true },
  {
    key: 'shippingCost',
    label: 'Shipping Cost',
    format: 'money',
    higherIsBetter: false,
  },
  { key: 'income', label: 'Income', format: 'money', higherIsBetter: true },
  {
    key: 'netProfit',
    label: 'Net Profit',
    format: 'money',
    higherIsBetter: true,
  },
  {
    key: 'profitMargin',
    label: 'Profit Margin',
    format: 'percent',
    higherIsBetter: true,
  },
  { key: 'adSpend', label: 'Ad Spend', format: 'money', higherIsBetter: false },
  {
    key: 'linkClicks',
    label: 'Link Clicks',
    format: 'count',
    higherIsBetter: true,
  },
  { key: 'results', label: 'Result', format: 'count', higherIsBetter: true },
  { key: 'cpr', label: 'CPR', format: 'money', higherIsBetter: false },
  { key: 'cpm', label: 'CPM', format: 'money', higherIsBetter: false },
  { key: 'ctr', label: 'CTR', format: 'percent', higherIsBetter: true },
  {
    key: 'conversionRate',
    label: 'Conversion Rate',
    format: 'percent',
    higherIsBetter: true,
  },
];

/**
 * Raw figures for one side, before any ratio is derived. Money is Decimal in
 * store currency. `productCost` is null when no cost is known for the side
 * (platform product without a warehouse link or cost). Ad figures are null
 * while the product has no linked campaign.
 */
export interface ComparisonFigures {
  totalOrders: number;
  deliveredOrders: number;
  cancelledOrders: number;
  refusedOrders: number;
  revenue: Prisma.Decimal;
  shippingCost: Prisma.Decimal;
  productCost: Prisma.Decimal | null;
  ads: {
    spend: Prisma.Decimal;
    linkClicks: number;
    results: number;
    impressions: number;
  } | null;
}

export type ComparisonValues = Record<
  ComparisonRowKey,
  Prisma.Decimal | number | null
>;

/**
 * Derives the 19 row values for one side.
 * - Rates are % of totalOrders (2 decimals).
 * - income = revenue − shippingCost.
 * - netProfit = income − product/gift/packaging cost − ad spend (ad spend
 *   only once a campaign is linked). Null when the cost is unknown.
 * - profitMargin = netProfit ÷ revenue × 100; null with no revenue.
 * - CPR = spend ÷ results, CPM = spend ÷ impressions × 1000,
 *   CTR = link clicks ÷ impressions × 100,
 *   conversion rate = results ÷ link clicks × 100.
 */
export function comparisonValues(f: ComparisonFigures): ComparisonValues {
  const rate = (part: number) =>
    f.totalOrders === 0 ? 0 : round2((part / f.totalOrders) * 100);
  const income = f.revenue.minus(f.shippingCost);
  const netProfit =
    f.productCost === null
      ? null
      : income.minus(f.productCost).minus(f.ads?.spend ?? 0);
  const ratio = (num: number | Prisma.Decimal, den: number, times: number) =>
    den > 0 ? new Prisma.Decimal(num).div(den).times(times) : null;
  return {
    totalOrders: f.totalOrders,
    deliveredOrders: f.deliveredOrders,
    cancelledOrders: f.cancelledOrders,
    refusedOrders: f.refusedOrders,
    deliveryRate: rate(f.deliveredOrders),
    refusalRate: rate(f.refusedOrders),
    cancellationRate: rate(f.cancelledOrders),
    revenue: f.revenue,
    shippingCost: f.shippingCost,
    income,
    netProfit,
    profitMargin:
      netProfit !== null && f.revenue.gt(0)
        ? round2(netProfit.div(f.revenue).times(100).toNumber())
        : null,
    adSpend: f.ads?.spend ?? null,
    linkClicks: f.ads?.linkClicks ?? null,
    results: f.ads?.results ?? null,
    cpr: f.ads ? ratio(f.ads.spend, f.ads.results, 1) : null,
    cpm: f.ads ? ratio(f.ads.spend, f.ads.impressions, 1000) : null,
    ctr: f.ads
      ? toRounded(ratio(f.ads.linkClicks, f.ads.impressions, 100))
      : null,
    conversionRate: f.ads
      ? toRounded(ratio(f.ads.results, f.ads.linkClicks, 100))
      : null,
  };
}

/**
 * Bar scores for one row: each side's share of the bar, 0–100, adding up
 * to 100. Share = value ÷ (A + B). For lower-is-better rows the shares are
 * swapped, so the larger bar is always the better product. Negative values
 * (a loss) are shifted so the lowest value counts as 0. Both 0 → 50/50.
 * Null on both sides when either value is missing.
 */
export function scorePair(
  a: number | null,
  b: number | null,
  higherIsBetter: boolean,
): [number | null, number | null] {
  if (a === null || b === null) return [null, null];
  const shift = Math.min(0, a, b);
  const left = a - shift;
  const right = b - shift;
  if (left + right === 0) return [50, 50];
  const share = ((higherIsBetter ? left : right) / (left + right)) * 100;
  const scoreA = round2(share);
  return [scoreA, round2(100 - scoreA)];
}

export function buildComparisonTable(a: ComparisonValues, b: ComparisonValues) {
  const rows = COMPARISON_ROWS.map((row) => {
    const [scoreA, scoreB] = scorePair(
      toNumber(a[row.key]),
      toNumber(b[row.key]),
      row.higherIsBetter,
    );
    return {
      key: row.key,
      label: row.label,
      format: row.format,
      higherIsBetter: row.higherIsBetter,
      productA: { value: formatValue(a[row.key], row.format), score: scoreA },
      productB: { value: formatValue(b[row.key], row.format), score: scoreB },
    };
  });
  const scored = rows.filter((row) => row.productA.score !== null);
  const headToHead = scored.length
    ? (() => {
        const productA = round2(
          scored.reduce((sum, row) => sum + row.productA.score!, 0) /
            scored.length,
        );
        return {
          productA,
          productB: round2(100 - productA),
          scoredRows: scored.length,
        };
      })()
    : null;
  return { rows, headToHead };
}

/**
 * Courier cost of one order from its financial ledger, following the same
 * rules as the order financial summary: recognized/reinstated revenue adds
 * its shipping cost, a reversal removes it, a shipping loss adds it.
 */
export function orderShippingCost(
  events: { type: string; shippingCost: Prisma.Decimal }[],
): Prisma.Decimal {
  return events.reduce((total, event) => {
    switch (event.type) {
      case 'REVENUE_RECOGNIZED':
      case 'REVENUE_REINSTATED':
      case 'SHIPPING_LOSS':
        return total.plus(event.shippingCost);
      case 'REVENUE_REVERSED':
        return total.minus(event.shippingCost);
      default:
        return total;
    }
  }, new Prisma.Decimal(0));
}

/**
 * The product's part of an order-level cost, split by line value (or by
 * quantity when the order has no value), as is usual for allocating
 * shipping across order lines.
 */
export function allocateToProduct(
  orderCost: Prisma.Decimal,
  orderLines: { totalPrice: Prisma.Decimal; quantity: number }[],
  productLines: { totalPrice: Prisma.Decimal; quantity: number }[],
): Prisma.Decimal {
  if (orderCost.isZero()) return orderCost;
  const orderValue = sumDecimal(orderLines.map((line) => line.totalPrice));
  if (orderValue.gt(0)) {
    return orderCost
      .times(sumDecimal(productLines.map((line) => line.totalPrice)))
      .div(orderValue);
  }
  const orderUnits = orderLines.reduce((sum, line) => sum + line.quantity, 0);
  if (orderUnits <= 0) return new Prisma.Decimal(0);
  const productUnits = productLines.reduce(
    (sum, line) => sum + line.quantity,
    0,
  );
  return orderCost.times(productUnits).div(orderUnits);
}

function sumDecimal(values: Prisma.Decimal[]) {
  return values.reduce((sum, value) => sum.plus(value), new Prisma.Decimal(0));
}

function toNumber(value: Prisma.Decimal | number | null): number | null {
  if (value === null) return null;
  return typeof value === 'number' ? value : value.toNumber();
}

function toRounded(value: Prisma.Decimal | null): number | null {
  return value === null ? null : round2(value.toNumber());
}

function formatValue(
  value: Prisma.Decimal | number | null,
  format: RowFormat,
): number | string | null {
  if (value === null) return null;
  if (format === 'money') return new Prisma.Decimal(value).toFixed(2);
  return typeof value === 'number' ? value : round2(value.toNumber());
}

function round2(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
