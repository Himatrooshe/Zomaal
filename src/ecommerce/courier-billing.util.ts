import { Prisma } from '@prisma/client';

/**
 * Courier parcel per order with what the courier collected and charged.
 * `statusAt` is when the courier last changed the parcel status.
 * `trackingNumber` is the courier's own parcel code (also its return reference).
 * Mirrors the order-status CTE: dispatch shipments (Sendit, QuickLivraison,
 * ForceLog, OzoneExpress, Olivraison, Cathedis, Digylog), plus Ameex parcels linked through timeline events
 * for orders with no dispatch. The store filter is inside on purpose: without
 * it every request read the parcels of all stores.
 */
export function courierParcelCte(
  scope: { storeId: string } | { orderIds: string[] },
): Prisma.Sql {
  const only = (order: Prisma.Sql, shop: Prisma.Sql) =>
    'storeId' in scope
      ? Prisma.sql`${shop}."storeId" = ${scope.storeId}`
      : Prisma.sql`${order}."id" IN (${Prisma.join(scope.orderIds)})`;
  return Prisma.sql`
  WITH ameex_parcel AS (
    SELECT DISTINCT ON (events."orderId")
      events."orderId", am."normalizedStatus", am."codAmount", am."fee", am."currency",
      COALESCE(am."lastActionAt", am."providerUpdatedAt", am."updatedAt") AS "statusAt",
      am."providerCode" AS "trackingNumber"
    FROM "EcommerceOrderEvent" events
    INNER JOIN "AmeexShipment" am ON am."id"=events."metadata"->>'shipmentId'
    INNER JOIN "EcommerceOrder" o ON o."id"=events."orderId"
    INNER JOIN "EcommerceConnection" c ON c."id"=o."connectionId" AND c."storeId"=am."storeId"
    WHERE ${only(Prisma.sql`o`, Prisma.sql`c`)} AND events."metadata"->>'carrier'='AMEEX'
      AND NOT EXISTS (SELECT 1 FROM "EcommerceOrderDispatch" d WHERE d."orderId"=o."id")
    ORDER BY events."orderId",am."providerUpdatedAt" DESC NULLS LAST,am."updatedAt" DESC
  ), courier_parcel AS (
    SELECT
      dispatch."orderId" AS "orderId",
      UPPER(dispatch."provider") AS "courier",
      COALESCE(sendit."normalizedStatus", quick."normalizedStatus", forcelog."normalizedStatus", ozone."normalizedStatus", olivraison."normalizedStatus", cathedis."normalizedStatus", digylog."normalizedStatus") AS "normalizedStatus",
      COALESCE(sendit."codAmount", quick."codAmount", forcelog."codAmount", ozone."codAmount", olivraison."codAmount", cathedis."codAmount", digylog."codAmount") AS "codAmount",
      COALESCE(sendit."fee", quick."fee", forcelog."fee", ozone."fee", olivraison."fee", cathedis."fee", digylog."fee") AS "fee",
      COALESCE(sendit."currency", quick."currency", forcelog."currency", ozone."currency", olivraison."currency", cathedis."currency", digylog."currency") AS "currency",
      COALESCE(
        sendit."lastActionAt", sendit."providerUpdatedAt", sendit."updatedAt",
        quick."lastActionAt", quick."providerUpdatedAt", quick."updatedAt",
        forcelog."lastActionAt", forcelog."providerUpdatedAt", forcelog."updatedAt",
        ozone."lastActionAt", ozone."providerUpdatedAt", ozone."updatedAt",
        olivraison."lastActionAt", olivraison."providerUpdatedAt", olivraison."updatedAt",
        cathedis."lastActionAt", cathedis."providerUpdatedAt", cathedis."updatedAt",
        digylog."lastActionAt", digylog."providerUpdatedAt", digylog."updatedAt"
      ) AS "statusAt",
      COALESCE(
        sendit."providerCode", quick."providerCode", forcelog."providerCode", ozone."providerCode",
        olivraison."providerCode", cathedis."providerCode", digylog."providerCode",
        dispatch."providerTracking", dispatch."merchantTracking"
      ) AS "trackingNumber"
    FROM "EcommerceOrderDispatch" dispatch
    INNER JOIN "EcommerceOrder" dispatched ON dispatched."id" = dispatch."orderId"
    INNER JOIN "EcommerceConnection" shop
      ON shop."id" = dispatched."connectionId" AND ${only(Prisma.sql`dispatched`, Prisma.sql`shop`)}
    LEFT JOIN "SenditShipment" sendit ON sendit."dispatchId" = dispatch."id"
    LEFT JOIN "QuickLivraisonShipment" quick ON quick."dispatchId" = dispatch."id"
    LEFT JOIN "ForceLogShipment" forcelog ON forcelog."dispatchId" = dispatch."id"
    LEFT JOIN "OzoneExpressShipment" ozone ON ozone."dispatchId" = dispatch."id"
    LEFT JOIN "OlivraisonShipment" olivraison ON olivraison."dispatchId" = dispatch."id"
    LEFT JOIN "CathedisShipment" cathedis ON cathedis."dispatchId" = dispatch."id"
    LEFT JOIN "DigylogShipment" digylog ON digylog."dispatchId" = dispatch."id"
    UNION ALL
    SELECT "orderId",'AMEEX',"normalizedStatus","codAmount","fee","currency","statusAt","trackingNumber" FROM ameex_parcel
  )
`;
}

/**
 * Parcels the courier sent back: it charges its fee (return / refusal fee)
 * and deducts it from the COD it pays out. Same set the COD status treats as
 * failed.
 */
export const RETURNED_PARCEL_STATUSES = [
  'CANCELLED',
  'REFUSED',
  'RETURNED_TO_SELLER',
  'RETURNED_TO_WAREHOUSE',
  'RETURN_INSPECTION',
  'RETURNED_TO_STOCK',
] as const;

/**
 * One row per courier, currency, outcome (delivered / returned) and whether
 * the courier has paid the cash out (order COD status COLLECTED, set from the
 * courier's PAID / Payé situation or the platform marking it paid).
 */
export function courierBillingSql(
  storeId: string,
  dateFilter: Prisma.Sql,
): Prisma.Sql {
  return Prisma.sql`
    ${courierParcelCte({ storeId })}
    SELECT
      cp."courier" AS "courier",
      COALESCE(cp."currency", orders."currency") AS "currency",
      CASE WHEN cp."normalizedStatus" = 'DELIVERED' THEN 'delivered' ELSE 'returned' END AS "outcome",
      (orders."codStatus" = 'COLLECTED') AS "paidOut",
      COALESCE(SUM(
        CASE WHEN cp."normalizedStatus" = 'DELIVERED'
          THEN COALESCE(cp."codAmount", orders."codAmount", 0)
          -- Partial delivery: the courier collected cash for what the
          -- customer kept (Returns "Mark as Sold") on a returned parcel.
          ELSE COALESCE((
            SELECT SUM(kept."revenue") FROM "EcommerceOrderFinancialEvent" kept
            WHERE kept."orderId" = orders."id" AND kept."type" = 'PARTIAL_SALE'
          ), 0) END
      ), 0) AS "collected",
      COALESCE(SUM(COALESCE(cp."fee", 0)), 0) AS "fees",
      COUNT(*)::int AS "parcels"
    FROM "EcommerceOrder" orders
    INNER JOIN "EcommerceConnection" connection
      ON connection."id" = orders."connectionId"
    INNER JOIN courier_parcel cp ON cp."orderId" = orders."id"
    WHERE connection."storeId" = ${storeId}
      AND (
        cp."normalizedStatus" = 'DELIVERED'::"ShippingShipmentStatus"
        OR cp."normalizedStatus"::text IN (${Prisma.join([...RETURNED_PARCEL_STATUSES])})
      )
      ${dateFilter}
    GROUP BY 1, 2, 3, 4
  `;
}

export interface CourierBillingRow {
  courier: string;
  currency: string;
  outcome: 'delivered' | 'returned';
  paidOut: boolean | null;
  collected: Prisma.Decimal | string | number;
  fees: Prisma.Decimal | string | number;
  parcels: number;
}

export interface CourierBillingTotals {
  /** COD cash the courier collected: delivered parcels, plus the kept part of partially delivered ones. */
  collected: Prisma.Decimal;
  /** Courier fees on delivered parcels. */
  deliveryFees: Prisma.Decimal;
  /** Courier fees on refused / returned / cancelled-after-pickup parcels. */
  returnFees: Prisma.Decimal;
  /** collected − deliveryFees − returnFees: what the courier owes the store. */
  netPayable: Prisma.Decimal;
  /** Net of delivered parcels the courier has already paid out. */
  paidOut: Prisma.Decimal;
  /** netPayable − paidOut: still to be paid by the courier. */
  outstanding: Prisma.Decimal;
  deliveredParcels: number;
  returnedParcels: number;
  paidOutParcels: number;
}

export interface CourierBillingSummary extends CourierBillingTotals {
  byCourier: (CourierBillingTotals & { courier: string })[];
  unconverted: { currency: string; amount: Prisma.Decimal }[];
}

function emptyTotals(): CourierBillingTotals {
  const zero = new Prisma.Decimal(0);
  return {
    collected: zero,
    deliveryFees: zero,
    returnFees: zero,
    netPayable: zero,
    paidOut: zero,
    outstanding: zero,
    deliveredParcels: 0,
    returnedParcels: 0,
    paidOutParcels: 0,
  };
}

/**
 * Builds the COD remittance statement couriers send merchants: cash
 * collected, minus delivery fees, minus return fees, gives the net payable,
 * split into paid out and outstanding. Rows whose currency cannot be
 * converted are left out of every total and reported in `unconverted` (as
 * their net amount).
 */
export async function summarizeCourierBilling(
  rows: CourierBillingRow[],
  convert: (
    amount: Prisma.Decimal,
    currency: string,
  ) => Promise<Prisma.Decimal | null>,
): Promise<CourierBillingSummary> {
  const total = emptyTotals();
  const couriers = new Map<string, CourierBillingTotals>();
  const unconverted = new Map<string, Prisma.Decimal>();

  for (const row of rows) {
    const rawCollected = new Prisma.Decimal(row.collected);
    const rawFees = new Prisma.Decimal(row.fees);
    const collected = await convert(rawCollected, row.currency);
    const fees = await convert(rawFees, row.currency);
    if (!collected || !fees) {
      unconverted.set(
        row.currency,
        (unconverted.get(row.currency) ?? new Prisma.Decimal(0)).plus(
          rawCollected.minus(rawFees),
        ),
      );
      continue;
    }
    const parcels = Number(row.parcels);
    const courier = couriers.get(row.courier) ?? emptyTotals();
    couriers.set(row.courier, courier);
    for (const target of [total, courier]) {
      if (row.outcome === 'delivered') {
        target.collected = target.collected.plus(collected);
        target.deliveryFees = target.deliveryFees.plus(fees);
        target.deliveredParcels += parcels;
        if (row.paidOut) {
          target.paidOut = target.paidOut.plus(collected.minus(fees));
          target.paidOutParcels += parcels;
        }
      } else {
        // Returned parcels carry cash only for a partial delivery.
        target.collected = target.collected.plus(collected);
        target.returnFees = target.returnFees.plus(fees);
        target.returnedParcels += parcels;
        if (row.paidOut && collected.gt(0))
          target.paidOut = target.paidOut.plus(collected.minus(fees));
      }
    }
  }

  const finish = <T extends CourierBillingTotals>(t: T): T => {
    t.netPayable = t.collected.minus(t.deliveryFees).minus(t.returnFees);
    t.outstanding = t.netPayable.minus(t.paidOut);
    return t;
  };
  finish(total);
  return {
    ...total,
    byCourier: [...couriers.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([courier, totals]) => ({ courier, ...finish(totals) })),
    unconverted: [...unconverted.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, amount]) => ({ currency, amount })),
  };
}
